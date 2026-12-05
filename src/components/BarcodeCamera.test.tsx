import { render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { BarcodeFormat } from '@zxing/library'
import { BarcodeCamera } from './BarcodeCamera'

const { decode } = vi.hoisted(() => ({ decode: vi.fn() }))
vi.mock('../domain/PantryBarcodeReader', () => ({ PantryBarcodeReader: class { decodeFromStream = decode } }))
afterEach(() => vi.unstubAllGlobals())

it('accepts one result and stops the camera even if the decoder returns controls later', async () => {
  const stop = vi.fn()
  const controls = { stop: vi.fn() }
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) } })
  decode.mockImplementationOnce(async (_stream, _video, notify) => {
    const result = { getText: () => '036000291452', getBarcodeFormat: () => BarcodeFormat.UPC_A }
    notify(result)
    notify(result)
    return controls
  })
  const onCode = vi.fn()
  render(<BarcodeCamera onCode={onCode}/>)
  await waitFor(() => expect(controls.stop).toHaveBeenCalled())
  expect(stop).toHaveBeenCalled()
  expect(onCode).toHaveBeenCalledExactlyOnceWith('0036000291452')
})

it('stops a late camera grant after closing', async () => {
  const stop = vi.fn()
  let grant: () => void = () => {}
  const getUserMedia = vi.fn(() => new Promise(resolve => { grant = () => resolve({ getTracks: () => [{ stop }] }) }))
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  const { unmount } = render(<BarcodeCamera onCode={vi.fn()}/>)
  await waitFor(() => expect(getUserMedia).toHaveBeenCalled())
  unmount()
  grant()
  await waitFor(() => expect(stop).toHaveBeenCalled())
})
