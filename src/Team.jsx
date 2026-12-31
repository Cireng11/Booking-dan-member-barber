import React, { useState, useEffect, useRef } from "react";
import {
  ScanLine,
  Plus,
  MessageCircle,
  Store,
  Check,
  ChevronRight,
} from "lucide-react";
import { day, dateKey, time, fmt, money, methods } from "./domain";
import { demo } from "./api";
import { Settings } from "./Settings";
import { BrandSettings } from "./Brand";
import { Booking } from "./Customer";
function Scanner({ db, run, target, show }) {
  const video = useRef(),
    [value, V] = useState(""),
    [newPin, NP] = useState(""),
    [resetMode, RM] = useState(false),
    [status, S] = useState("Membuka kamera…");
  useEffect(() => {
    let stream,
      stop = false,
      timer;
    async function start() {
      try {
        const { default: decode } = await import("jsqr");
        if (stop) return;
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
        });
        if (stop) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        let el = video.current;
        el.srcObject = stream;
        await el.play();
        if (stop) return;
        S("Arahkan kamera ke QR member.");
        let c = document.createElement("canvas"),
          ctx = c.getContext("2d", { willReadFrequently: true });
        c.width = 400;
        c.height = (400 * el.videoHeight) / el.videoWidth;
        timer = setInterval(() => {
          ctx.drawImage(el, 0, 0, c.width, c.height);
          let code = decode(
            ctx.getImageData(0, 0, c.width, c.height).data,
            c.width,
            c.height,
          );
          if (code) {
            V(code.data);
            clearInterval(timer);
            S("QR terbaca. Periksa identitas member.");
          }
        }, 250);
      } catch {
        if (!stop) S("Kamera tidak tersedia. Masukkan ID di bawah.");
      }
    }
    start();
    return () => {
      stop = true;
      clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);
  let m = db.members.find(
    (m) => m.id.toUpperCase() === value.trim().toUpperCase(),
  );
  let q = m && db.queue.find((q) => q.member === m.id);
  return (
    <>
      <video muted playsInline ref={video} />
      <small>{status}</small>
      <label>
        ID member
        <input
          placeholder="PG-1024"
          value={value}
          onChange={(e) => V(e.target.value)}
        />
      </label>
      {m ? (
        <>
          <h3>
            {m.name} · {m.stamps}/{db.points}
          </h3>
          {m.voucher && <p>Voucher gratis aktif</p>}
          {q ? (
            <button
              className="dark"
              disabled={q.here}
              onClick={() => run({ type: "present", id: q.id })}
            >
              {q.here ? "Sudah hadir" : "Hadir"} · {fmt(q.start)}{" "}
              {time(q.start)}
            </button>
          ) : (
            <>
              {db.queue
                .filter((x) => !x.member && (!target || target === x.id))
                .map((x) => (
                  <button
                    className="dark"
                    key={x.id}
                    onClick={() =>
                      run({ type: "link", id: x.id, member: m.id })
                    }
                  >
                    Tautkan ke {x.name} · {time(x.start)}
                  </button>
                ))}
              {!target && (
                <button
                  className="primary"
                  onClick={() =>
                    show("Lock Walk-in", (ctx) => (
                      <Booking {...ctx} me={m} walk linked />
                    ))
                  }
                >
                  + Lock Walk-in · {m.name}
                </button>
              )}
            </>
          )}
          {!demo && (
            resetMode ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  run({ type: "reset_pin", member: m.id, pin: newPin.trim() });
                }}
              >
                <label>
                  PIN baru member (4–6 digit)
                  <input
                    type="password"
                    inputMode="numeric"
                    pattern="[0-9]{4,6}"
                    minLength={4}
                    maxLength={6}
                    required
                    placeholder="Contoh: 123456"
                    value={newPin}
                    onChange={(e) =>
                      NP(e.target.value.replace(/\D/g, "").slice(0, 6))
                    }
                  />
                </label>
                <button className="dark">Simpan PIN Baru</button>
              </form>
            ) : (
              <button
                type="button"
                className="link"
                onClick={() => RM(true)}
              >
                Reset PIN Member
              </button>
            )
          )}
        </>
      ) : (
        value && <p>ID belum dikenali.</p>
      )}
    </>
  );
}
function Checkout({ q, db, run, pos }) {
  const member = db.members.find((m) => m.id === q.member);
  const [note, N] = useState(""),
    [items, I] = useState([]),
    [method, M] = useState(methods[0]),
    [free, F] = useState(false);
  const { services, extras } = db;
  const price = free ? 0 : (q.price ?? services[q.service]);
  return (
    <>
      <h3>
        {q.name} · {q.barber}
      </h3>
      <div className="between">
        {q.service}
        {pos && money(price)}
      </div>
      <label>
        Catatan gaya rambut
        <input
          value={note}
          onChange={(e) => N(e.target.value)}
          placeholder="Fade 2-1, atas 2 cm"
        />
      </label>
      {member?.voucher && (
        <label className="between">
          Gunakan voucher gratis
          <input
            type="checkbox"
            checked={free}
            onChange={(e) => F(e.target.checked)}
          />
        </label>
      )}
      {pos && (
        <>
          <h3>Produk tambahan</h3>
          {Object.entries(extras).map(([name, p]) => (
            <label className="between" key={name}>
              {name} · {money(p)}
              <input
                type="checkbox"
                checked={items.includes(name)}
                onChange={(e) =>
                  I(
                    e.target.checked
                      ? [...items, name]
                      : items.filter((x) => x !== name),
                  )
                }
              />
            </label>
          ))}
          <h3 className="between">
            Total{" "}
            <span>
              {money(price + items.reduce((s, k) => s + extras[k], 0))}
            </span>
          </h3>
          <div className="choices">
            {methods.map((s) => (
              <button key={s} aria-pressed={s === method} onClick={() => M(s)}>
                {s}
              </button>
            ))}
          </div>
        </>
      )}
      {!member && <p>Tamu tanpa member tidak menerima stamp.</p>}
      <button
        className="primary"
        onClick={() =>
          run({
            type: "finish",
            id: q.id,
            member: q.member,
            pos,
            note,
            items,
            method,
            free,
          })
        }
      >
        {pos ? "Simpan Transaksi" : "Konfirmasi Selesai"}
        {member && !free ? " (+1 Stamp)" : ""}
      </button>
    </>
  );
}
export function Cashier({ db, run, show, now }) {
  const pos = db.is_pos_enabled;
  const scan = (target) =>
    show("Scan QR Member", (ctx) => <Scanner {...ctx} target={target} />);
  return (
    <>
      <div className="actions">
        <strong>POS {pos ? "ON" : "OFF"}</strong>
        <button className="dark" onClick={() => scan()}>
          <ScanLine />
          Scan QR Member
        </button>
        <button
          className="primary"
          onClick={() =>
            show("Lock Walk-in", (ctx) => <Booking {...ctx} walk />)
          }
        >
          <Plus />
          Lock Walk-in
        </button>
      </div>
      <section className="list">
        {!db.queue.length && <p>Belum ada antrean.</p>}
        {[...db.queue]
          .sort((a, b) => a.start - b.start)
          .map((q) => (
            <div key={q.id} className="row">
              <div>
                <strong>
                  {dateKey(now) !== dateKey(q.start) && fmt(q.start)}{" "}
                  {time(q.start)}{" "}
                  <em className={q.kind === "Booking" ? "book" : ""}>
                    {q.kind}
                  </em>
                </strong>
                <h3>{q.name}</h3>
                <small>
                  {q.service} · {q.barber} {q.here ? "· Hadir" : ""}
                </small>
              </div>
              <div className="actions">
                {!q.member && (
                  <button
                    onClick={() => scan(q.id)}
                    aria-label="Tautkan member"
                  >
                    <ScanLine />
                  </button>
                )}
                {!q.here ? (
                  <>
                    <button
                      className="dark"
                      onClick={() => run({ type: "present", id: q.id })}
                    >
                      <Check /> Hadir
                    </button>
                    {!demo && (
                      <button
                        className="link"
                        onClick={() =>
                          show("Tandai No-Show?", () => (
                            <>
                              <p>
                                Tandai booking {q.name} sebagai tidak hadir
                                (no-show)? Counter no-show member akan bertambah
                                otomatis.
                              </p>
                              <button
                                className="primary"
                                onClick={() =>
                                  run({ type: "no_show", id: q.id })
                                }
                              >
                                Konfirmasi No-Show
                              </button>
                            </>
                          ))
                        }
                      >
                        No-Show
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    className="primary"
                    onClick={() =>
                      show(
                        pos ? "Selesai & Bayar" : "Selesaikan Kunjungan",
                        (ctx) => <Checkout {...ctx} q={q} pos={pos} />,
                      )
                    }
                  >
                    {pos
                      ? "Selesai & Bayar"
                      : q.member
                        ? "Selesai (+1 Stamp)"
                        : "Selesai"}
                    <ChevronRight />
                  </button>
                )}
              </div>
            </div>
          ))}
      </section>
    </>
  );
}
export function Owner({ db, run, now, show }) {
  const on = db.is_pos_enabled;
  const log = db.visits.filter((v) => dateKey(v.at) === dateKey(now));
  const due = db.members
    .filter((m) => m.last && now - m.last > db.retention * day)
    .sort((a, b) => a.last - b.last);
  const stats = [
    ["Pelanggan selesai", log.length],
    ["Stamp keluar", log.filter((v) => v.stamp).length],
  ];
  if (on)
    for (const method of methods)
      stats.push([
        method,
        money(log.reduce((s, v) => s + (v.method === method ? v.total : 0), 0)),
      ]);
  return (
    <>
      <section className="list">
        <div className="row">
          <div>
            <strong>
              <Store />
              Pengaturan Cabang
            </strong>
            <small>Mode Kasir / POS · {on ? "ON" : "OFF"}</small>
          </div>
          <button
            role="switch"
            aria-label="Mode Kasir / POS"
            aria-checked={on}
            onClick={() => run({ type: "pos", on: !on })}
          >
            <i />
          </button>
        </div>
        <div className="row">
          <strong>{db.name || "Pangkas"}</strong>
          <button
            className="dark"
            onClick={() =>
              show("Identitas Cabang", (ctx) => <BrandSettings {...ctx} />)
            }
          >
            Ubah Nama & Logo
          </button>
        </div>
      </section>
      <Settings db={db} show={show} />
      <h2>Audit Log Harian</h2>
      <div className="metrics">
        {stats.map(([k, v]) => (
          <section key={k}>
            <small>{k}</small>
            <h3>{v}</h3>
          </section>
        ))}
      </div>
      {on && (
        <>
          <h3>Komisi kapster</h3>
          <div className="metrics">
            {[...new Set([...db.staff, ...log.map((v) => v.barber)])].map(
              (b) => (
                <section key={b}>
                  {b}
                  <h3>
                    {money(
                      log.reduce(
                        (s, v) => s + (v.barber === b ? v.commission || 0 : 0),
                        0,
                      ),
                    )}
                  </h3>
                </section>
              ),
            )}
          </div>
        </>
      )}
      <details>
        <summary>Rincian kunjungan hari ini</summary>
        {log.map((v) => (
          <div className="row" key={v.id}>
            {time(v.at)} · {v.name || "Tamu"} · {v.barber} ·{" "}
            {v.stamp ? "+1 stamp" : "Tanpa stamp"}{" "}
            {on && v.method && v.method + " " + money(v.total)}
          </div>
        ))}
      </details>
      <h2>Waktunya Cukur Lagi</h2>
      <section className="list">
        {due.length ? (
          due.map((m) => (
            <div className="row" key={m.id}>
              <div>
                <strong>{m.name}</strong>
                <small>
                  Terakhir {fmt(m.last)} · {Math.floor((now - m.last) / day)}{" "}
                  hari lalu
                </small>
              </div>
              <a
                href={
                  "https://wa.me/" +
                  m.wa +
                  "?text=" +
                  encodeURIComponent(
                    "Halo " +
                      m.name +
                      ", sudah waktunya cukur lagi di " +
                      (db.name || "Pangkas") +
                      "! Mau kami bantu pilih jadwal?",
                  )
                }
                target="_self"
                rel="noreferrer"
              >
                <MessageCircle />
                Kirim Pengingat WA
              </a>
            </div>
          ))
        ) : (
          <p>Belum ada pelanggan yang perlu diingatkan.</p>
        )}
      </section>
    </>
  );
}
