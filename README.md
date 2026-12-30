# Pangkas · PWA dan Flutter WebView

## Coba di komputer

Jalankan `npm.cmd ci` pada instalasi baru, lalu `npm.cmd run dev`. Gunakan alamat Vite yang tercetak. Di Chrome, buka halaman berbeda di beberapa tab agar pembaruan data langsung terlihat. Mode mock menyimpan data pada browser dan origin yang sama. Jangan gunakan data asli. Kode demo adalah **123456**.

| Halaman | Akun contoh untuk toko utama |
|---|---|
| / | Daftar dengan nama dan nomor WA fiktif atau pilih Masuk untuk akun Raka 081200000010 |
| /login → /kasir | kasir@demo.test |
| /login → /owner | owner@demo.test |
| /sys-admin | admin@demo.test |

Untuk cabang lain tambahkan `?shop=kode-toko` di akhir URL. Contoh `/owner?shop=zone`. Tanpa parameter, kode toko adalah `utama`. Berikan URL pelanggan saja ke pelanggan. Owner dan kasir memakai satu sesi staf per toko. Akun menentukan dashboard setelah login. Sesi pelanggan dan super admin terpisah. Gunakan Keluar setelah selesai di perangkat bersama.

1. Super admin menambah toko. Cabang baru berstatus suspended. Pilih Aktifkan / Perpanjang lalu tentukan jenis akses trial atau active dan tanggal akhir (inklusif, WIB). Jika waktunya habis status menjadi expired. Kunci Akses mengubahnya ke suspended. Pembayaran diperiksa manual. Di mode mock buka toko di tab kedua dan centang Simulasi layar terkunci untuk menguji SUBSCRIPTION_LOCKED tanpa mengubah masa aktif. Hapus centang untuk mengembalikan status sesungguhnya.
2. Owner mengatur identitas, kapster, layanan, harga, produk, jam, durasi slot, toleransi, target stamp, jeda, komisi dan retensi. Harga layanan, durasi dan persentase komisi disalin saat booking. Menu Layanan menentukan tipe service, Produk menentukan product. Nonaktifkan item untuk menyembunyikannya tanpa menghapus riwayat. Jam menggunakan WIB. Hapus email untuk mencabut akses kasir. Nama kapster tanpa email tetap muncul di booking. Kasir memiliki akses antrean seluruh cabang.
3. Di Lokasi & aturan cabang isi nama cabang, alamat dan tautan Google Maps. Jika tidak ada tautan, aplikasi memakai koordinat untuk petunjuk arah atau mencari alamat di Maps. Tidak ada permintaan GPS pelanggan.
4. QR adalah ID pencarian. POS mencatat metode pembayaran. Transaksi voucher tidak memberi stamp baru. Foto logo diubah menjadi PNG maksimum 256 piksel, nama aplikasi terpasang dan ikon launcher tetap bawaan.

## Supabase untuk pengembangan integrasi

Mode demo menyimpan seluruh data di localStorage dan tidak melindungi akses produksi. Jangan menjual akses dengan mode mock. Kode berikut merupakan rancangan integrasi yang perlu diuji pada proyek Supabase staging terpisah.

1. Terapkan [migrasi SQL](supabase/migrations/202612280001_barber.sql) lalu [migrasi langganan](supabase/migrations/202612280002_subscription.sql) satu kali pada proyek dengan Supabase Auth dan publikasi supabase_realtime. Deploy [Edge Function barber](supabase/functions/barber/index.ts) beserta folder _shared dengan `supabase functions deploy barber` dari proyek yang sudah terhubung. Fungsi memeriksa token lewat auth.getUser. Jangan menaruh service role key di Vite.
2. Konfigurasikan provider SMS untuk OTP nomor HP. Atur template login dan konfirmasi email agar menampilkan kode `{{ .Token }}`. Pelanggan memverifikasi nomor WA melalui SMS. Kasir perlu email yang didaftarkan owner. Supabase Auth harus mengizinkan pembuatan akun menggunakan OTP. Akun Auth saja tidak memberi hak staf.
3. Buat akun admin dan owner melalui Supabase Auth, verifikasi email, lalu gunakan UUID yang benar di SQL Editor. Ganti placeholder sebelum menjalankan contoh berikut.

```sql
-- Satu kali untuk akun pengelola platform.
insert into public.barber_admins (user_id)
values ('UUID-ADMIN'::uuid) on conflict do nothing;
```

4. Salin .env.example menjadi .env.local. Set VITE_DATA_SOURCE=supabase, VITE_SUPABASE_URL dan VITE_SUPABASE_ANON_KEY publik. Restart Vite atau build ulang. Login di /sys-admin dan buat toko, misalnya `utama`. Hubungkan owner di SQL Editor. Tidak ada opsi naik peran di UI.

```sql
update public.barber_shops
set owner_id = 'UUID-OWNER'::uuid
where slug = 'utama'
returning slug, owner_id;
```

5. Aktifkan toko setelah pembayaran dikonfirmasi. Tes akun beda cabang, penolakan token, pencabutan akun, kedaluwarsa, konflik slot, SMS, email, tautan peta, kamera dan sinkronisasi lintas perangkat sebelum rilis. Realtime hanya menyebarkan kode toko dan revisi. Pemeriksaan ulang berjalan tiap 30 detik. Data operasional tersimpan sebagai JSON per toko dengan pengecekan revisi untuk prototipe. Untuk volume besar, pisahkan tabel transaksi, katalog dan akun, gunakan Storage untuk logo dan siapkan audit pembayaran. Verifikasi kembali konfigurasi akses, retensi data serta batas OTP sebelum pemakaian komersial.

## Build dan tes

- `npm.cmd run build` menghasilkan dist dan menyalin aset ke mobile/webapp.
- `npm.cmd run preview` untuk uji PWA. Hosting perlu fallback halaman ke index.html untuk rute peran. Konfigurasi Vercel sudah disediakan.
- `npm.cmd test` setelah build mock menjalankan Playwright di Google Chrome. Jangan arahkan ke data produksi.
- Dari folder mobile, jalankan `flutter pub get` dan `flutter run`. Default APK membuka pelanggan dengan aset lokal melalui 127.0.0.1 port 38429. Untuk aplikasi staf dapat gunakan `flutter run --dart-define=START_PATH=/login?shop=utama`. Untuk PWA online gunakan `flutter run --dart-define=PWA_URL=https://domain-anda.example/login?shop=utama`. Gunakan domain HTTPS tepercaya. Android memerlukan compile SDK 37, iOS memerlukan macOS dan Xcode. Siapkan signing produksi sendiri.

## Struktur

- src/main.jsx dan src/Access.jsx mengatur sesi, akses dan admin.
- src/Settings.jsx dan src/Brand.jsx mengatur konfigurasi cabang.
- src/Customer.jsx dan src/Team.jsx memuat tampilan operasional. Tampilan dan animasi di src/style.css.
- src/api.js menangani adapter lokal dan Supabase. supabase/functions/_shared berisi aturan akses dan transaksi yang dipakai keduanya.
- mobile/lib/main.dart menangani WebView, izin perangkat dan tautan eksternal.
