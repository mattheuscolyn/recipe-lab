import { useEffect, useRef, useState } from 'react'
import { normalizeBarcode } from '../domain/barcode'

export function BarcodeCamera({ onCode }: { onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const [message, setMessage] = useState('Point the rear camera at a product barcode.')
  useEffect(() => {
    let done = false
    let stream: MediaStream | undefined
    let controls: { stop: () => void } | undefined
    function stop() {
      done = true
      controls?.stop()
      stream?.getTracks().forEach(track => track.stop())
    }
    function hide() {
      if (document.hidden) { stop(); setMessage('Camera paused. Enter the barcode or reopen the scanner.') }
    }
    async function start() {
      try {
        const [{ BrowserMultiFormatOneDReader }, { BarcodeFormat, DecodeHintType }, { default: UPCEReader }] = await Promise.all([
          import('@zxing/browser'), import('@zxing/library'), import('@zxing/library/esm/core/oned/UPCEReader'),
        ])
        const formats = [BarcodeFormat.EAN_8, BarcodeFormat.EAN_13, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E]
        const reader = new BrowserMultiFormatOneDReader(new Map([[DecodeHintType.POSSIBLE_FORMATS, formats]]))
        if (done) return
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
        if (done || !video.current) { stop(); return }
        controls = await reader.decodeFromStream(stream, video.current, result => {
          if (!result || !formats.includes(result.getBarcodeFormat())) return
          const digits = result.getText()
          const code = normalizeBarcode(result.getBarcodeFormat() === BarcodeFormat.UPC_E ? UPCEReader.convertUPCEtoUPCA(digits) : digits)
          if (!done && code) { stop(); onCode(code) }
        })
        if (done) controls.stop()
      } catch {
        if (!done) setMessage('Camera unavailable. Allow camera access or type the barcode below.')
        stop()
      }
    }
    void start()
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', stop)
    return () => { stop(); document.removeEventListener('visibilitychange', hide); window.removeEventListener('pagehide', stop) }
  }, [onCode])
  return <><p role="status">{message}</p><video ref={video} muted playsInline style={{ width: '100%', maxHeight: '30vh' }} /></>
}
