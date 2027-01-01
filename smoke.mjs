import { chromium } from "playwright";
import { build, preview } from "vite";
import assert from "node:assert/strict";
process.env.VITE_DATA_SOURCE = "mock";
await build({ build: { outDir: "dist-smoke" }, logLevel: "silent" });
const server = await preview({
  build: { outDir: "dist-smoke" },
  preview: { host: "127.0.0.1", port: 5288, strictPort: true },
});
const b = await chromium.launch({ channel: "chrome" });
try {
  const context = await b.newContext();
  const p = await context.newPage();
  p.setDefaultTimeout(4000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto("http://127.0.0.1:5288/");
  const btn = (name, scope = p) =>
    scope.getByRole("button", { name, exact: true }).click();
  const row = (name) => p.locator(".row").filter({ hasText: name });
  const dialog = p.locator("dialog");
  const base = "http://127.0.0.1:5288/";
  const go = async (path) => {
    await p.goto(base + path);
    await p.locator("form,header,.gate,.lockscreen").first().waitFor();
  };
  const login = async (value, member = false) => {
    if (
      member &&
      (await p
        .getByRole("button", { name: "Sudah jadi member? Masuk" })
        .count())
    )
      await btn("Sudah jadi member? Masuk");
    await p.locator("input").first().fill(value);
    await btn("Kirim Kode");
    await p.getByLabel("Kode verifikasi").fill("123456");
    await btn("Verifikasi & Masuk");
  };
  const switchStaff = async (path) => {
    await go("login");
    await btn("Keluar");
    await p.waitForURL(base + "login");
    await login(path + "@demo.test");
    await p.waitForURL(base + path);
  };
  await login("081200000010", true);
  await btn("Ganti cabang");
  await dialog.locator(".branch-option").first().waitFor();
  await btn("Tutup");
  for (const width of [1280, 768, 390, 320]) {
    await p.setViewportSize({ width, height: 844 });
    await p.getByText("Halo, Raka!").waitFor();
    assert(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
  }
  await btn("Tampilkan QR Saya");
  await dialog.locator('svg[height="220"]').waitFor();
  await btn("Tutup");
  await btn("Booking Sekarang");
  await dialog.locator("select").last().selectOption({ index: 1 });
  await dialog.locator(".slots button:enabled").first().click();
  await btn("Konfirmasi Booking");
  await p.getByText("Jadwal Cukur").waitFor();
  await btn("Lihat tiket");
  await dialog
    .getByText("Tunjukkan tiket ini kepada kasir saat tiba.")
    .waitFor();
  await btn("Tutup");
  await go("kasir");
  await p.waitForURL(base + "login");
  await login("kasir@demo.test");
  await p.waitForURL(base + "kasir");
  await go("owner");
  await p.waitForURL(base + "kasir");
  await btn("Hadir", row("Raka"));
  await btn("Selesai (+1 Stamp)", row("Raka"));
  await dialog.locator("input").fill("Low taper");
  await btn("Konfirmasi Selesai (+1 Stamp)");
  await p.waitForFunction(() => /Selesai hari ini\s+5/.test(document.querySelector(".cashier-summary")?.innerText || ""));
  assert.match(await p.locator(".cashier-summary").innerText(), /Stamp keluar\s+4/);
  await go("");
  await p.getByText("Low taper", { exact: true }).waitFor();
  assert.equal(await p.locator(".earned").count(), 8);
  await switchStaff("owner");
  await btn("Ubah Nama & Logo");
  await dialog.locator("input").first().fill("Teras Barber");
  await dialog.locator("input[type=file]").setInputFiles("public/icon192.png");
  await dialog.getByText("Gunakan logo bawaan").waitFor();
  await btn("Simpan Identitas");
  await p.locator('header img[src^="data:"]').waitFor();
  await p.getByRole("switch").click();
  await p.getByText("Komisi kapster", { exact: false }).waitFor();
  await p.reload();
  await p.locator('header img[src^="data:"]').waitFor();
  await switchStaff("kasir");
  await btn("Selesai & Bayar", row("Kevin"));
  await dialog.getByText(/Pomade/).click();
  await btn("QRIS");
  await btn("Simpan Transaksi (+1 Stamp)");
  await dialog.getByText("Bukti Transaksi").waitFor();
  await dialog.getByText("Rp140.000").waitFor();
  await btn("Tutup");
  await switchStaff("owner");
  await p.getByText("Rp190.000", { exact: true }).waitFor();
  await go("");
  await btn("Keluar");
  await login("081200000012", true);
  await btn("Klaim Voucher Gratis");
  await p.getByText("Voucher aktif", { exact: true }).waitFor();
  await switchStaff("kasir");
  await btn("Lock Walk-in");
  await btn("Lock Walk-in", dialog);
  await row("Tamu").first().waitFor();
  await btn("Tautkan member", row("Tamu"));
  await dialog.locator("input").fill("081200000010");
  await dialog.getByText(/Tautkan ke/).click();
  await btn("Selesai & Bayar", row("Raka"));
  await btn("Simpan Transaksi (+1 Stamp)");
  await p.getByText(/jeda 7 hari/).waitFor();
  await go("");
  await btn("Keluar");
  await btn("Daftar member baru");
  await p.locator("input").first().fill("Nara");
  await p.locator("input").last().fill("081200000099");
  await btn("Kirim Kode");
  await p.getByLabel("Kode verifikasi").fill("123456");
  await btn("Verifikasi & Masuk");
  await p.getByText("Halo, Nara!").waitFor();

  await switchStaff("owner");
  await btn("Kelola", row("Kapster & akses kasir"));
  await btn("Tambah");
  await dialog.locator(".catalog").last().locator("input").first().fill("Joko");
  await dialog
    .locator(".catalog")
    .last()
    .getByLabel("Email kasir")
    .fill("joko@demo.test");
  await dialog.locator(".catalog").last().getByLabel("Komisi (%)").fill("42");
  await btn("Simpan pengaturan");
  await p.getByText(/Dimas, Bagas, Rizky, Joko/).waitFor();
  await btn("Kelola", row("Layanan"));
  await dialog
    .locator(".catalog")
    .first()
    .getByLabel("Durasi (menit)")
    .fill("60");
  await dialog.locator(".catalog").last().getByLabel("Aktif").uncheck();
  await btn("Simpan pengaturan");
  await btn("Kelola", row("Lokasi & aturan cabang"));
  await btn("Isi koordinat manual");
  await dialog.getByLabel(/Lintang/).fill("-6.9");
  await dialog.getByLabel(/Bujur/).fill("107.6");
  await btn("Simpan pengaturan");
  await dialog.waitFor({ state: "hidden" });
  await go("");
  assert.equal(
    await p.getByText("Buka di Google Maps").getAttribute("href"),
    "https://www.google.com/maps/dir/?api=1&destination=-6.9,107.6",
  );
  await go("owner");
  await btn("Kelola", row("Lokasi & aturan cabang"));
  await dialog
    .getByLabel("Link Google Maps")
    .fill("https://maps.app.goo.gl/abcd");
  await btn("Simpan pengaturan");
  await dialog.waitFor({ state: "hidden" });
  await btn("Keluar");
  await p.waitForURL(base + "login");
  await login("joko@demo.test");
  await p.getByText("Antrean Kasir").waitFor();
  await go("");
  await btn("Booking Sekarang");
  await dialog.locator(".station").filter({ hasText: "Joko" }).click();
  assert.equal(
    await dialog.locator("select").first().locator("option").count(),
    2,
  );
  assert.equal(await dialog.locator(".slots button").count(), 23);
  assert.equal(
    await p.getByText("Buka di Google Maps").getAttribute("href"),
    "https://maps.app.goo.gl/abcd",
  );
  await btn("Tutup");
  const admin = await p.context().newPage();
  await admin.goto(base + "sys-admin");
  await admin.locator("input").fill("admin@demo.test");
  await btn("Kirim Kode", admin);
  await admin.getByLabel("Kode verifikasi").fill("123456");
  await btn("Verifikasi & Masuk", admin);
  await admin.getByLabel("Simulasi layar terkunci").click();
  await p.getByText(/Masa aktif sistem/).waitFor();
  assert(await admin.getByLabel("Simulasi layar terkunci").isChecked());
  await p.screenshot({ path: "lock-demo.png", animations: "disabled" });
  await admin.getByLabel("Simulasi layar terkunci").click();
  await p.getByText("Halo, Nara!").waitFor();
  await btn("Kunci Akses", admin);
  await btn("Konfirmasi suspend", admin);
  await p.getByText(/Masa aktif sistem/).waitFor();
  await go("kasir");
  await p.getByText(/Masa aktif sistem/).waitFor();
  await btn("Aktifkan / Perpanjang", admin);
  await admin.locator("select").selectOption("trial");
  await btn("Simpan langganan", admin);
  await admin.getByText("trial", { exact: true }).waitFor();
  await p.getByText("Antrean Kasir").waitFor();
  await btn("+ Tambah barbershop", admin);
  await admin.locator("[name=name]").fill("Cabang Dua");
  await admin.locator("[name=slug]").fill("kedua");
  await admin.locator("[name=owner]").fill("kedua@demo.test");
  await btn("Buat cabang", admin);
  await admin.getByText("Cabang Dua").waitFor();
  await p.getByText("Antrean Kasir").waitFor();
  assert.deepEqual(errors, []);
  console.log("Semua alur demo lulus");
} finally {
  await b.close();
  await server.close();
}
