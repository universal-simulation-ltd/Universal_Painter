// The copy of an unsaved picture the SDK's useUnfinishedWork keeps on this
// device (components/UnfinishedWork.tsx), and putting one back.
//
// ⚠️ Painting must never wait for it. Safari makes a PNG of a 4096 × 4096
// picture on the page itself, and stops everything for about 0.45 s; in a
// worker the page only pauses to copy the pixels (10 to 30 ms, measured
// 2026-12-23). A big picture also rests between copies, so steady painting is
// not steady encoding.
import { doc } from './doc'
import { makeCanvas, openPicture } from './imageFiles'
import type { PngAnswer, PngJob } from './pngWorker'

export interface UnfinishedPicture {
  png: Blob
  stem: string
  /** It had shapes, text or pastes that could still be moved. The PNG has them as paint. */
  flattened: boolean
}

/** Without a worker the page makes the PNG, so only up to a Full HD picture. */
const MAX_ON_PAGE = 1920 * 1080
/** Rest this many times as long as the last copy took, up to a limit. */
const REST = 4
const MAX_REST_MS = 15_000

let latest = 0
let busy = false
let restUntil = 0

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const leaving = () => document.visibilityState === 'hidden'
/** Mid-stroke. A floating object is an open edit too, but nothing is being drawn. */
const drawing = () => doc.isEditing && !doc.floating

/**
 * A copy of the picture as it is now, once no stroke is being drawn and the
 * last copy is done and rested. A newer request replaces one still waiting,
 * which rejects: the SDK keeps the copy it has. A page being hidden never waits.
 */
export async function takeCopy(): Promise<UnfinishedPicture> {
  const mine = ++latest
  while (!leaving()) {
    const wait = busy || drawing() ? 50 : restUntil - performance.now()
    if (wait <= 0) break
    await sleep(Math.min(wait, 250))
    if (mine !== latest) throw new Error('A newer copy is on its way')
  }
  if (!doc.surface) throw new Error('No picture')
  busy = true
  const began = performance.now()
  const about = { stem: doc.stem, flattened: doc.items.length > 0 || !!doc.floating }
  try {
    return { png: await encode(), ...about }
  } finally {
    busy = false
    const now = performance.now()
    restUntil = now + Math.min((now - began) * REST, MAX_REST_MS)
  }
}

async function encode(): Promise<Blob> {
  const { canvas } = doc.surface!
  const f = doc.floating && { canvas: doc.floating.canvas, x: doc.floating.x, y: doc.floating.y }
  const w = pngWorker()
  if (w) {
    // Both copies are asked for now, before anything can move.
    const [picture, over] = await Promise.all([createImageBitmap(canvas), f ? createImageBitmap(f.canvas) : null])
    return w({ picture, floating: f && over ? { picture: over, x: f.x, y: f.y } : null })
  }
  if (canvas.width * canvas.height > MAX_ON_PAGE) throw new Error('Too big to copy without a worker')
  const copy = makeCanvas(canvas.width, canvas.height)
  const ctx = copy.getContext('2d')!
  ctx.drawImage(canvas, 0, 0)
  if (f) ctx.drawImage(f.canvas, f.x, f.y)
  const png = await new Promise<Blob | null>((r) => copy.toBlob(r, 'image/png'))
  copy.width = copy.height = 0
  if (!png) throw new Error('No PNG')
  return png
}

type Encode = (job: Omit<PngJob, 'id'>) => Promise<Blob>
let shared: Encode | null | undefined

/** One worker for the page, started at the first copy; null where a worker has no canvas (before Safari 16.4). */
function pngWorker(): Encode | null {
  if (shared !== undefined) return shared
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || !('convertToBlob' in OffscreenCanvas.prototype)) return (shared = null)
  const worker = new Worker(new URL('./pngWorker.ts', import.meta.url), { type: 'module' })
  const waiting = new Map<number, { resolve: (png: Blob) => void; reject: (e: Error) => void }>()
  let next = 0
  worker.onmessage = ({ data }: MessageEvent<PngAnswer>) => {
    const w = waiting.get(data.id)
    waiting.delete(data.id)
    if ('png' in data) w?.resolve(data.png)
    else w?.reject(new Error(data.failed))
  }
  // It could not start or has died: make the PNG on the page from now on.
  worker.onerror = () => {
    shared = null
    worker.terminate()
    for (const w of waiting.values()) w.reject(new Error('The worker stopped'))
    waiting.clear()
  }
  shared = (job) => new Promise((resolve, reject) => {
    const id = next++
    waiting.set(id, { resolve, reject })
    worker.postMessage({ id, ...job }, job.floating ? [job.picture, job.floating.picture] : [job.picture])
  })
  return shared
}

/**
 * Put a copy back on the canvas, still unsaved. It is opened before `take` asks
 * the SDK for it, so nothing painted meanwhile is replaced. Throws when the
 * picture can't be read; false when the copy has gone.
 */
export async function putBack(found: UnfinishedPicture, take: () => Promise<unknown>): Promise<boolean> {
  const { canvas } = await openPicture(found.png, 'picture.png')
  if (!(await take())) {
    canvas.width = canvas.height = 0
    return false
  }
  doc.loadUnsaved(canvas, found.stem)
  return true
}
