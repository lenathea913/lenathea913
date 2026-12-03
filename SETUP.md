# Kartu Profil GitHub (buatan sendiri)

Pengganti layanan berbayar seperti gitskins: satu skrip Node tanpa dependensi
yang membuat kartu profil SVG bergaya pixel-art, lalu memperbaruinya otomatis
lewat GitHub Actions.

Isi kartu:

- ruangan pixel-art (meja, monitor, rak buku, tanaman, kucing tidur)
- papan nama dari `displayName`
- jendela berisi cuaca terkini (Open-Meteo, tanpa API key)
- layar monitor berisi commit terakhir (animasi berjalan)
- rak buku: satu buku per bahasa pemrograman, warnanya mengikuti bahasanya
- panel ABOUT: bio, lokasi, pengikut, jumlah repo, avatar jadi pixel-art
- statistik: commit setahun terakhir, pull request, total bintang, streak terlama
- grid PROJECTS 2×2 dengan identicon pixel, bintang, dan bahasa tiap repo
  (pinned kalau token tersedia, kalau tidak repo teratas)
- panel ACTIVITY: heatmap kontribusi 53 minggu, current streak, best streak,
  dan total kontribusi tahun ini
- jam dinding di atas rak yang jarumnya berputar sendiri

## Pakai

```bash
cd github-profile
npm run build     # dengan token  -> assets/showcase.svg
                  # tanpa token   -> assets/showcase.local.svg (kartu live tidak ditimpa)
npm run preview   # hasil: preview-inline.html, buka di browser
```

Tanpa `GITHUB_TOKEN`, skrip tetap jalan memakai REST API publik — hanya angka
kontribusi, streak, dan pinned repo yang kosong. Untuk data lengkap:

```bash
GITHUB_TOKEN=ghp_xxx npm run build
```

## Cadangan data (`assets/data.json`)

Setiap build yang punya token menyimpan potongan data terakhir yang berhasil
diambil ke `assets/data.json`, dan file itu ikut di-commit oleh workflow. Kalau
run berikutnya gagal mengambil sebagian data (GraphQL kena rate limit, Open-Meteo
timeout, jaringan putus), bagian yang gagal diisi dari file ini, jadi kartu yang
di-commit tidak pernah berisi angka kosong atau heatmap bolong.

- urutan cadangan cuaca: Open-Meteo → `data.json` → suhu yang tertulis di SVG lama
- urutan cadangan avatar: unduh ulang → pixel avatar di `data.json`
- panel ABOUT menampilkan kapan datanya diambil, misal `data per 4 Des 2026 01:46 WIB`;
  kalau sebagian berasal dari cache, labelnya diberi `· cache`
- build lokal tanpa token hanya **membaca** cache, tidak menulisnya, supaya isi repo tidak berubah

## Pasang ke GitHub

1. Buat repo publik bernama **persis** `lenathea913` (samakan dengan username).
2. Salin semua isi folder ini ke repo tersebut, commit, push.
3. Buka **Settings → Actions → General → Workflow permissions**, pilih
   **Read and write permissions**, simpan.
4. (Disarankan) Buat token pribadi: **Settings → Developer settings → Personal
   access tokens (classic) → Generate new token**, centang `read:user`
   (`repo` juga kalau mau kontribusi privat ikut dihitung). Simpan sebagai
   secret repo bernama **`PROFILE_TOKEN`**. Workflow memakai
   `secrets.PROFILE_TOKEN || secrets.GITHUB_TOKEN`.

   Kenapa perlu: `GITHUB_TOKEN` milik `github-actions[bot]`, dan GraphQL
   `contributionsCollection` menghitung "hari ini" menurut identitas token yang
   meminta. Dengan token bot (UTC), kartu yang dibuat sebelum 07:00 WIB masih
   memotret tanggal kemarin sehingga current streak tampak kurang sehari dan
   total kontribusi tidak bertambah. Dengan `PROFILE_TOKEN`, kalender mengikuti
   zona waktu kamu (WIB) dan tanggal hari ini langsung ikut dihitung.
5. Jalankan workflow **Perbarui kartu profil** sekali lewat tab Actions
   (atau tunggu jadwal harian, 03:00 UTC).
6. Profil GitHub akan menampilkan `README.md` beserta kartunya.

## Kustomisasi

Semua di `profile.config.json`:

| kunci | arti |
| --- | --- |
| `username` | login GitHub yang datanya diambil |
| `displayName` | tulisan di papan nama (boleh beda dari nama profil) |
| `bio` | teks panel ABOUT, 2 baris otomatis |
| `location` | `city`, `latitude`, `longitude`, `timezone` untuk cuaca |
| `pinned` | daftar nama repo yang mau ditampilkan (kosong = otomatis) |
| `accent` | warna aksen hijau |
| `fallbackCommits` | teks monitor kalau tidak ada commit publik |

Ganti warna ruangan di objek `C` dalam `scripts/generate.mjs`.
