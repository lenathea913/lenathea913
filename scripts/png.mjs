// Decoder PNG minimal (bit depth 8, non-interlaced) tanpa dependensi.
// Dipakai untuk mengubah foto avatar GitHub jadi pixel-art di kartu profil.
import zlib from 'node:zlib'

const SIGNATURE = 0x89504e47

export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== SIGNATURE) throw new Error('bukan file PNG')

  let off = 8
  let width = 0
  let height = 0
  let colorType = 6
  let bitDepth = 8
  let interlace = 0
  const idat = []

  while (off < buf.length) {
    const length = buf.readUInt32BE(off)
    const type = buf.toString('ascii', off + 4, off + 8)
    const chunk = buf.subarray(off + 8, off + 8 + length)

    if (type === 'IHDR') {
      width = chunk.readUInt32BE(0)
      height = chunk.readUInt32BE(4)
      bitDepth = chunk[8]
      colorType = chunk[9]
      interlace = chunk[12]
    } else if (type === 'IDAT') {
      idat.push(chunk)
    } else if (type === 'IEND') {
      break
    }

    off += 12 + length
  }

  if (bitDepth !== 8 || interlace !== 0 || ![0, 2, 4, 6].includes(colorType)) {
    throw new Error(`PNG tidak didukung (bitDepth=${bitDepth}, colorType=${colorType})`)
  }

  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType]
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const out = Buffer.alloc(width * height * 4)
  let prev = Buffer.alloc(stride)

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const cur = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)))

    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? cur[i - channels] : 0
      const b = prev[i]
      const c = i >= channels ? prev[i - channels] : 0
      let v = cur[i]

      if (filter === 1) v += a
      else if (filter === 2) v += b
      else if (filter === 3) v += (a + b) >> 1
      else if (filter === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }

      cur[i] = v & 0xff
    }

    for (let x = 0; x < width; x++) {
      const s = x * channels
      const d = (y * width + x) * 4

      if (channels === 1) {
        out[d] = out[d + 1] = out[d + 2] = cur[s]
        out[d + 3] = 255
      } else if (channels === 2) {
        out[d] = out[d + 1] = out[d + 2] = cur[s]
        out[d + 3] = cur[s + 1]
      } else if (channels === 3) {
        out[d] = cur[s]
        out[d + 1] = cur[s + 1]
        out[d + 2] = cur[s + 2]
        out[d + 3] = 255
      } else {
        out[d] = cur[s]
        out[d + 1] = cur[s + 1]
        out[d + 2] = cur[s + 2]
        out[d + 3] = cur[s + 3]
      }
    }

    prev = cur
  }

  return { width, height, data: out }
}
