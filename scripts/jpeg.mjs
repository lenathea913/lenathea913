// Decoder JPEG baseline (SOF0, 8-bit) tanpa dependensi.
// Avatar GitHub dikirim sebagai JPEG, jadi perlu ini untuk pixel-art.

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21,
  28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61,
  54, 47, 55, 62, 63,
]

// Tabel kosinus untuk IDCT 8x8
const COS = []
for (let u = 0; u < 8; u++) {
  COS[u] = new Float64Array(8)
  for (let x = 0; x < 8; x++) {
    COS[u][x] = (u === 0 ? 1 / Math.SQRT2 : 1) * Math.cos(((2 * x + 1) * u * Math.PI) / 16) * 0.5
  }
}

class BitReader {
  constructor(data, offset) {
    this.data = data
    this.pos = offset
    this.cur = 0
    this.bitsLeft = 0
  }

  byte() {
    if (this.pos >= this.data.length) return 0
    const b = this.data[this.pos]
    // byte stuffing: FF 00 -> FF
    if (b === 0xff) {
      const next = this.data[this.pos + 1]
      if (next === 0x00) {
        this.pos += 2
        return 0xff
      }
      if (next >= 0xd0 && next <= 0xd7) {
        this.pos += 2
        return this.byte()
      }
      throw new Error('marker tak terduga di dalam scan')
    }
    this.pos++
    return b
  }

  readBit() {
    if (this.bitsLeft === 0) {
      this.cur = this.byte()
      this.bitsLeft = 8
    }
    this.bitsLeft--
    // baca dari bit paling tinggi
    return (this.cur >> this.bitsLeft) & 1
  }

  readBits(count) {
    let v = 0
    for (let i = 0; i < count; i++) v = (v << 1) | this.readBit()
    return v
  }
}

function buildHuffman(counts, values) {
  const table = []
  let code = 0
  let k = 0
  for (let len = 1; len <= 16; len++) {
    const map = new Map()
    for (let i = 0; i < counts[len - 1]; i++) map.set(code++, values[k++])
    table[len] = map
    code <<= 1
  }
  return table
}

function decodeSymbol(reader, table) {
  let code = 0
  for (let len = 1; len <= 16; len++) {
    code = (code << 1) | reader.readBit()
    const map = table[len]
    if (map && map.has(code)) return map.get(code)
  }
  throw new Error('kode Huffman tidak dikenal')
}

function extend(v, bits) {
  return v < 1 << (bits - 1) ? v - (1 << bits) + 1 : v
}

function idct(block) {
  const tmp = new Float64Array(64)
  const out = new Float64Array(64)
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      let sum = 0
      for (let u = 0; u < 8; u++) sum += block[y * 8 + u] * COS[u][x]
      tmp[y * 8 + x] = sum
    }
  }
  for (let x = 0; x < 8; x++) {
    for (let y = 0; y < 8; y++) {
      let sum = 0
      for (let v = 0; v < 8; v++) sum += tmp[v * 8 + x] * COS[v][y]
      out[y * 8 + x] = sum
    }
  }
  return out
}

export function decodeJpeg(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error('bukan file JPEG')

  let off = 2
  let frame = null
  const quant = []
  const huffDC = []
  const huffAC = []
  let scan = null

  while (off < buf.length) {
    if (buf[off] !== 0xff) {
      off++
      continue
    }
    const marker = buf[off + 1]
    off += 2
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (marker === 0xd9) break
    const length = buf.readUInt16BE(off)
    const seg = buf.subarray(off + 2, off + length)

    if (marker === 0xdb) {
      // DQT
      let p = 0
      while (p < seg.length) {
        const pq = seg[p] >> 4
        const tq = seg[p] & 15
        p++
        const table = new Float64Array(64)
        for (let i = 0; i < 64; i++) {
          table[ZIGZAG[i]] = pq ? seg.readUInt16BE(p + i * 2) : seg[p + i]
        }
        p += pq ? 128 : 64
        quant[tq] = table
      }
    } else if (marker === 0xc0 || marker === 0xc1) {
      // SOF0 / SOF1 baseline
      const precision = seg[0]
      const height = seg.readUInt16BE(1)
      const width = seg.readUInt16BE(3)
      const count = seg[5]
      const components = []
      for (let i = 0; i < count; i++) {
        const o = 6 + i * 3
        components.push({
          id: seg[o],
          h: seg[o + 1] >> 4,
          v: seg[o + 1] & 15,
          tq: seg[o + 2],
        })
      }
      if (precision !== 8) throw new Error('presisi JPEG tidak didukung')
      frame = { width, height, components }
    } else if (marker === 0xc2) {
      throw new Error('JPEG progressive tidak didukung')
    } else if (marker === 0xc4) {
      // DHT
      let p = 0
      while (p < seg.length) {
        const tc = seg[p] >> 4
        const th = seg[p] & 15
        const counts = seg.subarray(p + 1, p + 17)
        let total = 0
        for (let i = 0; i < 16; i++) total += counts[i]
        const values = seg.subarray(p + 17, p + 17 + total)
        const table = buildHuffman(counts, values)
        if (tc === 0) huffDC[th] = table
        else huffAC[th] = table
        p += 17 + total
      }
    } else if (marker === 0xda) {
      // SOS
      const count = seg[0]
      const components = []
      for (let i = 0; i < count; i++) {
        const o = 1 + i * 2
        components.push({ id: seg[o], dc: seg[o + 1] >> 4, ac: seg[o + 1] & 15 })
      }
      scan = { components, offset: off + length }
      break
    } else if (marker === 0xdd) {
      throw new Error('restart interval tidak didukung')
    }

    off += length
  }

  if (!frame || !scan) throw new Error('struktur JPEG tidak lengkap')

  const { width, height, components } = frame
  let maxH = 1
  let maxV = 1
  for (const c of components) {
    maxH = Math.max(maxH, c.h)
    maxV = Math.max(maxV, c.v)
  }

  // bidang per komponen (dalam blok)
  const planes = components.map((c) => {
    const bw = Math.ceil((width * c.h) / maxH / 8)
    const bh = Math.ceil((height * c.v) / maxV / 8)
    return { c, bw, bh, data: new Float64Array(bw * 8 * bh * 8), stride: bw * 8 }
  })

  const reader = new BitReader(buf, scan.offset)
  const predictors = new Float64Array(components.length)
  const mcusX = Math.ceil(width / (8 * maxH))
  const mcusY = Math.ceil(height / (8 * maxV))

  for (let my = 0; my < mcusY; my++) {
    for (let mx = 0; mx < mcusX; mx++) {
      for (let ci = 0; ci < components.length; ci++) {
        const comp = components[ci]
        const plane = planes[ci]
        const q = quant[comp.tq]
        const dcTable = huffDC[scan.components[ci].dc]
        const acTable = huffAC[scan.components[ci].ac]

        for (let by = 0; by < comp.v; by++) {
          for (let bx = 0; bx < comp.h; bx++) {
            const block = new Float64Array(64)
            const dcBits = decodeSymbol(reader, dcTable)
            const diff = dcBits ? extend(reader.readBits(dcBits), dcBits) : 0
            predictors[ci] += diff
            block[0] = predictors[ci] * q[0]

            let k = 1
            while (k < 64) {
              const rs = decodeSymbol(reader, acTable)
              const run = rs >> 4
              const size = rs & 15
              if (size === 0) {
                if (run === 15) {
                  k += 16
                  continue
                }
                break
              }
              k += run
              if (k > 63) break
              const value = extend(reader.readBits(size), size)
              block[ZIGZAG[k]] = value * q[ZIGZAG[k]]
              k++
            }

            const pixels = idct(block)
            const px = (mx * comp.h + bx) * 8
            const py = (my * comp.v + by) * 8
            for (let y = 0; y < 8; y++) {
              const ty = py + y
              if (ty >= plane.bh * 8) break
              for (let x = 0; x < 8; x++) {
                const tx = px + x
                if (tx >= plane.stride) break
                const v = pixels[y * 8 + x] + 128
                plane.data[ty * plane.stride + tx] = v < 0 ? 0 : v > 255 ? 255 : v
              }
            }
          }
        }
      }
    }
  }

  // gabungkan jadi RGBA
  const out = Buffer.alloc(width * height * 4)
  const sample = (plane, x, y) => {
    const sx = Math.min(plane.stride - 1, Math.floor((x * plane.c.h) / maxH))
    const sy = Math.min(plane.bh * 8 - 1, Math.floor((y * plane.c.v) / maxV))
    return plane.data[sy * plane.stride + sx]
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const d = (y * width + x) * 4
      if (planes.length === 1) {
        const v = sample(planes[0], x, y)
        out[d] = out[d + 1] = out[d + 2] = v
      } else {
        const Y = sample(planes[0], x, y)
        const Cb = sample(planes[1], x, y) - 128
        const Cr = sample(planes[2], x, y) - 128
        out[d] = Math.max(0, Math.min(255, Y + 1.402 * Cr))
        out[d + 1] = Math.max(0, Math.min(255, Y - 0.344136 * Cb - 0.714136 * Cr))
        out[d + 2] = Math.max(0, Math.min(255, Y + 1.772 * Cb))
      }
      out[d + 3] = 255
    }
  }

  return { width, height, data: out }
}
