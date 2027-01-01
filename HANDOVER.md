# Status handover Pangkas

Frontend utama menggunakan React PWA. Aplikasi Flutter membuka PWA melalui WebView. Efek kedalaman pada kartu member dan pilihan kursi dibuat dengan CSS perspective dan transform, sehingga tetap ringan di HP. Struktur Flutter native untuk Matrix4 dan Hero belum ada dalam proyek ini.

## Yang sudah diuji

- Build Vite mode mock dan mode Supabase berhasil.
- Alur mock pelanggan, booking, tiket QR, kasir, pencarian WA, ringkasan harian, POS, bukti transaksi, owner, dan simulasi kunci langganan lulus pengujian Chrome.
- Tampilan 390 px diperiksa tanpa horizontal overflow.
- `flutter analyze --no-pub` berhasil tanpa issue, dan APK debug berhasil dibangun.
- Akun owner, kasir, dan super admin live berhasil login. Pembacaan profil, cabang, booking, katalog, kartu member, dan transaksi melalui RLS berhasil. Ringkasan kasir dengan query kunjungan hari ini juga berhasil dimuat. Halaman ketiga peran terbuka pada lebar 390 px tanpa error JavaScript atau horizontal overflow.

## Integrasi live yang perlu diverifikasi sebelum serah terima

- `.env.local` memakai `VITE_DATA_SOURCE=supabase`, URL proyek Supabase, dan publishable key. Jangan memasukkan password PostgreSQL atau service role key ke frontend.
- RPC publik `get_branch_public_by_slug` dan daftar cabang merespons sukses. Endpoint SQL langsung tidak berhasil dipakai dari mesin pengembangan. Pengujian live di atas bersifat baca saja. Alur member live dan aksi tulis seperti booking, checkout, klaim voucher, serta kelola kasir belum diuji agar data cabang nyata tidak berubah.
- Repo ini masih menyimpan migrasi awal dua tabel. Adapter live memakai skema delapan tabel, RPC tambahan, dan Edge Function `manage-cashier`. SQL dan fungsi lengkap backend tersebut perlu disertakan di repo atau diverifikasi dari proyek Supabase yang dikelola tim backend.
- Backend saat ini hanya memetakan staf `owner` dan `cashier` ke dashboard. Peran kapster dengan akun pribadi, tahapan check-in terpisah dari mulai layanan, dan ringkasan harian per kapster memerlukan dukungan status, izin RLS, serta akun Auth dari backend.
- Pemilih cabang menampilkan daftar cabang yang dapat dibaca melalui API Supabase dan tetap menerima kode cabang manual.
- Penjadwalan ulang mengikuti pembatalan lalu booking ulang. Slot lama dilepas saat pembatalan. Untuk penjadwalan ulang atomik perlu RPC backend.
- Bukti transaksi live membaca total dan metode dari transaksi Supabase setelah checkout. Jika catatan transaksi belum dapat dimuat, aplikasi menyuruh kasir memeriksa Audit Log Owner. Mode demo memakai perhitungan lokal.
- Booking QR berisi ID booking dan dapat dipindai kasir. Validasi hak akses dan status check-in harus tetap dilakukan oleh backend.

Jalankan build akhir untuk Flutter dengan `npm.cmd run build` sebelum `flutter run`. `npm.cmd test` membangun mode mock di folder terpisah, sehingga hasil build live tetap tersedia.
