# Status Handover Pangkas (Frontend + Backend Sinkron)

Frontend utama menggunakan React PWA, dan aplikasi Flutter (`mobile/`) membungkus PWA melalui WebView. Seluruh skema backend **8 tabel relasional**, **10 migrasi SQL**, **RLS 5 role**, **RPC bisnis**, dan **Edge Function `manage-cashier`** kini sudah tersinkron penuh di dalam folder `supabase/` repo ini maupun di project Supabase live (`qvdtmxjtbdwxabxmmlve`).

## Yang Sudah Selesai & Terverifikasi

- **Migrasi SQL & Edge Function Sinkron (`supabase/`):**
  - 10 file migrasi SQL (`01_core_schema_and_indexes` s/d `10_atomic_reschedule_and_checkin`) menggantikan prototipe 2 tabel lama.
  - Edge Function `supabase/functions/manage-cashier/index.ts` aktif di Supabase (`verify_jwt: true`).
- **Alur Member (`/`):**
  - Login & daftar menggunakan **Nomor WA + PIN 4–6 digit** (`bcrypt` hash + `session_token` server-side).
  - Pemilih cabang (`listBranches`), booking online dengan guard `buffer_minutes`, tiket QR booking, dan **Penjadwalan Ulang Atomik** (`member_reschedule_booking` — jadwal lama tetap aman jika slot baru bentrok).
  - Kartu member 3D, riwayat potong, dan klaim voucher 10 stamp (`member_claim_voucher`).
- **Alur Kasir (`/kasir`), Owner (`/owner`), Kapster (`/kapster`), & Super Admin (`/sys-admin`):**
  - Check-in QR tiket booking & mulai layanan divalidasi di server melalui RPC **`staff_checkin_booking`** (mendukung status `checked_in` & `in_progress` + guard `SUBSCRIPTION_LOCKED`).
  - Tombol **No-Show** (`mark_booking_no_show` → otomatis `+1 no_show_count`) dan **Reset PIN Member** (`staff_reset_member_pin`).
  - Toggle POS Modular ON/OFF, Checkout (`complete_visit`) dengan komisi kapster otomatis, bukti transaksi, audit log harian + Export CSV, daftar member, dan pengingat WA > 25 hari.
  - Role **Kapster (`/kapster`)**: kapster yang diberi akun Auth opsional kini dapat login di `/login` dan otomatis diarahkan ke `/kapster` untuk melihat jadwal & komisi pribadi hari ini (terisolasi RLS).
  - Kill Switch langganan (`admin_set_subscription` → `SUBSCRIPTION_LOCKED`).

## Cara Menjalankan & Build

1. Salin `.env.example` menjadi `.env.local` (`VITE_DATA_SOURCE=supabase`). Jangan pernah memasukkan password PostgreSQL atau `service_role` key ke frontend.
2. Jalankan `npm.cmd ci` lalu `npm.cmd run dev` untuk pengembangan lokal.
3. Jalankan `npm.cmd run build` sebelum `flutter run` di folder `mobile/`.
4. Jalankan `npm.cmd test` untuk smoke test mode mock (tidak menyentuh data produksi).
