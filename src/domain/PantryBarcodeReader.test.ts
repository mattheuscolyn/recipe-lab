import { BrowserMultiFormatOneDReader } from '@zxing/browser'
import { NotFoundException } from '@zxing/library'
import { afterEach, expect, it, vi } from 'vitest'
import { PantryBarcodeReader } from './PantryBarcodeReader'

afterEach(() => vi.restoreAllMocks())

it('alternates the original frame and a reusable quarter-turn canvas after misses', () => {
  const decode = vi.spyOn(BrowserMultiFormatOneDReader.prototype, 'decodeFromCanvas')
    .mockImplementation(() => { throw new NotFoundException() })
  const frame = document.createElement('canvas')
  frame.width = 640
  frame.height = 480
  const context = { setTransform: vi.fn(), drawImage: vi.fn() }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D)
  const reader = new PantryBarcodeReader()
  for (let attempt = 0; attempt < 4; attempt++) {
    expect(() => reader.decodeFromCanvas(frame)).toThrow(NotFoundException)
  }
  const rotated = decode.mock.calls[1][0]
  expect(decode.mock.calls.map(([canvas]) => canvas)).toEqual([frame, rotated, frame, rotated])
  expect(rotated.width).toBe(frame.height)
  expect(rotated.height).toBe(frame.width)
  expect(context.setTransform).toHaveBeenCalledWith(0, 1, -1, 0, frame.height, 0)
  expect(context.drawImage).toHaveBeenCalledWith(frame, 0, 0)
})
