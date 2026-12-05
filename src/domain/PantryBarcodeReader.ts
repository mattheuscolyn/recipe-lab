import { BrowserMultiFormatOneDReader } from '@zxing/browser'

// Alternate scan directions across frames to keep one decode per camera attempt.
export class PantryBarcodeReader extends BrowserMultiFormatOneDReader {
  private rotateNextFrame = false
  private rotated?: HTMLCanvasElement

  override decodeFromCanvas(frame: HTMLCanvasElement) {
    const rotate = this.rotateNextFrame
    this.rotateNextFrame = !rotate
    if (!rotate) return super.decodeFromCanvas(frame)

    const canvas = this.rotated ??= frame.ownerDocument.createElement('canvas')
    if (canvas.width !== frame.height) canvas.width = frame.height
    if (canvas.height !== frame.width) canvas.height = frame.width
    const context = canvas.getContext('2d')
    if (!context) return super.decodeFromCanvas(frame)
    context.setTransform(0, 1, -1, 0, canvas.width, 0)
    context.drawImage(frame, 0, 0)
    return super.decodeFromCanvas(canvas)
  }
}
