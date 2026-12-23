# Environment Variable untuk Vercel

Isi di: Vercel, pilih project, Settings, Environment Variables.
Centang Production (dan Preview kalau mau). Setelah menyimpan, WAJIB Redeploy
(Deployments, titik tiga di deploy terbaru, Redeploy) agar nilainya terbaca.

JANGAN pernah memasukkan nilai ini ke kode, ke GitHub, ke file .env yang di-commit,
atau ke APK. JANGAN kirim nilainya ke chat siapa pun.

## Daftar variabel

| Nama | Wajib? | Contoh isi | Keterangan |
|---|---|---|---|
| JWT_SECRET | WAJIB | (acak, 96 karakter) | Kunci penanda login. Tanpa ini server menjawab error 500. |
| DEVELOPER_PHONES | Disarankan | +6281234567890 | Nomormu. Pisahkan dengan koma kalau lebih dari satu. Satu-satunya cara jadi Developer. |
| DATABASE_URL | Disarankan | postgresql://user:pass@host/db?sslmode=require | Connection string Postgres (Neon atau Supabase). Kosong = SQLite sementara, data bisa hilang. |
| START_COINS | Opsional | 500 | Koin awal akun baru. Bawaan 500. |
| DAILY_COINS | Opsional | 50 | Koin klaim harian. Bawaan 50. |

Tidak perlu diisi di Vercel: PORT, SQLITE_PATH, NODE_ENV (Vercel sudah mengatur sendiri).

## Cara membuat JWT_SECRET (di Termux)

    node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

atau

    openssl rand -hex 48

Salin hasilnya langsung ke kolom Value di Vercel.

## Cara dapat DATABASE_URL (gratis)

1. Daftar di neon.tech (atau supabase.com), buat project baru.
2. Salin "connection string" Postgres. Harus berawalan postgresql://
3. Tempel ke DATABASE_URL di Vercel, lalu Redeploy.
4. Cek /api/health. Harus tertulis "db":"postgres".

Kuota gratis Neon/Supabase bisa berubah, cek halaman harga mereka.

## Cek setelah Redeploy

Buka /api/health. Hasil yang benar:

    {"ok":true,"db":"postgres","features":["groups","channels","statuses","shop","redeem","slots","moderation","devtools"],...}

- "db":"sqlite"  -> DATABASE_URL belum terisi atau belum Redeploy.
- Error 500 "JWT_SECRET" -> JWT_SECRET belum diisi atau belum Redeploy.
- features kurang -> file src/features/ belum ter-push lengkap.

## Untuk jalan di komputer/Termux (bukan Vercel)

Salin .env.example menjadi .env, isi nilainya, lalu jalankan: npm start
File .env sudah ada di .gitignore, jangan di-commit.
