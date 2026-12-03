// Membuat preview-inline.html: satu file HTML mandiri berisi SVG kartu,
// supaya bisa dibuka langsung di browser tanpa server.
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const svg = (await readFile(path.join(ROOT, 'assets', 'showcase.svg'), 'utf8')).replace(/^<\?xml[^>]*\?>/, '')

const html = `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8" />
<title>Pratinjau kartu profil</title>
<style>
  html, body { margin: 0; background: #05070b; display: grid; place-items: center; min-height: 100vh; }
  svg { width: min(900px, 100vw); height: auto; }
</style>
</head>
<body>${svg}</body>
</html>`

await writeFile(path.join(ROOT, 'preview-inline.html'), html, 'utf8')
console.log('ok: preview-inline.html')
