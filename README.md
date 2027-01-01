# Pangkas Barbershop

Antarmuka utama memakai React, Vite, dan PWA. Folder `mobile/` adalah aplikasi Flutter yang membuka hasil build PWA melalui WebView. Data diatur melalui adapter `src/api.js`, dengan pilihan demo lokal atau Supabase.

## Menjalankan proyek

Di PowerShell gunakan `npm.cmd` agar tidak terhalang kebijakan `npm.ps1`.

```powershell
Copy-Item .env.example .env.local
npm.cmd ci
npm.cmd run dev
```

Isi `VITE_DATA_SOURCE=mock` untuk demo. Kode verifikasi demo adalah `123456`. Untuk Supabase isi `VITE_DATA_SOURCE=supabase`, `VITE_SUPABASE_URL`, dan `VITE_SUPABASE_ANON_KEY` dengan publishable key proyek. `.env.local` tidak boleh di-commit. Password PostgreSQL dan service role key tidak boleh dimasukkan ke kode frontend.

| Rute | Fungsi |
| --- | --- |
| `/` | Daftar atau masuk member dengan WA dan PIN, kartu stamp, booking, tiket QR, riwayat |
| `/login` | Login owner dan kasir, lalu diarahkan ke dashboard sesuai role |
| `/kasir` | Antrean, check-in, QR atau nomor WA, walk-in, POS atau stamp saja |
| `/owner` | Pengaturan cabang, kapster, katalog, audit, retensi |
| `/sys-admin` | Panel platform tersembunyi untuk akses langganan |

Cabang default memakai slug `utama`. Untuk cabang lain tambahkan `?shop=slug-cabang` pada URL. Pemilih cabang tersedia di halaman pelanggan. Kapster dapat dikelola owner tanpa akun. Jika diberi email akses kasir, ia masuk melalui `/login` sebagai kasir.

## Build, tes, dan deploy

```powershell
npm.cmd test
npm.cmd run build
npm.cmd run preview
```

`npm.cmd test` menguji alur demo di Chrome dengan build terpisah. `npm.cmd run build` menghasilkan `dist/` untuk hosting PWA dan menyalin hasilnya ke `mobile/webapp/`. Hosting harus mengarahkan rute aplikasi yang tidak ditemukan ke `index.html`. Konfigurasi Vercel ada di repo. Saat deploy, salin tiga variabel `VITE_*` dari `.env.local` ke environment hosting, lalu build ulang.

Untuk Android, jalankan `flutter pub get`, `flutter analyze`, dan `flutter build apk` dari folder `mobile/` setelah build web. Flutter dapat membuka aset web lokal atau domain HTTPS melalui `--dart-define=PWA_URL=https://domain.example`. Build rilis memerlukan signing Android atau iOS milik pemilik aplikasi.

## Backend dan keamanan

Proyek Supabase live saat ini memakai tabel relasional seperti `branches`, `profiles`, `bookings`, `member_cards`, `catalog_items`, dan `transactions`, beserta RPC untuk member, booking, stamp, dan langganan. Migrasi di folder `supabase/migrations/` adalah prototipe awal dengan skema berbeda. **Jangan jalankan migrasi lama itu pada proyek Supabase live.** Simpan migrasi skema live dan Edge Function `manage-cashier` dari tim backend dalam version control sebelum serah terima.

Hak akses owner, kasir, dan super admin harus diputuskan oleh Supabase Auth, profil, dan RLS. Mode mock hanya untuk desain dan demo lokal. Penagihan langganan pada panel admin diperiksa manual. Alur penulisan live perlu uji staging sebelum digunakan untuk pembayaran nyata. Detail hasil verifikasi dan batasannya dicatat di [HANDOVER.md](HANDOVER.md).
