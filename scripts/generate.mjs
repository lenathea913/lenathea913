#!/usr/bin/env node
/**
 * generate.mjs
 * Membuat kartu profil GitHub (SVG) bergaya pixel-art, tanpa layanan berbayar.
 *
 * Data yang dipakai:
 *  - REST GitHub API  (profil, repo, commit publik)  -> tanpa token pun jalan
 *  - GraphQL GitHub   (kontribusi, streak, pinned)   -> perlu GITHUB_TOKEN
 *  - Open-Meteo       (cuaca, tanpa API key)         -> fallback kalau offline
 *
 * Semua gambar dibuat sebagai bentuk vektor: tidak ada gambar eksternal,
 * jadi aman ditampilkan GitHub di dalam README.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { decodePng } from './png.mjs'
import { decodeJpeg } from './jpeg.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TOKEN = process.env.GITHUB_TOKEN || ''
const API = 'https://api.github.com'

/* ------------------------------------------------------------------ utils */
const n = (v) => Math.round(v * 100) / 100
const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

const FONT = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, 'Courier New', monospace"

function rect(x, y, w, h, fill, extra = '') {
  return `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" fill="${fill}"${extra ? ' ' + extra : ''}/>`
}

function text(x, y, str, opts = {}) {
  const {
    size = 12,
    fill = '#c9d4e0',
    weight = 400,
    anchor = 'start',
    spacing = 0,
    opacity = 1,
    transform = '',
    data = '',
  } = opts
  const attrs = [
    `x="${n(x)}"`,
    `y="${n(y)}"`,
    `font-size="${size}"`,
    `fill="${fill}"`,
    `font-weight="${weight}"`,
    `text-anchor="${anchor}"`,
  ]
  if (spacing) attrs.push(`letter-spacing="${spacing}"`)
  if (opacity !== 1) attrs.push(`opacity="${opacity}"`)
  if (transform) attrs.push(`transform="${transform}"`)
  if (data) attrs.push(`data-${data}="${esc(str)}"`)
  return `<text ${attrs.join(' ')}>${esc(str)}</text>`
}

function wrap(str, max) {
  const words = String(str).split(/\s+/)
  const lines = []
  let line = ''
  for (const word of words) {
    if (!line) line = word
    else if ((line + ' ' + word).length <= max) line += ' ' + word
    else {
      lines.push(line)
      line = word
    }
  }
  if (line) lines.push(line)
  return lines
}

const fmt = (v) => {
  if (!Number.isFinite(v)) return '—'
  if (v >= 1000) return (v / 1000).toFixed(v >= 10000 ? 0 : 1).replace('.0', '') + 'K'
  return String(v)
}

const truncate = (s, max) => (String(s ?? '').length > max ? String(s).slice(0, max - 1) + '…' : String(s ?? ''))

/* --------------------------------------------------------------- fetching */
async function getJson(url, headers = {}) {
  const res = await fetch(url, {
    headers: { 'user-agent': 'profile-card-generator', ...headers },
    signal: AbortSignal.timeout(20000),
  })
  if (!res.ok) throw new Error(`${url} -> ${res.status}`)
  return res.json()
}

async function getGraphql(query, variables) {
  if (!TOKEN) return null
  const res = await fetch(`${API}/graphql`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${TOKEN}`,
      'content-type': 'application/json',
      'user-agent': 'profile-card-generator',
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(20000),
  })
  if (!res.ok) throw new Error(`graphql -> ${res.status}`)
  const json = await res.json()
  if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '))
  return json.data
}

function streakOf(days) {
  let best = 0
  let run = 0
  for (const d of days) {
    if (d.count > 0) {
      run++
      best = Math.max(best, run)
    } else run = 0
  }
  let i = days.length - 1
  if (i >= 0 && days[i].count === 0) i-- // hari ini belum commit, ambil dari kemarin
  let current = 0
  while (i >= 0 && days[i].count > 0) {
    current++
    i--
  }
  return { best, current }
}

const LANG_COLORS = {
  JavaScript: '#f1e05a',
  TypeScript: '#3178c6',
  Python: '#3572A5',
  HTML: '#e34c26',
  CSS: '#563d7c',
  Java: '#b07219',
  C: '#555555',
  'C++': '#f34b7d',
  'C#': '#178600',
  Go: '#00ADD8',
  Rust: '#dea584',
  PHP: '#4F5D95',
  Ruby: '#701516',
  Shell: '#89e051',
  Vue: '#41b883',
  Svelte: '#ff3e00',
  Dart: '#00B4AB',
  Kotlin: '#A97BFF',
  Swift: '#F05138',
  Jupyter: '#DA5B0B',
  'Jupyter Notebook': '#DA5B0B',
}

async function fetchProfile(cfg) {
  const headers = TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}
  const login = cfg.username
  const out = {
    login,
    name: cfg.displayName || login,
    bio: cfg.bio || '',
    location: cfg.location?.city || '',
    followers: 0,
    repos: [],
    commits: [],
    repoLines: [],
    calendar: [],
    stats: { commits: NaN, prs: NaN, stars: 0, streak: NaN, current: NaN, year: NaN },
    avatar: null,
    ok: { profile: false, repos: false, commits: false, graphql: false },
  }

  // REST: profil + repo (maks 2 halaman)
  try {
    const user = await getJson(`${API}/users/${login}`, headers)
    out.name = cfg.displayName || user.name || login
    out.bio = cfg.bio || user.bio || ''
    out.location = cfg.location?.city || user.location || ''
    out.followers = user.followers ?? 0
    out.avatar = `${user.avatar_url}${user.avatar_url.includes('?') ? '&' : '?'}s=128`
    out.ok.profile = true
  } catch (err) {
    console.warn('[warn] profil gagal diambil:', err.message)
  }

  try {
    const pages = await Promise.all([
      getJson(`${API}/users/${login}/repos?per_page=100&page=1&sort=pushed`, headers),
      getJson(`${API}/users/${login}/repos?per_page=100&page=2&sort=pushed`, headers).catch(() => []),
    ])
    const repos = pages.flat().filter((r) => !r.fork)
    out.repos = repos.map((r) => ({
      name: r.name,
      description: r.description || '',
      stars: r.stargazers_count || 0,
      language: r.language || '',
      pushed: r.pushed_at,
    }))
    out.stats.stars = out.repos.reduce((a, r) => a + r.stars, 0)
    out.ok.repos = true
  } catch (err) {
    console.warn('[warn] repo gagal diambil:', err.message)
  }

  // Commit terakhir dari events publik
  try {
    const events = await getJson(`${API}/users/${login}/events/public?per_page=50`, headers)
    const commits = []
    for (const ev of events) {
      if (ev.type !== 'PushEvent') continue
      for (const c of ev.payload?.commits || []) {
        const msg = (c.message || '').split('\n')[0]
        if (!msg) continue
        commits.push({ hash: (c.sha || '').slice(0, 7), msg })
        if (commits.length >= 8) break
      }
      if (commits.length >= 8) break
    }
    // GitHub sekarang mengirim PushEvent tanpa daftar commit (payload.commits
    // tidak ada lagi), jadi hasil REST hanya dipakai kalau memang dapat isi.
    out.commits = commits
    out.ok.commits = commits.length > 0
  } catch (err) {
    console.warn('[warn] commit gagal diambil:', err.message)
  }

  // GraphQL: kontribusi, streak, pinned
  try {
    const data = await getGraphql(
      `query ($login: String!) {
        user(login: $login) {
          contributionsCollection {
            totalCommitContributions
            totalPullRequestContributions
            commitContributionsByRepository(maxRepositories: 8) {
              repository { name }
              contributions(first: 1) { totalCount }
            }
            contributionCalendar {
              totalContributions
              weeks { contributionDays { date contributionCount } }
            }
          }
          pinnedItems(first: 6, types: [REPOSITORY]) {
            nodes { ... on Repository { name description stargazerCount primaryLanguage { name } } }
          }
          repositories(first: 12, orderBy: { field: PUSHED_AT, direction: DESC }, privacy: PUBLIC) {
            nodes {
              name
              defaultBranchRef {
                target { ... on Commit { abbreviatedOid messageHeadline committedDate } }
              }
            }
          }
        }
      }`,
      { login },
    )
    if (data?.user) {
      const cc = data.user.contributionsCollection
      out.ok.graphql = true
      out.stats.commits = cc.totalCommitContributions
      out.stats.prs = cc.totalPullRequestContributions
      out.calendar = cc.contributionCalendar.weeks.map((w) =>
        w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount })),
      )
      const days = out.calendar.flat()
      const s = streakOf(days)
      out.stats.streak = s.best
      out.stats.current = s.current
      out.stats.year = cc.contributionCalendar.totalContributions

      // Hanya repo publik: kartu ini publik, jadi nama repo privat jangan muncul.
      const publicRepos = new Set(out.repos.map((r) => r.name.toLowerCase()))
      out.repoLines = (cc.commitContributionsByRepository || [])
        .filter((item) => item.contributions?.totalCount)
        .filter((item) => !publicRepos.size || publicRepos.has(String(item.repository.name).toLowerCase()))
        .map((item) => ({ hash: '→', msg: `${item.repository.name} · ${item.contributions.totalCount} commit` }))

      // Monitor menampilkan commit terakhir dari repo yang paling baru di-push.
      // Repo kartu ini sendiri dilewati supaya tidak menampilkan commit bot.
      const recent = (data.user.repositories?.nodes || [])
        .filter((repo) => repo?.name && repo.name.toLowerCase() !== login.toLowerCase())
        .map((repo) => repo.defaultBranchRef?.target)
        .filter((c) => c?.committedDate && c?.messageHeadline)
        .sort((a, b) => b.committedDate.localeCompare(a.committedDate))
        .slice(0, 8)
        .map((c) => ({ hash: c.abbreviatedOid || '......', msg: c.messageHeadline }))
      if (recent.length) {
        out.commits = recent
        out.ok.commits = true
      }

      const pinned = (data.user.pinnedItems?.nodes || []).filter(Boolean)
      if (pinned.length) {
        out.pinned = pinned.map((p) => ({
          name: p.name,
          description: p.description || '',
          stars: p.stargazerCount || 0,
          language: p.primaryLanguage?.name || '',
        }))
      }
    }
  } catch (err) {
    console.warn('[warn] GraphQL gagal (butuh GITHUB_TOKEN):', err.message)
  }

  return out
}

// Buku di rak = bahasa pemrograman yang paling sering dipakai
function languagesOf(repos) {
  const counts = new Map()
  for (const r of repos) if (r.language) counts.set(r.language, (counts.get(r.language) || 0) + 1)
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([name, count]) => ({ name, count, color: LANG_COLORS[name] || '#8b9aab' }))
}

// null = gagal, biar pemanggil yang memilih cadangan (cache / SVG lama).
async function fetchWeather(loc) {
  if (!loc || typeof loc.latitude !== 'number' || typeof loc.longitude !== 'number') return null
  const url =
    'https://api.open-meteo.com/v1/forecast?latitude=' +
    loc.latitude +
    '&longitude=' +
    loc.longitude +
    '&current=temperature_2m,weather_code,is_day&timezone=' +
    encodeURIComponent(loc.timezone || 'auto')

  // Runner GitHub kadang gagal sesaat; coba beberapa kali sebelum menyerah.
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const json = await getJson(url)
      const cur = json.current || {}
      return {
        temp: Math.round(cur.temperature_2m),
        code: cur.weather_code ?? 0,
        isDay: cur.is_day === 1,
      }
    } catch (err) {
      const detail = err.cause?.code || err.cause?.message || ''
      console.warn(`[warn] cuaca gagal (${attempt}/3):`, err.message, detail)
      if (attempt < 3) await new Promise((r) => setTimeout(r, 1500 * attempt))
    }
  }
  return null
}

// Suhu terakhir disimpan di SVG supaya jendela tidak kosong saat jaringan bermasalah.
function lastWeatherFromSvg(svg) {
  const temp = /suhu>(-?\d+)°C</.exec(svg || '')
  return { temp: temp ? Number(temp[1]) : null }
}

/* ------------------------------------------------------------------ cache */
// assets/data.json menyimpan potongan data terakhir yang berhasil diambil, jadi
// kalau GraphQL/Open-Meteo gagal, kartu tetap utuh (data lama) bukan kosong.
const CACHE_FILE = path.join(ROOT, 'assets', 'data.json')

async function readCache() {
  try {
    const cache = JSON.parse(await readFile(CACHE_FILE, 'utf8'))
    if (cache?.version !== 1 || typeof cache.sections !== 'object') throw new Error('format tidak dikenal')
    return cache
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn('[warn] cache data.json dilewati:', err.message)
    return null
  }
}

/** Isi bagian yang gagal diambil dengan isi cache, lalu catat kapan datanya diambil. */
function applyCache(data, cache, nowIso) {
  const sections = cache?.sections || {}
  const usedAt = []
  let fromCache = false

  const takeCache = (key) => {
    const saved = sections[key]
    if (!saved?.data) return null
    fromCache = true
    usedAt.push(saved.at || nowIso)
    return saved.data
  }

  if (data.ok.profile) usedAt.push(nowIso)
  else {
    const p = takeCache('profile')
    if (p) {
      data.name = p.name || data.name
      data.bio = p.bio || data.bio
      data.location = p.location || data.location
      data.followers = p.followers ?? data.followers
      data.avatar = p.avatar || data.avatar
      console.log('[info] profil dari cache')
    } else usedAt.push(nowIso)
  }

  if (data.ok.repos) usedAt.push(nowIso)
  else {
    const r = takeCache('repos')
    if (r) {
      data.repos = Array.isArray(r.repos) ? r.repos : []
      data.stats.stars = r.stars ?? 0
      console.log('[info] repo dari cache')
    } else usedAt.push(nowIso)
  }

  if (data.ok.commits) usedAt.push(nowIso)
  else {
    const c = takeCache('commits')
    if (Array.isArray(c) && c.length) {
      data.commits = c
      console.log('[info] commit dari cache')
    } else usedAt.push(nowIso)
  }

  if (data.ok.graphql) usedAt.push(nowIso)
  else {
    const g = takeCache('graphql')
    if (g) {
      const st = g.stats || {}
      data.stats.commits = st.commits ?? NaN
      data.stats.prs = st.prs ?? NaN
      data.stats.streak = st.streak ?? NaN
      data.stats.current = st.current ?? NaN
      data.stats.year = st.year ?? NaN
      data.calendar = Array.isArray(g.calendar) ? g.calendar : []
      data.repoLines = Array.isArray(g.repoLines) ? g.repoLines : []
      if (g.pinned?.length) data.pinned = g.pinned
      console.log('[info] kontribusi & pinned dari cache')
    } else usedAt.push(nowIso)
  }

  // ISO-8601 bisa diurutkan sebagai string; ambil yang paling lama = umur data tertua.
  data.capturedAt = usedAt.sort()[0] || nowIso
  data.fromCache = fromCache
  return data
}

/** Cache baru: bagian yang sukses diperbarui, bagian yang gagal memakai stempel lama. */
function cacheSnapshot(data, cache, nowIso, avatar, weatherFresh) {
  const sections = { ...(cache?.sections || {}) }
  if (data.ok.profile) {
    sections.profile = {
      at: nowIso,
      data: {
        name: data.name,
        bio: data.bio,
        location: data.location,
        followers: data.followers,
        avatar: data.avatar,
      },
    }
  }
  if (data.ok.repos) sections.repos = { at: nowIso, data: { repos: data.repos, stars: data.stats.stars } }
  if (data.ok.commits) sections.commits = { at: nowIso, data: data.commits }
  if (data.ok.graphql) {
    sections.graphql = {
      at: nowIso,
      data: {
        stats: {
          commits: data.stats.commits,
          prs: data.stats.prs,
          streak: data.stats.streak,
          current: data.stats.current,
          year: data.stats.year,
        },
        calendar: data.calendar,
        repoLines: data.repoLines,
        pinned: data.pinned,
      },
    }
  }
  if (weatherFresh) sections.weather = { at: nowIso, data: weatherFresh }
  if (avatar) sections.avatar = { at: nowIso, data: avatar }
  return { version: 1, updatedAt: nowIso, sections }
}

/* -------------------------------------------------------------- label waktu */
const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des']

function tzShort(zone) {
  if (zone === 'Asia/Jakarta') return 'WIB'
  return String(zone || 'UTC').split('/').pop().replace(/_/g, ' ')
}

/** "data per 3 Des 2026 01:25 WIB" dari ISO, memakai zona lokasi di config. */
function stampLabel(iso, zone) {
  if (!iso) return ''
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  try {
    const fmtParts = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone || 'Asia/Jakarta',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(at)
    const p = Object.fromEntries(fmtParts.map((x) => [x.type, x.value]))
    const bulan = BULAN[Number(p.month) - 1] || p.month
    return `data per ${Number(p.day)} ${bulan} ${p.year} ${p.hour}:${p.minute} ${tzShort(zone)}`
  } catch {
    return `data per ${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`
  }
}

/* -------------------------------------------------------------- avatar art */
async function pixelAvatar(url, grid = 22) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'profile-card' } })
  if (!res.ok) throw new Error(`avatar -> ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  const img = buf[0] === 0xff && buf[1] === 0xd8 ? decodeJpeg(buf) : decodePng(buf)
  const cell = Math.min(img.width, img.height) / grid
  const ox = (img.width - cell * grid) / 2
  const oy = (img.height - cell * grid) / 2
  const quant = (v) => Math.round((v / 30)) * 30
  const rows = []

  for (let gy = 0; gy < grid; gy++) {
    const runs = []
    for (let gx = 0; gx < grid; gx++) {
      let r = 0
      let g = 0
      let b = 0
      let hits = 0
      const y0 = Math.floor(oy + gy * cell)
      const y1 = Math.max(y0 + 1, Math.floor(oy + (gy + 1) * cell))
      const x0 = Math.floor(ox + gx * cell)
      const x1 = Math.max(x0 + 1, Math.floor(ox + (gx + 1) * cell))

      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * img.width + x) * 4
          if (img.data[i + 3] < 40) continue
          r += img.data[i]
          g += img.data[i + 1]
          b += img.data[i + 2]
          hits++
        }
      }

      if (!hits) {
        runs.push(null)
        continue
      }
      const hex =
        '#' +
        [r, g, b]
          .map((v) =>
            Math.min(240, Math.max(20, quant(v / hits)))
              .toString(16)
              .padStart(2, '0'),
          )
          .join('')
      runs.push(hex)
    }
    rows.push(runs)
  }
  return { grid, rows }
}

function renderAvatar(pixels, x, y, size, fallbackInitial) {
  if (!pixels) {
    return (
      rect(x, y, size, size, '#1b2130') +
      text(x + size / 2, y + size / 2 + size * 0.18, fallbackInitial, {
        size: size * 0.45,
        fill: '#7ee787',
        weight: 700,
        anchor: 'middle',
      })
    )
  }
  const cell = size / pixels.grid
  let out = ''
  pixels.rows.forEach((row, ry) => {
    let rx = 0
    while (rx < row.length) {
      const color = row[rx]
      let run = 1
      while (rx + run < row.length && row[rx + run] === color) run++
      if (color) out += rect(x + rx * cell, y + ry * cell, run * cell + 0.4, cell + 0.4, color)
      rx += run
    }
  })
  return out
}

/* ------------------------------------------------------------------- art */
const C = {
  wall: '#1b2130',
  wallDark: '#161b27',
  floor: '#3b2b1d',
  floorLine: '#2f2216',
  deskTop: '#6f4b2f',
  deskFace: '#4a3120',
  metal: '#2b3242',
  metalLight: '#3d475c',
  ink: '#0a0e16',
  accent: '#7ee787',
  text: '#e6ecf3',
  muted: '#8b9aab',
  dim: '#5d6b7c',
}

const STEP = 15
const VISIBLE_LINES = 6

function weatherIcon(kind) {
  if (kind === 'sun') {
    return (
      `<g>` +
      `<circle cx="0" cy="0" r="9" fill="#f5d76e"/>` +
      [0, 45, 90, 135, 180, 225, 270, 315]
        .map((a) => {
          const rad = (a * Math.PI) / 180
          const x1 = Math.cos(rad) * 12
          const y1 = Math.sin(rad) * 12
          const x2 = Math.cos(rad) * 16
          const y2 = Math.sin(rad) * 16
          return `<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" stroke="#f5d76e" stroke-width="3" stroke-linecap="round"/>`
        })
        .join('') +
      `</g>`
    )
  }
  if (kind === 'moon') {
    return (
      `<g>` +
      `<circle cx="0" cy="0" r="10" fill="#f2e6b0"/>` +
      `<circle cx="5" cy="-3" r="8" fill="#16233c"/>` +
      `<circle cx="11" cy="8" r="1.2" fill="#f2e6b0"/>` +
      `</g>`
    )
  }
  const drops =
    kind === 'rain'
      ? [0, 8, 16].map((dx) => `<line x1="${-8 + dx}" y1="12" x2="${-11 + dx}" y2="20" stroke="#7fb6e0" stroke-width="2.5" stroke-linecap="round"/>`).join('')
      : ''
  const bolt = kind === 'storm' ? `<path d="M0 10 L-5 20 L1 20 L-3 29 L6 17 L0 17 Z" fill="#f5d76e"/>` : ''
  return (
    `<g>` +
    `<rect x="-17" y="-6" width="34" height="16" rx="8" fill="#b9c8da"/>` +
    `<circle cx="-6" cy="-6" r="9" fill="#cdd9e8"/>` +
    `<circle cx="7" cy="-3" r="7" fill="#cdd9e8"/>` +
    drops +
    bolt +
    `</g>`
  )
}

function weatherKind(code, isDay) {
  if ([95, 96, 99].includes(code)) return 'storm'
  if (code >= 71 && code <= 77) return 'snow'
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'rain'
  if (code >= 45 && code <= 48) return 'cloud'
  if (code <= 1) return isDay ? 'sun' : 'moon'
  return 'cloud'
}

function buildRoom(data, cfg) {
  const accent = cfg.accent || C.accent
  let s = ''

  /* lantai + dinding */
  s += rect(0, 0, 900, 238, C.wall)
  for (let x = 0; x < 900; x += 60) s += rect(x, 0, 1, 238, '#ffffff', 'opacity="0.02"')
  s += rect(0, 0, 900, 8, C.wallDark)
  s += rect(0, 232, 900, 6, '#241f17')
  s += rect(0, 238, 900, 62, C.floor)
  for (let y = 252; y < 300; y += 14) s += rect(0, y, 900, 1, C.floorLine)
  for (let i = 0; i < 5; i++) s += rect(90 + i * 180, 238, 1, 62, C.floorLine)

  /* jendela + cuaca */
  const kind = weatherKind(data.weather.code, data.weather.isDay)
  const skyId = data.weather.isDay ? 'skyDay' : 'skyNight'
  s += `<defs>
    <linearGradient id="skyDay" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2f6fa8"/><stop offset="1" stop-color="#8dc0e4"/>
    </linearGradient>
    <linearGradient id="skyNight" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#0b1526"/><stop offset="1" stop-color="#1b2c47"/>
    </linearGradient>
    <clipPath id="screen"><rect x="326" y="88" width="260" height="92"/></clipPath>
    <linearGradient id="fadeTop" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#0b1017" stop-opacity="1"/><stop offset="1" stop-color="#0b1017" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="fadeBottom" x1="0" y1="1" x2="0" y2="0">
      <stop offset="0" stop-color="#0b1017" stop-opacity="1"/><stop offset="1" stop-color="#0b1017" stop-opacity="0"/>
    </linearGradient>
  </defs>`
  s += rect(52, 44, 156, 124, C.metalLight, 'rx="4"')
  s += rect(58, 50, 144, 112, `url(#${skyId})`)
  s += rect(152, 60, 2, 2, '#ffffff', 'opacity="0.8"')
  s += rect(96, 74, 1.5, 1.5, '#ffffff', 'opacity="0.55"')
  s += rect(170, 96, 1.5, 1.5, '#ffffff', 'opacity="0.45"')
  s += `<g transform="translate(150 96)">${weatherIcon(kind)}</g>`
  s += rect(128, 50, 4, 112, C.metalLight)
  s += rect(58, 102, 144, 4, C.metalLight)
  s += rect(46, 166, 168, 8, '#4a5a78', 'rx="2"')
  if (data.weather.temp !== null) {
    s += text(66, 148, `${data.weather.temp}°C`, { size: 12, fill: '#dceaf6', weight: 700, data: 'suhu' })
    s += text(66, 159, String(cfg.location?.city || '').toUpperCase(), { size: 7, fill: '#a9c4dc', spacing: 1 })
  }

  /* papan nama */
  s += rect(252, 22, 400, 52, '#000000', 'rx="7" opacity="0.35"')
  s += rect(250, 20, 400, 52, '#e8e4d7', 'rx="6" stroke="#a8a394" stroke-width="2"')
  s += rect(258, 27, 384, 38, 'none', 'rx="4" stroke="#bdb8a7" stroke-width="1"')
  s += text(450, 51, String(data.name).toUpperCase(), {
    size: 23,
    fill: '#22221e',
    weight: 700,
    anchor: 'middle',
    spacing: 5,
  })

  /* monitor */
  s += rect(316, 80, 280, 112, C.metal, 'rx="9" stroke="#3d475c" stroke-width="2"')
  s += rect(326, 88, 260, 92, '#0b1017', 'rx="3"')
  s += `<circle cx="338" cy="96" r="2.5" fill="${accent}"/>`
  s += rect(346, 92, 70, 7, '#14301f', 'rx="2"')

  const commits = (
    data.commits.length
      ? data.commits
      : data.repoLines?.length
        ? data.repoLines
        : (cfg.fallbackCommits || []).map((m) => ({ hash: '...', msg: m }))
  ).slice(0, VISIBLE_LINES)
  const lineTwo = (entry, y) =>
    text(332, y, entry.hash, { size: 9, fill: '#3c5c4c' }) +
    text(386, y, truncate(entry.msg, 34), { size: 9, fill: '#8fa2b5' })

  let list = ''
  commits.forEach((entry, i) => {
    list += lineTwo(entry, 108 + i * STEP)
  })
  commits.forEach((entry, i) => {
    list += lineTwo(entry, 108 + (i + commits.length) * STEP)
  })
  // sorotan kuning di baris paling atas, seperti sticky note di layar
  list += rect(378, 96, 3, 11, '#f2d16b')
  list += rect(504, 92, 26, 7, '#f2d16b', 'rx="1" opacity="0.85"')
  s += `<g clip-path="url(#screen)">
    ${rect(326, 88, 260, 11, 'url(#fadeTop)')}
    ${rect(326, 169, 260, 11, 'url(#fadeBottom)')}
    <g>
      <animateTransform attributeName="transform" type="translate" from="0 0" to="0 ${-commits.length * STEP}" dur="24s" repeatCount="indefinite"/>
      ${list}
    </g>
  </g>`
  s += `<circle cx="580" cy="174" r="2" fill="#3f4f61"><animate attributeName="opacity" values="1;0.15;1" dur="1.4s" repeatCount="indefinite"/></circle>`

  s += rect(442, 192, 16, 14, C.metal)
  s += rect(418, 206, 64, 7, '#333b4d', 'rx="3"')

  /* jam dinding, jarumnya berputar sendiri */
  const now = new Date()
  const minuteAngle = now.getMinutes() * 6
  const hourAngle = (now.getHours() % 12) * 30 + now.getMinutes() * 0.5
  s += `<g>
    <circle cx="700" cy="46" r="24" fill="#f0ece0" stroke="#b9b5a8" stroke-width="2"/>
    <circle cx="700" cy="46" r="2.5" fill="#2a2a26"/>
    <line x1="700" y1="46" x2="700" y2="30" stroke="#2a2a26" stroke-width="3" stroke-linecap="round">
      <animateTransform attributeName="transform" type="rotate" from="${hourAngle} 700 46" to="${
        hourAngle + 360
      } 700 46" dur="43200s" repeatCount="indefinite"/>
    </line>
    <line x1="700" y1="46" x2="700" y2="25" stroke="#2a2a26" stroke-width="1.6" stroke-linecap="round">
      <animateTransform attributeName="transform" type="rotate" from="${minuteAngle} 700 46" to="${
        minuteAngle + 360
      } 700 46" dur="3600s" repeatCount="indefinite"/>
    </line>
  </g>`

  /* rak buku = bahasa pemrograman */
  s += rect(656, 96, 188, 88, '#212838', 'rx="3" stroke="#2f3749" stroke-width="2"')
  const langs = data.languages.length ? data.languages : [{ name: 'JavaScript', color: '#f1e05a' }]
  const rowA = langs.slice(0, 4)
  const rowB = langs.slice(4, 8)
  const drawShelf = (items, baseY, seed) => {
    let out = ''
    let x = 664
    items.forEach((lang, i) => {
      const w = 11 + ((i + seed) % 3) * 4
      const h = 22 + ((i * 7 + seed) % 13)
      out += rect(x, baseY - h, w, h, lang.color)
      out += rect(x + 2, baseY - h + 4, Math.max(1, w - 4), 2, '#000000', 'opacity="0.25"')
      x += w + 3
    })
    if (items.length) {
      while (x < 826) {
        const w = 8 + ((x + seed) % 5)
        const h = 18 + ((x + seed) % 10)
        out += rect(x, baseY - h, w, h, '#4a5568')
        x += w + 3
      }
    }
    return out
  }
  s += drawShelf(rowA, 136, 1)
  s += drawShelf(rowB.length ? rowB : [{ name: '—', color: '#4a5568' }], 176, 3)
  s += rect(654, 133, 192, 6, '#5a4230', 'rx="1"')
  s += rect(654, 173, 192, 6, '#5a4230', 'rx="1"')

  /* meja */
  s += rect(236, 212, 532, 11, C.deskTop)
  s += rect(236, 223, 532, 5, C.deskFace)
  s += rect(252, 228, 14, 42, C.deskFace)
  s += rect(738, 228, 14, 42, C.deskFace)

  /* tanaman */
  s += `<g>
    <animateTransform attributeName="transform" type="rotate" values="-2 190 236;2 190 236;-2 190 236" dur="7s" repeatCount="indefinite"/>
    ${rect(168, 206, 44, 32, '#8a4b32', 'rx="3"')}
    ${rect(164, 200, 52, 8, '#a05a3c', 'rx="2"')}
    ${rect(188, 168, 4, 34, '#3f7a4a')}
    ${rect(166, 150, 22, 10, '#4f9a5c', 'rx="3" transform="rotate(-24 177 155)"')}
    ${rect(194, 140, 22, 10, '#5aa869', 'rx="3" transform="rotate(22 205 145)"')}
    ${rect(190, 164, 24, 9, '#3c7e4a', 'rx="3" transform="rotate(-8 202 168)"')}
  </g>`

  /* mug */
  s += rect(700, 196, 20, 16, '#c9c3b4', 'rx="2"')
  s += rect(700, 196, 20, 4, '#e2dccb', 'rx="1"')
  s += `<circle cx="722" cy="204" r="5" fill="none" stroke="#c9c3b4" stroke-width="2.5"/>`

  /* kucing tidur */
  s += `<g>
    ${rect(792, 220, 46, 17, '#d99b4f', 'rx="8"')}
    ${rect(812, 216, 12, 6, '#b87a35', 'rx="3"')}
    <circle cx="796" cy="226" r="9" fill="#e8ae63"/>
    <path d="M788 220 L790 211 L796 218 Z" fill="#e8ae63"/>
    <path d="M803 219 L806 210 L808 219 Z" fill="#e8ae63"/>
    <path d="M796 227 q2.5 2 5 0" stroke="#6b4a24" stroke-width="1.4" fill="none" stroke-linecap="round"/>
    <path d="M838 228 q10 2 6 9" stroke="#d99b4f" stroke-width="5" fill="none" stroke-linecap="round"/>
    ${rect(806, 232, 9, 3, '#c58a44', 'rx="1.5"')}
    ${rect(824, 232, 9, 3, '#c58a44', 'rx="1.5"')}
  </g>`
  s += `<g fill="#8fa3bb" opacity="0.75">
    <text x="846" y="214" font-size="11">z</text>
    <text x="856" y="202" font-size="8">z</text>
    <animate attributeName="opacity" values="0.8;0.25;0.8" dur="3.2s" repeatCount="indefinite"/>
  </g>`

  return s
}

function buildAbout(data, cfg, avatar) {
  const accent = cfg.accent || C.accent
  let s = ''
  s += rect(24, 312, 852, 184, '#0c0f15', 'rx="10" stroke="#232a36" stroke-width="1.5"')
  s += text(48, 342, '> ABOUT', { size: 13, fill: accent, weight: 700, spacing: 1.6 })
  s += text(48, 376, data.name, { size: 22, fill: C.text, weight: 700 })

  const bio = wrap(data.bio || '-', 62).slice(0, 2)
  bio.forEach((line, i) => {
    s += text(48, 402 + i * 19, line, { size: 12.5, fill: '#93a2b4' })
  })

  const meta = [`@${data.login}`]
  if (data.location) meta.push(data.location)
  if (data.followers) meta.push(`${data.followers} pengikut`)
  if (data.repos.length) meta.push(`${data.repos.length} repo`)
  s += text(48, 452, meta.join('  ·  '), { size: 11.5, fill: C.dim })

  /* avatar pixel */
  s += rect(742, 330, 112, 112, '#e8e4d7', 'rx="4"')
  s += rect(748, 336, 100, 100, '#141a24')
  s += renderAvatar(avatar, 748, 336, 100, String(data.name || data.login).charAt(0).toUpperCase())
  s += rect(742, 330, 112, 112, 'none', 'rx="4" stroke="#b9b5a8" stroke-width="2"')

  /* statistik */
  const stats = [
    { label: 'COMMITS (1Y)', value: fmt(data.stats.commits) },
    { label: 'PULL REQS', value: fmt(data.stats.prs) },
    { label: 'STARS', value: fmt(data.stats.stars) },
    { label: 'BEST STREAK', value: fmt(data.stats.streak) },
  ]
  stats.forEach((st, i) => {
    const x = 48 + i * 160
    s += text(x, 478, String(st.value), {
      size: 24,
      fill: i === 3 ? accent : C.text,
      weight: 700,
    })
    s += text(x, 492, st.label, { size: 8.5, fill: C.dim, spacing: 1.2 })
  })

  /* kapan datanya diambil; "cache" kalau sebagian berasal dari assets/data.json */
  const stamp = stampLabel(data.capturedAt, cfg.location?.timezone)
  if (stamp) {
    s += text(852, 486, data.fromCache ? `${stamp} · cache` : stamp, {
      size: 9.5,
      fill: data.fromCache ? '#b08a3c' : C.dim,
      anchor: 'end',
    })
  }

  return s
}

function sectionHeader(x, y, label, width, accent) {
  const lineStart = x + (label.length + 3) * 8.6
  return (
    text(x, y, `> ${label}`, { size: 14, fill: accent, weight: 700, spacing: 1.5 }) +
    `<line x1="${n(lineStart)}" y1="${n(y - 4)}" x2="${x + width}" y2="${n(
      y - 4,
    )}" stroke="#2b3444" stroke-width="1.2" stroke-dasharray="3 5"/>`
  )
}

/** Identicon pixel simetris, warnanya konsisten untuk nama repo yang sama. */
function identicon(seed, x, y, size) {
  const grid = 5
  const cell = size / grid
  let h = 2166136261
  for (const ch of String(seed)) {
    h ^= ch.charCodeAt(0)
    h = Math.imul(h, 16777619) >>> 0
  }
  const colors = ['#f2d16b', '#e2b94a', '#c99a2e']
  let out = rect(x, y, size, size, '#141a24', 'rx="2"')
  for (let gy = 0; gy < grid; gy++) {
    for (let gx = 0; gx < 3; gx++) {
      if (((h >>> ((gy * 3 + gx) % 31)) & 1) === 0) continue
      const color = colors[(h >>> ((gy + gx * 2) % 13)) % colors.length]
      out += rect(x + gx * cell, y + gy * cell, cell, cell, color)
      out += rect(x + (grid - 1 - gx) * cell, y + gy * cell, cell, cell, color)
    }
  }
  return out
}

function projectList(data, cfg) {
  if (data.pinned?.length) return data.pinned.slice(0, 4)
  if (Array.isArray(cfg.pinned) && cfg.pinned.length) {
    const picked = cfg.pinned
      .map((name) => data.repos.find((r) => r.name.toLowerCase() === String(name).toLowerCase()))
      .filter(Boolean)
    if (picked.length) return picked.slice(0, 4)
  }
  return [...data.repos]
    .sort((a, b) => b.stars - a.stars || String(b.pushed).localeCompare(String(a.pushed)))
    .slice(0, 4)
}

function buildProjects(data, cfg, top) {
  const accent = cfg.accent || C.accent
  const cards = projectList(data, cfg)
  let s = sectionHeader(24, top - 14, 'PROJECTS', 852, accent)

  if (!cards.length) {
    s += rect(24, top, 852, 100, '#0c0f15', 'rx="8" stroke="#232a36" stroke-width="1.5"')
    s += text(450, top + 56, 'Belum ada repo publik untuk ditampilkan.', {
      size: 12,
      fill: C.muted,
      anchor: 'middle',
    })
    return { svg: s, height: 100 }
  }

  const W = 420
  const H = 100
  const GAP = 12
  cards.forEach((repo, i) => {
    const x = 24 + (i % 2) * (W + GAP)
    const y = top + Math.floor(i / 2) * (H + GAP)

    s += rect(x, y, W, H, '#0c0f15', 'rx="8" stroke="#232a36" stroke-width="1.5"')
    s += identicon(repo.name, x + 16, y + 20, 60)
    s += text(x + 90, y + 34, truncate(repo.name, 30), { size: 13, fill: C.text, weight: 700 })

    const desc = wrap(repo.description || 'Tanpa deskripsi.', 48).slice(0, 2)
    desc.forEach((line, li) => {
      s += text(x + 90, y + 54 + li * 15, line, { size: 10, fill: '#8593a5' })
    })

    s += text(x + 90, y + 90, `★ ${repo.stars}`, { size: 9.5, fill: C.muted })
    if (repo.language) {
      s += `<circle cx="${x + 146}" cy="${y + 87}" r="4" fill="${
        LANG_COLORS[repo.language] || '#8b9aab'
      }"/>`
      s += text(x + 156, y + 90, truncate(repo.language, 16), { size: 9.5, fill: C.muted })
    }

    s += rect(x + W - 78, y + 79, 60, 16, '#161d29', 'rx="8"')
    s += text(x + W - 48, y + 90, 'Public', { size: 8.5, fill: C.dim, anchor: 'middle' })
  })

  return { svg: s, height: Math.ceil(cards.length / 2) * (H + GAP) - GAP }
}

function buildActivity(data, cfg, top) {
  const accent = cfg.accent || C.accent
  const weeks = (data.calendar || []).slice(-53)
  const panelH = 150
  let s = sectionHeader(24, top - 14, 'ACTIVITY', 852, accent)
  s += rect(24, top, 852, panelH, '#0c0f15', 'rx="10" stroke="#232a36" stroke-width="1.5"')

  const pitch = 11
  const cell = 8
  const x0 = 44
  const y0 = top + 24
  const color = (count) =>
    count === 0
      ? '#161d29'
      : count <= 2
        ? '#0e4429'
        : count <= 5
          ? '#006d32'
          : count <= 9
            ? '#26a641'
            : '#39d353'

  if (weeks.length) {
    weeks.forEach((days, w) => {
      days.forEach((day, d) => {
        s += rect(x0 + w * pitch, y0 + d * pitch, cell, cell, color(day.count), 'rx="1.5"')
      })
    })
  } else {
    // tanpa token: tetap tampilkan kerangka grafik supaya tata letak utuh
    for (let w = 0; w < 53; w++) {
      for (let d = 0; d < 7; d++) {
        s += rect(x0 + w * pitch, y0 + d * pitch, cell, cell, '#161d29', 'rx="1.5"')
      }
    }
  }

  s += text(x0, top + 118, 'Kontribusi setahun terakhir', { size: 9, fill: C.dim })

  const dayWord = (v) => (v === 1 ? 'day' : 'days')
  const stats = [
    { label: 'CURRENT STREAK', value: data.stats.current, suffix: dayWord(data.stats.current) },
    { label: 'BEST STREAK', value: data.stats.streak, suffix: dayWord(data.stats.streak) },
    { label: 'THIS YEAR', value: data.stats.year, suffix: '' },
  ]
  const sx = x0 + 53 * pitch + 26
  stats.forEach((st, i) => {
    const y = top + 36 + i * 36
    const shown = fmt(st.value)
    s += text(sx, y, shown === '—' ? '—' : `${shown}${st.suffix ? ' ' + st.suffix : ''}`, {
      size: 18,
      fill: i === 1 ? accent : C.text,
      weight: 700,
    })
    s += text(sx, y + 14, st.label, { size: 8.5, fill: C.dim, spacing: 1.2 })
  })

  return { svg: s, height: panelH }
}


/* ------------------------------------------------------------------ render */
function render(data, cfg, avatar) {
  const accent = cfg.accent || C.accent
  const room = buildRoom(data, cfg)
  const about = buildAbout(data, cfg, avatar)

  const projects = buildProjects(data, cfg, 538)
  const activityTop = 538 + projects.height + 44
  const activity = buildActivity(data, cfg, activityTop)
  const height = activityTop + activity.height + 24

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 ${height}" width="900" height="${height}" font-family="${FONT}" role="img">
  <title>${esc(`Kartu profil GitHub ${data.name} (@${data.login})`)}</title>
  <desc>${esc(
    `Ruangan pixel-art berisi monitor dengan commit terakhir, rak buku berisi bahasa pemrograman, jendela dengan cuaca di ${cfg.location?.city || 'lokasi kamu'}, kartu proyek, dan grafik kontribusi setahun terakhir.`,
  )}</desc>
  <rect width="900" height="${height}" fill="#080a0f"/>
  <rect x="0" y="300" width="900" height="${height - 300}" fill="#0b0e14"/>
  ${room}
  <rect x="0" y="298" width="900" height="3" fill="${accent}" opacity="0.35"/>
  ${about}
  ${projects.svg}
  ${activity.svg}
</svg>
`
}

/* -------------------------------------------------------------------- main */
async function main() {
  const cfg = JSON.parse(await readFile(path.join(ROOT, 'profile.config.json'), 'utf8'))
  const previousSvg = await readFile(path.join(ROOT, 'assets', 'showcase.svg'), 'utf8').catch(() => '')
  const cache = await readCache()
  const nowIso = new Date().toISOString()

  const [data, weatherFresh] = await Promise.all([fetchProfile(cfg), fetchWeather(cfg.location)])

  // Cuaca: hasil run ini -> cache -> suhu yang tersimpan di SVG lama.
  let weather = weatherFresh
  if (!weather) {
    const saved = cache?.sections?.weather
    if (saved?.data) {
      weather = saved.data
      console.log('[info] cuaca dari cache', saved.at || '')
    } else {
      weather = { temp: lastWeatherFromSvg(previousSvg).temp, code: 0, isDay: true }
    }
  }

  // Bagian yang gagal diambil dilengkapi dari cache, supaya kartu tidak bolong.
  applyCache(data, cache, nowIso)
  data.languages = languagesOf(data.repos)
  data.weather = {
    temp: weather?.temp ?? null,
    code: weather?.code ?? 0,
    isDay: weather?.isDay !== false,
  }

  let avatar = null
  if (data.avatar) {
    try {
      avatar = await pixelAvatar(data.avatar)
    } catch (err) {
      console.warn('[warn] avatar dilewati:', err.message)
    }
  }
  if (!avatar && cache?.sections?.avatar?.data) {
    avatar = cache.sections.avatar.data
    console.log('[info] avatar dari cache')
  }

  const svg = render(data, cfg, avatar)
  const outDir = path.join(ROOT, 'assets')
  await mkdir(outDir, { recursive: true })

  // Tanpa token hasilnya tidak lengkap (tanpa streak/heatmap/pinned), jadi
  // jangan menimpa SVG yang sudah ter-commit dan sedang tampil di profil.
  const fileName = TOKEN ? 'showcase.svg' : 'showcase.local.svg'
  await writeFile(path.join(outDir, fileName), svg, 'utf8')

  // Cache hanya ditulis saat ada token (jalur CI), supaya build lokal tidak
  // mengubah data yang sudah di-commit.
  if (TOKEN) {
    const snapshot = cacheSnapshot(data, cache, nowIso, avatar, weatherFresh)
    await writeFile(CACHE_FILE, JSON.stringify(snapshot, null, 2) + '\n', 'utf8')
  }

  const stamp = stampLabel(data.capturedAt, cfg.location?.timezone)
  console.log(
    `ok: assets/${fileName} (${(svg.length / 1024).toFixed(1)} KB) · ` +
      `${data.commits.length} commit · ${data.languages.length} bahasa · ` +
      `${data.repos.length} repo · cuaca ${data.weather.temp ?? '—'}°C · ` +
      `${stamp}${data.fromCache ? ' (sebagian cache)' : ''}`,
  )
  if (!TOKEN) {
    console.log('info: tanpa GITHUB_TOKEN, assets/showcase.svg tidak diubah (pakai showcase.local.svg).')
  }
}

main().catch((err) => {
  console.error('gagal:', err)
  process.exitCode = 1
})
