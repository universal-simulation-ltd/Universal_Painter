// unfinished.e2e.mjs — a picture that isn't saved survives a crash, and keeping
// the copy never makes painting stutter (lib/unfinished.ts).
//
//   npm run test:unfinished   (dev server up: npm run dev, or E2E_BASE_URL)
//   E2E_BROWSER=webkit        (chromium by default; firefox too)
//   PLAYWRIGHT_MODULE         (an absolute path to a checkout's playwright/index.js)
//
//   • a clean page never warns; a painted one asks before it closes;
//   • after a crash the picture is offered in its own tab and in no other, and comes back pixel for pixel,
//     still unsaved, with its name; a floating paste comes with it;
//   • Discard, Save and New each leave nothing to offer;
//   • painting a 4096 × 4096 photo: the longest pause, with copies and without.
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const HERE = dirname(fileURLToPath(import.meta.url))
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5212/'
const BROWSER = process.env.E2E_BROWSER ?? 'chromium'

// ⚠️ A real profile, never browser.newContext(): that is a private window, where
// WebKit can't keep a Blob in IndexedDB at all.
const profiles = []
async function newContext() {
  const dir = mkdtempSync(join(tmpdir(), 'painter-e2e-'))
  profiles.push(dir)
  return type.launchPersistentContext(dir)
}

async function findBrowser() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    join(HERE, '../../Universal_Exports/node_modules/playwright/index.js'),
    join(HERE, '../../../backoffice/universal-platform/node_modules/playwright/index.js'),
    join(HERE, '../../../UNI_SIM_Assess/Ergo_Assess/frontend/node_modules/playwright/index.js'),
  ].filter(Boolean)
  for (const file of candidates) {
    try {
      const m = await import(pathToFileURL(file).href)
      const found = (m.default ?? m)[BROWSER]
      await (await found.launch()).close()
      return found
    } catch { /* next */ }
  }
  console.error(`No usable Playwright ${BROWSER} found.`)
  process.exit(2)
}

const failures = []
function check(label, ok, detail) {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && detail !== undefined ? `: ${detail}` : ''}`)
  if (!ok) failures.push(label)
}

const type = await findBrowser()
console.log(BROWSER)

const OFFER = 'text=unsaved picture'
const leaving = new Set()
const open = async (context, tab) => {
  const page = tab ?? await context.newPage()
  leaving.delete(page)
  // WebKit reports a worker still loading when the page goes as an error.
  if (!tab) page.on('pageerror', (e) => { if (!(leaving.has(page) && /pngWorker.*access control/.test(e.message))) check('no page error', false, e.message) })
  await page.goto(BASE)
  await page.waitForFunction(() => window.__painterDoc?.surface)
  return page
}
const stroke = async (page, dy = 0) => {
  const box = await page.locator('.pt-viewport').boundingBox()
  const x = box.x + box.width / 2, y = box.y + box.height / 2 + dy
  await page.mouse.move(x - 100, y)
  await page.mouse.down()
  await page.mouse.move(x + 100, y, { steps: 10 })
  await page.mouse.up()
}
/** What the picture is made of, floating object included. */
const print = (page) => page.evaluate(() => {
  const d = window.__painterDoc
  const c = document.createElement('canvas')
  c.width = d.width; c.height = d.height
  const x = c.getContext('2d')
  x.drawImage(d.canvas, 0, 0)
  if (d.floating) x.drawImage(d.floating.canvas, d.floating.x, d.floating.y)
  let h = 0
  for (const v of new Uint32Array(x.getImageData(0, 0, c.width, c.height).data.buffer)) h = (Math.imul(h, 31) + v) | 0
  return `${c.width}x${c.height}:${h}`
})
const kept = (page) => page.evaluate(() => new Promise((resolve) => {
  const o = indexedDB.open('unisim-unfinished', 1)
  o.onupgradeneeded = () => o.result.createObjectStore('work', { keyPath: 'id' })
  o.onsuccess = () => {
    const all = o.result.transaction('work').objectStore('work').getAll()
    all.onsuccess = () => { o.result.close(); resolve(all.result.map((d) => ({ at: d.savedAt, size: d.value.png.size }))) }
  }
}))
const waitKept = async (page, n) => {
  for (let i = 0; i < 60; i++) { if ((await kept(page)).length === n) return true; await page.waitForTimeout(100) }
  return false
}
/** Gone without being saved, but the tab comes back, as after a crash. */
const crash = async (page) => {
  leaving.add(page)
  page.once('dialog', (d) => void d.accept())
  await page.goto('about:blank')
}
const asks = async (page) => {
  let asked = false
  const on = (d) => { asked = d.type() === 'beforeunload'; void d.dismiss() }
  page.on('dialog', on)
  await page.close({ runBeforeUnload: true })
  await new Promise((r) => setTimeout(r, 800))
  page.off('dialog', on)
  return asked
}

{
  const context = await newContext()
  let page = await open(context)
  check('an untouched canvas is not kept', (await kept(page)).length === 0)
  check('nor asked about', !(await asks(page)))

  page = await open(context)
  await page.evaluate(() => window.__painterDoc.rename('harbour'))
  await stroke(page)
  check('a painted picture is kept', await waitKept(page, 1))
  check('and asked about', await asks(page))
  const before = await print(page)
  await crash(page)

  page = await open(context, page)
  await page.waitForSelector(OFFER)
  check('it is offered after a crash', true)
  const next = await open(context)
  await next.waitForTimeout(1500)
  check('a new tab, so the next person, is not offered it', await next.locator(OFFER).count() === 0)
  check('nor is it deleted there', (await kept(next)).length === 1)
  await next.close()
  check('paint alone: nothing said about moving things', await page.locator('text=no longer be moved').count() === 0)
  await page.click('button:has-text("Restore")')
  await page.waitForFunction(() => window.__painterDoc.dirty)
  check('it comes back pixel for pixel', (await print(page)) === before)
  check('with its name', (await page.evaluate(() => window.__painterDoc.stem)) === 'harbour')
  check('and the offer goes', await page.locator(OFFER).count() === 0)
  await crash(page)

  page = await open(context, page)
  await page.waitForSelector(OFFER)
  await page.click('button:has-text("Discard")')
  check('Discard leaves nothing', await waitKept(page, 0) && await page.locator(OFFER).count() === 0)

  // A paste that has not been put down yet.
  await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = c.height = 80
    const x = c.getContext('2d'); x.fillStyle = '#c00'; x.fillRect(0, 0, 80, 80)
    window.__painterDoc.float(c, 300, 200)
  })
  check('a floating paste is kept', await waitKept(page, 1))
  const pasted = await print(page)
  await crash(page)
  page = await open(context, page)
  await page.waitForSelector('text=no longer be moved')
  check('and said to be flattened', true)
  await page.click('button:has-text("Restore")')
  await page.waitForFunction(() => window.__painterDoc.dirty)
  check('it comes back where it was', (await print(page)) === pasted)

  await page.keyboard.press('Control+s')
  const download = page.waitForEvent('download')
  await page.click('.pt-choice >> nth=0')
  await download
  check('Save leaves nothing', await waitKept(page, 0))

  await stroke(page, 30)
  await waitKept(page, 1)
  page.once('dialog', (d) => void d.accept())
  await page.evaluate(() => document.querySelector('header button, nav button')?.click())
  await page.waitForTimeout(500)
  if (await page.evaluate(() => window.__painterDoc.dirty)) console.log('  (the home button was not found: closing not checked)')
  else check('Closing it leaves nothing', await waitKept(page, 0))
  await context.close()
}

// The longest pause while painting a big photo.
async function pauses(copies) {
  const context = await newContext()
  const page = await open(context)
  await page.evaluate((copies) => {
    if (!copies) window.OffscreenCanvas = undefined // too big for the page itself, so no copy is made
    const c = document.createElement('canvas'); c.width = c.height = 4096
    const x = c.getContext('2d', { willReadFrequently: true })
    const im = x.createImageData(4096, 4096), d = new Uint32Array(im.data.buffer)
    for (let i = 0; i < d.length; i++) d[i] = 0xff000000 | ((((i >> 16) + Math.random() * 12) & 255) << 16) | ((((i & 4095) >> 4) + Math.random() * 12) & 255)
    x.putImageData(im, 0, 0)
    window.__painterDoc.load(c, 'photo')
  }, copies)
  await page.waitForTimeout(1500)
  await page.evaluate(() => {
    window.__gaps = []
    let last = performance.now()
    const tick = () => { const n = performance.now(); window.__gaps.push(n - last); last = n; setTimeout(tick, 0) }
    tick()
  })
  const end = Date.now() + 9000
  for (let i = 0; Date.now() < end; i++) await stroke(page, (i % 20) * 8 - 80)
  const out = await page.evaluate(() => {
    const g = window.__gaps.sort((a, b) => b - a)
    return { longest: Math.round(g[0]), next: g.slice(1, 6).map(Math.round), over50: g.filter((n) => n > 50).length, strokes: window.__painterDoc.version }
  })
  out.copy = (await kept(page))[0]
  await context.close()
  return out
}
const off = await pauses(false)
const on = await pauses(true)
console.log('  4096 × 4096, no copies:', JSON.stringify(off))
console.log('  4096 × 4096, copies:   ', JSON.stringify(on))
check('the big picture is kept', !!on.copy)
check('keeping it adds no pause over 50 ms', on.longest - off.longest < 50, `${on.longest} ms against ${off.longest} ms`)

for (const dir of profiles) rmSync(dir, { recursive: true, force: true })
console.log(failures.length ? `\n${failures.length} failed` : '\nAll passed')
process.exit(failures.length ? 1 : 0)
