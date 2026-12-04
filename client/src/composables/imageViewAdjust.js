/**
 * 离屏调整亮度/对比度/Gamma，供标注画布显示用（不改原图文件）。
 * @param {CanvasImageSource} source
 * @param {{ width: number, height: number }} size
 * @param {{ brightness?: number, contrast?: number, gamma?: number }} opts
 *   brightness/contrast: -100…100（0 为原图）；gamma: 0.4…2.5（1 为原图）
 * @returns {HTMLCanvasElement}
 */
export function renderAdjustedImage(source, size, opts = {}) {
  const w = Math.max(1, Math.round(size.width))
  const h = Math.max(1, Math.round(size.height))
  const brightness = Number(opts.brightness) || 0
  const contrast = Number(opts.contrast) || 0
  const gamma = Number(opts.gamma)
  const g = Number.isFinite(gamma) && gamma > 0 ? gamma : 1

  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(source, 0, 0, w, h)

  if (brightness === 0 && contrast === 0 && Math.abs(g - 1) < 0.001) {
    return canvas
  }

  const img = ctx.getImageData(0, 0, w, h)
  const d = img.data
  const bOff = (brightness / 100) * 255
  const c = Math.max(-100, Math.min(100, contrast))
  const cFactor = (259 * (c + 255)) / (255 * (259 - c))
  const invGamma = 1 / g

  for (let i = 0; i < d.length; i += 4) {
    for (let k = 0; k < 3; k++) {
      let v = d[i + k]
      v = cFactor * (v - 128) + 128 + bOff
      v = Math.max(0, Math.min(255, v))
      v = 255 * Math.pow(v / 255, invGamma)
      d[i + k] = Math.max(0, Math.min(255, Math.round(v)))
    }
  }
  ctx.putImageData(img, 0, 0)
  return canvas
}
