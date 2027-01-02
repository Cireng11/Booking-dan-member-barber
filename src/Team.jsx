import React, { useState, useEffect, useRef } from "react";
import { QRCodeSVG } from "qrcode.react";
import {
  ScanLine,
  Plus,
  MessageCircle,
  Store,
  Check,
  ChevronRight,
} from "lucide-react";
import { day, dateKey, time, fmt, money, methods, normalize } from "./domain";
import { demo, api } from "./api";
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
        timer = setInterval(() => {
          if (!el.videoWidth || !el.videoHeight) return;
          if (!c.height) {
            c.width = 400;
            c.height = Math.max(
              1,
              Math.round((400 * el.videoHeight) / el.videoWidth),
            );
          }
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
  const query = value.trim();
  const phone = normalize(query);
  let m = db.members.find(
    (m) =>
      m.id.toUpperCase() === query.toUpperCase() ||
      (phone && normalize(m.wa) === phone),
  );
  let ticket;
  try {
    const parsed = JSON.parse(value);
    if (parsed?.type === "booking")
      ticket = db.queue.find((q) => q.id === parsed.id);
  } catch {}
  let q = m && db.queue.find((q) => q.member === m.id);
  return (
    <>
      <video muted playsInline ref={video} />
      <small>{status}</small>
      <label>
        ID member atau nomor WA
        <input
          placeholder="Scan QR atau isi nomor WA"
          value={value}
          onChange={(e) => V(e.target.value)}
        />
      </label>
      {ticket ? (
        <div className="scanner-result">
          <h3>
            {ticket.name} · {ticket.service}
          </h3>
          <p>
            {fmt(ticket.start)} · {time(ticket.start)} WIB · {ticket.barber}
          </p>
          <button
            className="primary"
            disabled={ticket.here}
            onClick={() => run({ type: "present", id: ticket.id })}
          >
            {ticket.here ? "Sudah hadir" : "Check-in"}
          </button>
        </div>
      ) : m ? (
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
          {!demo &&
            (resetMode ? (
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
              <button type="button" className="link" onClick={() => RM(true)}>
                Reset PIN Member
              </button>
            ))}
        </>
      ) : (
        value && <p>ID belum dikenali.</p>
      )}
    </>
  );
}
function Checkout({ q, db, run, pos, show }) {
  const member = db.members.find((m) => m.id === q.member);
  const [note, N] = useState(""),
    [items, I] = useState([]),
    [method, M] = useState(methods[0]),
    [free, F] = useState(false);
  const { services, extras } = db;
  const price = free ? 0 : (q.price ?? services[q.service]);
  const total =
    price + items.reduce((sum, name) => sum + (extras[name] || 0), 0);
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
        onClick={async () => {
          const saved = await run({
            type: "finish",
            id: q.id,
            member: q.member,
            pos,
            note,
            items,
            method,
            free,
          });
          if (saved && pos)
            show("Bukti Transaksi", () => (
              <div className="receipt">
                <strong>{db.branch_name || db.name || "Pangkas"}</strong>
                <small>
                  {fmt(saved.receipt?.paidAt || Date.now())} · {time(saved.receipt?.paidAt || Date.now())} WIB
                </small>
                <p>
                  {q.name} · Kapster {q.barber}
                </p>
                {demo || saved.receipt ? (
                  <>
                    <p>{q.service}{items.length ? ` · ${items.join(", ")}` : ""}</p>
                    <hr />
                    <div className="between">
                      <strong>Total</strong>
                      <strong>{money(saved.receipt?.total ?? total)}</strong>
                    </div>
                    <p>{free ? "Voucher layanan digunakan · " : ""}{saved.receipt?.method || method}</p>
                    <QRCodeSVG
                      value={JSON.stringify({ type: "receipt", booking: q.id, transaction: saved.receipt?.id || null })}
                      size={130}
                      marginSize={2}
                    />
                    <small>Transaksi disimpan di sistem.</small>
                  </>
                ) : (
                  <p>Transaksi selesai. Detail pembayaran belum dapat dimuat. Periksa Audit Log Owner.</p>
                )}
              </div>
            ));
        }}
      >
        {pos ? "Simpan Transaksi" : "Konfirmasi Selesai"}
        {member && !free ? " (+1 Stamp)" : ""}
      </button>
    </>
  );
}
export function Cashier({ db, run, show, now }) {
  const pos = db.is_pos_enabled;
  const today = dateKey(now);
  const finishedToday = (db.visits || []).filter((v) => dateKey(v.at) === today);
  const activeToday = db.queue.filter((q) => dateKey(q.start) === today);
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
      <div className="metrics cashier-summary" aria-label="Ringkasan hari ini">
        <section><small>Antrean hari ini</small><h3>{activeToday.length}</h3></section>
        <section><small>Selesai hari ini</small><h3>{finishedToday.length}</h3></section>
        <section><small>Stamp keluar</small><h3>{finishedToday.filter((v) => v.stamp).length}</h3></section>
      </div>
      <section className="list">
        {!db.queue.length && <p>Belum ada antrean.</p>}
        {[...db.queue]
          .sort((a, b) => a.start - b.start)
          .map((q) => {
            const member = q.member
              ? db.members.find((m) => m.id === q.member)
              : null;
            return (
              <div key={q.id} className="row">
                <div>
                  <strong>
                    {dateKey(now) !== dateKey(q.start) && fmt(q.start)}{" "}
                    {time(q.start)}{" "}
                    <em className={q.kind === "Booking" ? "book" : ""}>
                      {q.kind}
                    </em>
                    {member?.voucher && <em>Voucher aktif</em>}
                  </strong>
                  <h3>{q.name}</h3>
                  <small>
                    {q.service} · {q.barber} {q.here ? "· Hadir" : ""}
                    {member ? ` · ${member.stamps}/${db.points} stamp` : ""}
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
                                  (no-show)? Counter no-show member akan
                                  bertambah otomatis.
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
            );
          })}
      </section>
    </>
  );
}
export function Owner({ db, run, now, show }) {
  const on = db.is_pos_enabled;
  const today = dateKey(now);
  const [auditDate, setAuditDate] = useState(today);
  const [remoteLog, setRemoteLog] = useState(null);
  const [loadingLog, setLoadingLog] = useState(false);
  const [memberQuery, setMemberQuery] = useState("");
  useEffect(() => {
    if (auditDate === today) {
      setRemoteLog(null);
      return;
    }
    let active = true;
    setLoadingLog(true);
    api
      .loadVisitsByDate(auditDate)
      .then((rows) => {
        if (active) setRemoteLog(rows);
      })
      .catch(() => {
        if (active) setRemoteLog([]);
      })
      .finally(() => {
        if (active) setLoadingLog(false);
      });
    return () => {
      active = false;
    };
  }, [auditDate, today]);
  const log =
    auditDate === today
      ? db.visits.filter((v) => dateKey(v.at) === today)
      : remoteLog || [];
  const filteredMembers = db.members.filter((m) => {
    const q = memberQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      (m.name || "").toLowerCase().includes(q) ||
      (m.wa || "").toLowerCase().includes(q) ||
      (m.id || "").toLowerCase().includes(q)
    );
  });
  function exportCsv() {
    const header = [
      "Jam",
      "Pelanggan",
      "Kapster",
      "Layanan",
      "Stamp",
      "Voucher",
      "Metode",
      "Total",
      "Komisi",
      "Catatan",
    ];
    const escape = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = log.map((v) =>
      [
        time(v.at),
        v.name || "Tamu",
        v.barber,
        v.service,
        v.stamp ? "Ya" : "Tidak",
        v.free ? "Ya" : "Tidak",
        v.method || "",
        v.total ?? "",
        v.commission ?? "",
        v.note || "",
      ]
        .map(escape)
        .join(","),
    );
    const blob = new Blob([[header.join(","), ...rows].join("\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `audit-${auditDate}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }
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
      <div className="between heading">
        <h2>Audit Log Harian</h2>
        <div className="actions">
          <input
            type="date"
            aria-label="Tanggal audit"
            value={auditDate}
            max={today}
            onChange={(e) => setAuditDate(e.target.value || today)}
          />
          <button
            type="button"
            className="dark"
            disabled={!log.length || loadingLog}
            onClick={exportCsv}
          >
            Export CSV
          </button>
        </div>
      </div>
      {loadingLog && <small>Memuat data tanggal {auditDate}…</small>}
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
        <summary>Rincian kunjungan ({log.length})</summary>
        {log.map((v) => (
          <div className="row" key={v.id}>
            {time(v.at)} · {v.name || "Tamu"} · {v.barber} ·{" "}
            {v.stamp ? "+1 stamp" : "Tanpa stamp"}{" "}
            {on && v.method && v.method + " " + money(v.total)}
          </div>
        ))}
      </details>
      <h2>Daftar Member ({db.members.length})</h2>
      <section className="list">
        <div className="row">
          <input
            type="search"
            placeholder="Cari nama, WA, atau ID member…"
            value={memberQuery}
            onChange={(e) => setMemberQuery(e.target.value)}
            style={{ width: "100%" }}
          />
        </div>
        {filteredMembers.length ? (
          filteredMembers.slice(0, 50).map((m) => (
            <div className="row" key={m.id}>
              <div>
                <strong>
                  {m.name}{" "}
                  {m.voucher && <em className="book">Voucher aktif</em>}
                </strong>
                <small>
                  {m.wa || m.id} · {m.stamps}/{db.points} stamp
                </small>
              </div>
              <small>
                {m.last ? "Terakhir " + fmt(m.last) : "Belum ada kunjungan"}
              </small>
            </div>
          ))
        ) : (
          <p>Member tidak ditemukan.</p>
        )}
      </section>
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

export function Barber({ db, run, now }) {
  const today = dateKey(now);
  const todayVisits = db.visits.filter((v) => dateKey(v.at) === today);
  const totalCommission = todayVisits.reduce(
    (sum, v) => sum + (v.commission || 0),
    0,
  );
  return (
    <>
      <div className="metrics">
        <section>
          <small>Antrean saya</small>
          <h3>{db.queue.length}</h3>
        </section>
        <section>
          <small>Selesai hari ini</small>
          <h3>{todayVisits.length}</h3>
        </section>
        {db.is_pos_enabled && (
          <section>
            <small>Komisi hari ini</small>
            <h3>{money(totalCommission)}</h3>
          </section>
        )}
      </div>
      <h2>Jadwal & Antrean Saya</h2>
      <section className="list">
        {!db.queue.length && <p>Belum ada antrean untuk Anda saat ini.</p>}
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
                  {q.service} ·{" "}
                  {q.started
                    ? "Sedang dipangkas"
                    : q.here
                      ? "Sudah check-in"
                      : "Menunggu"}
                </small>
              </div>
              <div className="actions">
                {!q.started && (
                  <button
                    className="primary"
                    onClick={() => run({ type: "present", id: q.id })}
                  >
                    <Check /> {q.here ? "Mulai Pangkas" : "Hadir & Mulai"}
                  </button>
                )}
              </div>
            </div>
          ))}
      </section>
      <h2>Riwayat Hari Ini ({todayVisits.length})</h2>
      <section className="list">
        {!todayVisits.length && <p>Belum ada layanan selesai hari ini.</p>}
        {todayVisits.map((v) => (
          <div className="row" key={v.id}>
            <div>
              <strong>
                {time(v.at)} · {v.name || "Tamu"}
              </strong>
              <small>
                {v.service} {v.note ? "· " + v.note : ""}
              </small>
            </div>
            {db.is_pos_enabled && v.commission != null && (
              <strong>{money(v.commission)}</strong>
            )}
          </div>
        ))}
      </section>
    </>
  );
}
