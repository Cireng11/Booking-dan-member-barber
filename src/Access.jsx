import React, { useEffect, useState } from "react";
import { RotateCcw, Delete } from "lucide-react";
import { Brand } from "./Brand";
import { role, demo, api, shop } from "./api";
import { normalize, fmt, day, dateKey } from "./domain";
import { subscription } from "../supabase/functions/_shared/shop";
import { Address } from "./Settings";
import { validSlug } from "../supabase/functions/_shared/access";

export function Login({ db, refresh, logout, recovery, onRecovered }) {
  const member = role === "member";
  const [name, N] = useState(""),
    [value, V] = useState(db.phone || ""),
    [pin, PIN] = useState(""),
    [password, P] = useState(""),
    [newPassword, NP] = useState(""),
    [confirmPassword, CP] = useState(""),
    [sent, S] = useState(false),
    [code, C] = useState(""),
    [info, I] = useState(""),
    [error, E] = useState(""),
    [busy, B] = useState(false),
    [signup, A] = useState(false),
    [intro, Intro] = useState(() => !sessionStorage.getItem("zone-intro-seen")),
    [introStage, IntroStage] = useState("loading");

  useEffect(() => {
    if (!intro) return;
    const openTimer = setTimeout(() => IntroStage("opening"), 1700);
    const finishTimer = setTimeout(() => enterIntro(), 3000);
    return () => {
      clearTimeout(openTimer);
      clearTimeout(finishTimer);
    };
  }, [intro]);

  function enterIntro() {
    sessionStorage.setItem("zone-intro-seen", "1");
    Intro(false);
  }

  async function submitRecovery(e) {
    e.preventDefault();
    B(true);
    E("");
    I("");
    try {
      if (newPassword.length < 6)
        throw Error("Password baru minimal 6 karakter.");
      if (newPassword !== confirmPassword)
        throw Error("Konfirmasi password tidak cocok.");
      await api.updatePassword(newPassword);
      I("Password berhasil diperbarui. Mengarahkan ke dashboard…");
      onRecovered?.();
      await refresh();
    } catch (err) {
      E(err.message);
    } finally {
      B(false);
    }
  }

  async function submit(e) {
    e.preventDefault();
    B(true);
    E("");
    I("");
    try {
      let account = value.trim().toLowerCase();
      if (member && !/^628\d{7,12}$/.test(normalize(account)))
        throw Error("Masukkan nomor WhatsApp Indonesia yang valid.");

      // Live Supabase mode:
      // - Member: WA + PIN 4–6 digit (bcrypt hash di Postgres, tanpa SMS OTP)
      // - Staff & Super Admin: email + password via Supabase Auth
      if (!demo) {
        if (member) {
          if (!/^\d{4,6}$/.test(pin.trim()))
            throw Error("PIN harus terdiri dari 4 sampai 6 digit angka.");
          await api.memberAuth({
            phone: account,
            name,
            pin: pin.trim(),
            signup,
          });
        } else {
          await api.staffSignIn(account, password);
        }
        await refresh();
        return;
      }

      // Demo mock mode (tetap utuh untuk smoke test lokal)
      if (!sent && !db.register) {
        await api.send(account);
        S(true);
        return;
      }
      let res = db.register ? db : await api.verify(account, code);
      if (res.register && (db.register || signup)) {
        const result = await api.write({
          type: "register",
          wa: res.phone,
          name,
        });
        if (result.error) throw Error(result.error);
      }
      await refresh();
    } catch (err) {
      E(err.message);
    } finally {
      B(false);
    }
  }

  async function forgotPassword() {
    const email = value.trim().toLowerCase();
    if (!email || !email.includes("@")) {
      E("Isi email akun staf terlebih dahulu untuk reset password.");
      return;
    }
    B(true);
    E("");
    I("");
    try {
      await api.requestPasswordReset(email);
      I("Tautan reset password sudah dikirim ke email Anda.");
    } catch (err) {
      E(err.message);
    } finally {
      B(false);
    }
  }

  const heading = recovery
    ? "Password Baru"
    : {
        member: signup ? "Daftar Member" : "Masuk Member",
        login: "Masuk Staf",
        owner: "Masuk Staf",
        kasir: "Masuk Staf",
        barber: "Masuk Staf",
        super_admin: "Administrator",
      }[role];

  if (intro && !recovery && !db.error) return (
    <main className={`zone-intro ${introStage === "opening" ? "is-opening" : ""}`} aria-label="Intro Zone Hair Cut">
      <div className="intro-doors"><i /><i /></div>
      <div className="intro-content">
        <div className="pole-orbit"><span className="pole-bulb"/><span className="pole-core"/><span className="pole-cap"/></div>
        <p className="eyebrow">PADANG · EST. 2024</p>
        <h1>ZONE <em>HAIR CUT</em></h1>
        <p className="intro-caption">A quieter kind of sharp.</p>
        <div className="intro-progress"><i/></div>
        <small>Menyiapkan kursi terbaik untuk Anda</small>
        <button className="intro-enter" onClick={enterIntro}>{introStage === "loading" ? "Lewati intro" : "Masuk ke barbershop"} <span>↗</span></button>
      </div>
    </main>
  );

  return (
    <main className="wrap gate">
      <section className="booking">
        <img src="/chair-lux.png" alt="" />
        <div>
          <Brand {...db} />
          <h2>{heading}</h2>
          <small>
            {role === "super_admin"
              ? "Pengelolaan langganan"
              : db.address || shop}
          </small>
        </div>
      </section>
      <section className="sheet">
        {recovery ? (
          <form onSubmit={submitRecovery}>
            <label>
              Password baru
              <input
                type="password"
                autoComplete="new-password"
                minLength={6}
                required
                placeholder="Minimal 6 karakter"
                value={newPassword}
                onChange={(e) => NP(e.target.value)}
              />
            </label>
            <label>
              Konfirmasi password baru
              <input
                type="password"
                autoComplete="new-password"
                minLength={6}
                required
                placeholder="Ulangi password baru"
                value={confirmPassword}
                onChange={(e) => CP(e.target.value)}
              />
            </label>
            {info && <p role="status">{info}</p>}
            {error && <p role="alert">{error}</p>}
            <button className="primary" disabled={busy}>
              Simpan Password Baru
            </button>
          </form>
        ) : db.error ? (
          <>
            <h2>{db.error}</h2>
            <p>Periksa akun dan kode cabang.</p>
            <button className="primary" onClick={refresh}>
              Cek kembali
            </button>
            <button onClick={logout}>Keluar</button>
          </>
        ) : (
          <form onSubmit={submit}>
            {member && !sent && (signup || db.register) && (
              <label>
                Nama lengkap
                <input
                  autoComplete="name"
                  maxLength={50}
                  required
                  value={name}
                  onChange={(e) => N(e.target.value)}
                />
              </label>
            )}
            <label>
              {member ? "Nomor WhatsApp" : "Email"}
              <input
                type={member ? "tel" : "email"}
                required
                placeholder={member ? "08…" : "nama@email.com"}
                disabled={sent || db.register}
                value={value}
                onChange={(e) => V(e.target.value)}
              />
            </label>
            {!demo && member && (
              <div className="pin-panel">
                <label>
                {signup ? "Buat PIN (4–6 digit)" : "PIN Member"}
                <input
                  type="password"
                  inputMode="numeric"
                  pattern="[0-9]{4,6}"
                  minLength={4}
                  maxLength={6}
                  autoComplete={signup ? "new-password" : "current-password"}
                  required
                  placeholder="••••••"
                  value={pin}
                  onChange={(e) =>
                    PIN(e.target.value.replace(/\D/g, "").slice(0, 6))
                  }
                />
                </label>
                <div className="pin-dots" aria-hidden="true">{Array.from({length:6},(_,i)=><i key={i} className={i<pin.length?"filled":""}/>)}</div>
                <div className="pin-pad" aria-label="Keypad PIN">
                  {["1","2","3","4","5","6","7","8","9","clear","0","back"].map((key)=><button type="button" key={key} aria-label={key==="clear"?"Hapus PIN":key==="back"?"Hapus satu angka":key} onClick={()=>PIN(key==="clear"?"":key==="back"?pin.slice(0,-1):(pin+key).slice(0,6))}>{key==="clear"?"C":key==="back"?<Delete size={18}/>:key}</button>)}
                </div>
              </div>
            )}
            {!demo && !member && (
              <label>
                Password
                <input
                  type="password"
                  autoComplete="current-password"
                  required
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => P(e.target.value)}
                />
              </label>
            )}
            {demo && sent && (
              <label>
                Kode verifikasi
                <input
                  autoFocus
                  required
                  inputMode="numeric"
                  value={code}
                  onChange={(e) => C(e.target.value)}
                />
              </label>
            )}
            <small>
              {demo
                ? "Demo lokal · gunakan data fiktif. Kode simulasi 123456."
                : member
                  ? signup
                    ? "Buat PIN 4–6 digit untuk mengamankan kartu member & voucher Anda."
                    : "Masukkan nomor WA & PIN Anda. Lupa PIN? Minta kasir reset di toko."
                  : "Masuk dengan akun staf yang terdaftar."}
            </small>
            {info && <p role="status">{info}</p>}
            {error && <p role="alert">{error}</p>}
            <button className="primary" disabled={busy}>
              {!demo
                ? member
                  ? signup
                    ? "Daftar & Masuk"
                    : "Masuk Member"
                  : "Masuk"
                : db.register
                  ? "Simpan profil"
                  : sent
                    ? "Verifikasi & Masuk"
                    : "Kirim Kode"}
            </button>
            {!demo && !member && (
              <button
                className="signup"
                type="button"
                disabled={busy}
                onClick={forgotPassword}
              >
                Lupa password?
              </button>
            )}
            {demo && db.register ? (
              <button type="button" onClick={logout}>
                Keluar
              </button>
            ) : demo && sent ? (
              <button
                type="button"
                onClick={() => {
                  S(false);
                  C("");
                  E("");
                }}
              >
                Ubah akun
              </button>
            ) : (
              member && (
                <button
                  className="signup"
                  type="button"
                  onClick={() => {
                    A(!signup);
                    PIN("");
                    E("");
                    I("");
                  }}
                >
                  {signup ? "Sudah jadi member? Masuk" : "Daftar member baru"}
                </button>
              )
            )}
          </form>
        )}
      </section>
      {member && db.address && <Address db={db} />}
    </main>
  );
}

export function Admin({ db, run, show, now }) {
  return (
    <>
      <button
        className="primary"
        onClick={() =>
          show("Tambah barbershop", () => (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                let a = Object.fromEntries(new FormData(e.target));
                if (validSlug(a.slug)) run({ type: "create", ...a });
              }}
            >
              <label>
                Nama toko
                <input name="name" maxLength={40} required />
              </label>
              <label>
                Kode toko (huruf kecil, angka, tanda hubung)
                <input
                  name="slug"
                  pattern="[a-z0-9](?:[a-z0-9]|-){0,47}"
                  required
                />
              </label>
              {demo && (
                <label>
                  Email owner demo
                  <input name="owner" type="email" required />
                </label>
              )}
              <small>
                Cabang baru terkunci sampai pembayaran dikonfirmasi.
              </small>
              <button className="primary">Buat cabang</button>
            </form>
          ))
        }
      >
        + Tambah barbershop
      </button>
      <h2>Langganan cabang</h2>
      <section className="list">
        {db.shops.map((s) => {
          const { status } = subscription(s, now);
          return (
            <div className="row" key={s.slug}>
              <div>
                <strong>
                  {s.name}{" "}
                  <em
                    className={
                      ["trial", "active"].includes(status) ? "book" : ""
                    }
                  >
                    {status}
                  </em>
                </strong>
                <small>
                  {s.slug} ·{" "}
                  {s.subscription_ends_at
                    ? "Hingga " + fmt(Date.parse(s.subscription_ends_at) - 1)
                    : "Belum diaktifkan"}
                </small>
                {demo && (
                  <label className="simulate">
                    <input
                      type="checkbox"
                      checked={!!s.simulateLock}
                      onChange={(e) =>
                        run({
                          type: "simulate",
                          slug: s.slug,
                          on: e.target.checked,
                        })
                      }
                    />
                    Simulasi layar terkunci
                  </label>
                )}
              </div>
              <div className="actions">
                <button
                  className="dark"
                  onClick={() =>
                    show("Langganan · " + s.name, () => (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const form = new FormData(e.target);
                          run({
                            type: "subscription",
                            slug: s.slug,
                            enabled: true,
                            trial: form.get("mode") === "trial",
                            until_ms:
                              +new Date(form.get("end") + "T00:00+07:00") + day,
                          });
                        }}
                      >
                        <label>
                          Jenis akses
                          <select name="mode">
                            <option value="active">Aktif</option>
                            <option value="trial">Uji coba</option>
                          </select>
                        </label>
                        <label>
                          Aktif sampai dengan
                          <input
                            type="date"
                            required
                            name="end"
                            min={dateKey(now)}
                            defaultValue={dateKey(
                              Math.max(now, s.until_ms) + 29 * day,
                            )}
                          />
                        </label>
                        <button className="primary">Simpan langganan</button>
                      </form>
                    ))
                  }
                >
                  Aktifkan / Perpanjang
                </button>
                {status !== "suspended" && (
                  <button
                    className="link"
                    onClick={() =>
                      show("Kunci akses cabang?", () => (
                        <>
                          <p>
                            Semua sesi pelanggan dan staf {s.name} akan
                            terkunci.
                          </p>
                          <button
                            className="primary"
                            onClick={() =>
                              run({
                                type: "subscription",
                                slug: s.slug,
                                enabled: false,
                                until_ms: s.until_ms,
                              })
                            }
                          >
                            Konfirmasi suspend
                          </button>
                        </>
                      ))
                    }
                  >
                    Kunci Akses
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </section>
    </>
  );
}
