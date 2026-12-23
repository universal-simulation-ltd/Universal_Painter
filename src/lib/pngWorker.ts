// Turns a picture into a PNG away from the page, so painting never waits for it
// (lib/unfinished.ts). It draws the picture, then whatever is still floating
// over it, and answers with the file.
export interface PngJob {
  id: number
  picture: ImageBitmap
  floating: { picture: ImageBitmap; x: number; y: number } | null
}
export type PngAnswer = { id: number; png: Blob } | { id: number; failed: string }

const page = self as unknown as {
  onmessage: ((e: MessageEvent<PngJob>) => void) | null
  postMessage: (answer: PngAnswer) => void
}

page.onmessage = async ({ data: { id, picture, floating } }) => {
  try {
    const canvas = new OffscreenCanvas(picture.width, picture.height)
    // ⚠️ Kept in memory, not on the graphics card: without this Safari's first
    // big copy still stopped the page for over 100 ms.
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('no canvas')
    ctx.drawImage(picture, 0, 0)
    picture.close()
    if (floating) {
      ctx.drawImage(floating.picture, floating.x, floating.y)
      floating.picture.close()
    }
    const png = await canvas.convertToBlob({ type: 'image/png' })
    canvas.width = canvas.height = 0
    page.postMessage({ id, png })
  } catch (e) {
    page.postMessage({ id, failed: String(e) })
  }
}
