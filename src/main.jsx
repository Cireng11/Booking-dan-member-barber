import React, { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { X, CalendarDays } from "lucide-react";
import { api, role, destination } from "./api";
import { Login, Admin } from "./Access";
import { Address } from "./Settings";
import { locked } from "../supabase/functions/_shared/shop";
import { LockKeyhole } from "lucide-react";
import { fmt } from "./domain";
import { Brand } from "./Brand";
import Customer from "./Customer";
import { Cashier, Owner, Barber } from "./Team";
import "@fontsource-variable/plus-jakarta-sans/index.css";
import "@fontsource/barlow-condensed/latin-800.css";
import "@fontsource/barlow-condensed/latin-800-italic.css";
import "./style.css";
function Modal({ title, children, close }) {
  const ref = useRef();
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={close}
      onClick={(e) => e.target === ref.current && close()}
    >
      <div className="sheet">
        <div className="between">
          <h2>{title}</h2>
          <button aria-label="Tutup" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
function App() {
  const [db, set] = useState(),
    [panel, open] = useState(null),
    [msg, tell] = useState(""),
    [error, warn] = useState(""),
    [busy, wait] = useState(false),
    [recovery, setRecovery] = useState(() => api.isRecoveryUrl?.() || false),
    [now, tick] = useState(Date.now);
  const lock = useRef(false);
  const sequence = useRef(0);
  async function refresh() {
    const n = ++sequence.current;
    try {
      const next = await api.read();
      if (n !== sequence.current) return;
      const target = destination(next);
      if (target) {
        location.replace(target);
        return;
      }
      set(next);
    } catch (e) {
      if (n !== sequence.current) return;
      set((prev) => {
        if (prev?.members || prev?.shops) {
          tell(e.message || "Gagal memperbarui data.");
          return prev;
        }
        return { error: e.message };
      });
    }
  }
  async function logout() {
    await api.logout();
    location.reload();
  }
  useEffect(() => {
    if (!role) return;
    refresh();
    const off = api.subscribe(refresh),
      offRecovery =
        api.onPasswordRecovery?.(() => setRecovery(true)) || (() => {}),
      timer = setInterval(() => tick(Date.now()), 10000);
    return () => {
      off();
      offRecovery();
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (!db?.until_ms) return;
    const timer = setTimeout(
      refresh,
      Math.max(0, Math.min(86400000, db.until_ms - Date.now() + 5)),
    );
    return () => clearTimeout(timer);
  }, [db?.until_ms, Math.floor(now / 86400000)]);
  useEffect(() => {
    if (!db?.members && !db?.shops) open(null);
  }, [db]);
  useEffect(() => {
    if (!msg || !db) return;
    let timer = setTimeout(() => tell(""), 6000);
    return () => clearTimeout(timer);
  }, [msg, !!db]);
  useEffect(() => {
    document.title = (db?.name || "Pangkas") + " — Barbershop";
  }, [db?.name]);
  if (!role) return <main className="wrap">Halaman tidak ditemukan.</main>;
  if (locked(db))
    return (
      <main className="lockscreen">
        <section role="alert">
          <LockKeyhole size={38} />
          <h2>Akses terkunci</h2>
          <p>
            Masa aktif sistem barbershop Anda telah berakhir. Silakan hubungi
            Admin untuk perpanjangan.
          </p>
          <button className="primary" onClick={refresh}>
            Cek kembali
          </button>
        </section>
      </main>
    );
  if (!db)
    return (
      <main className="wrap loading-shell" aria-busy="true">
        <div className="skeleton skeleton-title" />
        <div className="skeleton skeleton-card" />
        <div className="skeleton skeleton-row" />
        <span className="sr-only">Memuat data cabang…</span>
      </main>
    );
  if (recovery || (!db.members && !db.shops))
    return (
      <Login
        key={String(db.register) + String(db.blocked) + String(recovery)}
        db={db}
        refresh={refresh}
        logout={logout}
        recovery={recovery}
        onRecovered={() => setRecovery(false)}
      />
    );
  const me = db.members?.[0];
  if (role === "member" && !me)
    return (
      <Login db={{ login: true, ...db }} refresh={refresh} logout={logout} />
    );
  function show(title, content) {
    warn("");
    open(title ? { title, content } : null);
  }
  async function run(a) {
    if (lock.current) return;
    lock.current = true;
    wait(true);
    warn("");
    try {
      let result = await api.write(a);
      if (locked(result)) {
        ++sequence.current;
        set(result);
        return;
      }
      await refresh();
      show();
      tell(result?.message || "");
      return result || true;
    } catch (e) {
      if (panel) warn(e.message);
      else tell(e.message);
      return false;
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  const context = { db, me, show, run, now };
  const View = {
    member: Customer,
    owner: Owner,
    kasir: Cashier,
    barber: Barber,
    super_admin: Admin,
  }[role];
  return (
    <>
      <header>
        <div className="wrap">
          <Brand {...db} />
          <button onClick={logout}>Keluar</button>{" "}
        </div>
      </header>
      <main className="wrap" key={role}>
        <div className="between intro">
          <div>
            <h1>
              {role !== "member" ? (
                {
                  owner: "Dashboard Owner",
                  kasir: "Antrean Kasir",
                  barber: "Jadwal Kapster",
                  super_admin: "Admin platform",
                }[role]
              ) : (
                <>
                  Halo, {me.name.split(" ")[0]}!
                  <svg width="32" height="32" viewBox="0 0 32 32">
                    <path
                      d="M5 11 8 2M13 16 24 6M17 24 29 22"
                      stroke="#ea4029"
                      strokeWidth="4"
                      strokeLinecap="round"
                    />
                  </svg>
                </>
              )}
            </h1>
            {role !== "super_admin" && role !== "member" && (
              <small>{db.address}</small>
            )}
          </div>
          <small className="date">
            <CalendarDays />
            {fmt(now, {
              weekday: "long",
              day: "numeric",
              month: "long",
              year: "numeric",
            })}
          </small>
        </div>
        <View {...context} />
        {role === "member" && <Address db={db} />}
      </main>
      {panel && (
        <Modal key={panel.title} title={panel.title} close={() => show()}>
          <fieldset disabled={busy}>{panel.content(context)}</fieldset>
          {error && <p role="alert">{error}</p>}
        </Modal>
      )}
      {msg && (
        <button role="status" className="toast" onClick={() => tell("")}>
          {msg}
          <X />
        </button>
      )}
    </>
  );
}
createRoot(document.querySelector("#root")).render(<App />);
