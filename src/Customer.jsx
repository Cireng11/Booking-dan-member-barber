import React, { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { api } from "./api";
import {
  Scissors,
  Gift,
  QrCode,
  ArrowRight,
  CalendarPlus,
  ChevronRight,
  History,
  UserRound,
  NotebookPen,
  Info,
  Crown,
  Ticket,
  ArrowUpRight,
} from "lucide-react";
import { money, day, fmt, dateKey, time, available } from "./domain";
export function Booking({
  db,
  me,
  run,
  now,
  walk = false,
  linked = false,
  rescheduleId = null,
}) {
  const { staff, services } = db;
  const checkDb = rescheduleId
    ? { ...db, queue: db.queue.filter((q) => q.id !== rescheduleId) }
    : db;
  const [instant] = useState(now);
  const initial = walk && staff.find((b) => available(checkDb, b, instant, instant));
  const [barber, B] = useState(initial || staff[0]),
    [service, S] = useState(Object.keys(services)[0]),
    [date, D] = useState(dateKey(now)),
    [slot, T] = useState(initial ? instant : null),
    [name, N] = useState("");
  const duration = db.durations?.services?.[service] ?? db.minutes;
  const buffer = db.buffer_minutes ?? 0;
  let dates = Array.from({ length: 7 }, (_, i) => now + i * day);
  let slots = Array.from(
    {
      length: Math.max(
        0,
        1 +
          Math.floor(
            ((new Date(date + "T" + db.closes + "+07:00") -
              new Date(date + "T" + db.opens + "+07:00")) /
              60000 -
              duration) /
              db.minutes,
          ),
      ),
    },
    (_, i) =>
      +new Date(date + "T" + db.opens + "+07:00") + db.minutes * 60000 * i,
  );
  if (!staff.length || !Object.keys(services).length)
    return <p>Kapster atau layanan belum tersedia. Hubungi cabang.</p>;
  if (walk) slots.unshift(instant);
  const stationState = (person) => {
    const at = slot || now;
    const booking = checkDb.queue.find(
      (q) =>
        q.barber === person &&
        at < q.start + (q.minutes || db.minutes) * 60000 &&
        q.start < at + (duration + buffer) * 60000,
    );
    if (booking) return booking.here ? "Sedang dipangkas" : "Sudah dipesan";
    return person === barber && slot ? "Kursi kamu · siap" : "Kursi siap";
  };
  return (
    <>
      <label>1. Pilih kapster</label>
      <div
        className="stations"
        role="group"
        aria-label="Pilih kursi dan kapster"
      >
        {staff.map((b) => (
          <button
            key={b}
            className={`station ${stationState(b).startsWith("Sedang") ? "is-occupied" : stationState(b).startsWith("Kursi kamu") ? "is-selected" : stationState(b) === "Sudah dipesan" ? "is-booked" : "is-available"}`}
            aria-pressed={barber === b}
            onClick={() => {
              B(b);
              T(
                walk && available(checkDb, b, instant, instant, duration)
                  ? instant
                  : null,
              );
            }}
          >
            <span className="station-scene">
              <span className="station-mirror" />
              <span className="station-floor" />
              {stationState(b).startsWith("Kursi kamu") && <span className="seat-spotlight" />}
              {(stationState(b).startsWith("Sedang") || stationState(b) === "Sudah dipesan") && <span className="seat-occupied"><i /><b>✂</b></span>}
              {stationState(b).startsWith("Kursi kamu") && <span className="seat-avatar"><i /></span>}
              <img src="/chair-lux.png" alt="" />
            </span>
            <span className="station-caption">
              <b><small>CHAIR {String(staff.indexOf(b) + 1).padStart(2, "0")}</small>{b}</b>
              <small>{stationState(b)}</small>
            </span>
          </button>
        ))}
      </div>
      <label>
        2. Pilih layanan
        <select
          value={service}
          onChange={(e) => {
            S(e.target.value);
            T();
          }}
        >
          {Object.entries(services).map(([s, p]) => (
            <option key={s} value={s}>
              {s} · {money(p)} · {db.durations?.services?.[s] ?? db.minutes}{" "}
              menit
            </option>
          ))}
        </select>
      </label>
      <label>
        3. Pilih waktu
        {!walk && (
          <select
            value={date}
            onChange={(e) => {
              D(e.target.value);
              T();
            }}
          >
            {dates.map((d, i) => (
              <option key={d} value={dateKey(d)}>
                {i === 0 ? "Hari ini · " : ""}
                {fmt(d)}
              </option>
            ))}
          </select>
        )}
      </label>
      <div className="slots">
        {slots.map((t, i) => (
          <button
            key={i}
            disabled={!available(checkDb, barber, t, walk ? instant : now, duration)}
            aria-pressed={slot === t}
            onClick={() => T(t)}
          >
            {walk && !i ? "Kini" : time(t)}
            {!walk && <small>{staff.filter((person) => available(checkDb, person, t, now, duration)).length} kursi kosong</small>}
          </button>
        ))}
      </div>
      {walk && linked ? (
        <p>{me.name}</p>
      ) : walk ? (
        <label>
          Nama tamu (opsional)
          <input value={name} onChange={(e) => N(e.target.value)} />
        </label>
      ) : (
        <small className="notice">
          <Info />
          Toleransi keterlambatan {db.tolerance} menit, prioritas antrean jika
          kursi sebelumnya molor.
        </small>
      )}
      <button
        className="primary"
        disabled={
          !slot || !available(checkDb, barber, slot, walk ? instant : now, duration)
        }
        onClick={() =>
          rescheduleId
            ? run({
                type: "reschedule",
                id: rescheduleId,
                start: slot,
                barber,
                service,
              })
            : run({
                type: "add",
                kind: walk ? "Walk-in" : "Booking",
                id: crypto.randomUUID(),
                member: walk && !linked ? null : me.id,
                name,
                start: slot,
                barber,
                service,
              })
        }
      >
        {rescheduleId
          ? "Simpan Jadwal Baru"
          : walk
            ? "Lock Walk-in"
            : "Konfirmasi Booking"}
      </button>
    </>
  );
}
function BranchPicker() {
  const [branches, setBranches] = useState([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api
      .listBranches()
      .then((rows) => {
        if (active) setBranches(rows);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, []);
  const open = (slug) => location.assign("/?shop=" + encodeURIComponent(slug));
  return (
    <>
      <p>Pilih lokasi Pangkas yang ingin dikunjungi.</p>
      {branches.length > 0 && (
        <div className="branch-list">
          {branches.map((branch) => (
            <button
              className="branch-option"
              key={branch.slug}
              onClick={() => open(branch.slug)}
            >
              <strong>{branch.name}</strong>
              <small>{branch.slug}</small>
            </button>
          ))}
        </div>
      )}
      {error && <small>{error} Masukkan kode cabang di bawah.</small>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          open(
            new FormData(e.currentTarget)
              .get("branch")
              ?.toString()
              .trim()
              .toLowerCase(),
          );
        }}
      >
        <label>
          Kode cabang
          <input
            name="branch"
            required
            pattern="[a-z0-9-]+"
            defaultValue={
              new URLSearchParams(location.search).get("shop") || "utama"
            }
          />
        </label>
        <button className="primary">Buka cabang</button>
      </form>
    </>
  );
}
function TiltCard({ children, className }) {
  const bounds = useRef(null);
  const frame = useRef(0);
  const pointer = useRef(null);
  return (
    <section
      className={className + " tilt-card"}
      onPointerEnter={(e) => {
        if (e.pointerType !== "touch")
          bounds.current = e.currentTarget.getBoundingClientRect();
      }}
      onPointerMove={(e) => {
        if (e.pointerType === "touch") return;
        pointer.current = {
          x: e.clientX,
          y: e.clientY,
          element: e.currentTarget,
        };
        if (frame.current) return;
        frame.current = requestAnimationFrame(() => {
          frame.current = 0;
          const rect = bounds.current,
            current = pointer.current;
          if (!rect || !current) return;
          const x = Math.max(
            0,
            Math.min(1, (current.x - rect.left) / rect.width),
          );
          const y = Math.max(
            0,
            Math.min(1, (current.y - rect.top) / rect.height),
          );
          current.element.style.setProperty("--tilt-x", (y - 0.5) * -8 + "deg");
          current.element.style.setProperty("--tilt-y", (x - 0.5) * 8 + "deg");
          current.element.style.setProperty("--glint-x", x * 100 + "%");
          current.element.style.setProperty("--glint-y", y * 100 + "%");
        });
      }}
      onPointerLeave={(e) => {
        cancelAnimationFrame(frame.current);
        frame.current = 0;
        bounds.current = null;
        pointer.current = null;
        e.currentTarget.style.setProperty("--tilt-x", "0deg");
        e.currentTarget.style.setProperty("--tilt-y", "0deg");
      }}
    >
      {children}
    </section>
  );
}
export default function Customer({ db, me, show, run }) {
  const [all, expand] = useState(false);
  const visits = db.visits.filter((v) => v.member === me.id);
  const next = db.queue.find((q) => q.member === me.id);
  const n = me.stamps;
  function qr() {
    show("QR Member", () => (
      <div className="center">
        <QRCodeSVG value={me.id} size={220} marginSize={2} />
        <h3>{me.name}</h3>
        {me.id}
        <p>Tunjukkan QR ini kepada kasir.</p>
        {me.voucher && <b>Voucher 1x cukur gratis aktif</b>}
      </div>
    ));
  }
  function branchPicker() {
    show("Pilih Cabang", () => <BranchPicker />);
  }
  function ticket(booking) {
    show("Tiket Booking", () => (
      <div className="ticket">
        <strong>
          <Scissors /> Reservasi Pangkas
        </strong>
        <h3>{booking.service}</h3>
        <p>
          {fmt(booking.start)} · {time(booking.start)} WIB
          <br />
          Kapster {booking.barber}
        </p>
        <div className="ticket-qr">
          <QRCodeSVG
            value={JSON.stringify({ type: "booking", id: booking.id })}
            size={184}
            marginSize={2}
          />
        </div>
        <small>Tunjukkan tiket ini kepada kasir saat tiba.</small>
        {!booking.here && (
          <div className="ticket-actions">
            <button
              className="dark"
              onClick={() =>
                show("Jadwalkan Ulang", (ctx) => (
                  <Booking {...ctx} rescheduleId={booking.id} />
                ))
              }
            >
              Jadwalkan Ulang
            </button>
            <button
              className="link"
              onClick={() =>
                show("Batalkan Booking?", () => (
                  <>
                    <p>Yakin ingin membatalkan jadwal?</p>
                    <button
                      className="primary"
                      onClick={() => run({ type: "cancel", id: booking.id })}
                    >
                      Ya, Batalkan
                    </button>
                  </>
                ))
              }
            >
              Batalkan
            </button>
          </div>
        )}
      </div>
    ));
  }
  return (
    <>
      <div className="branch-bar">
        <span>{db.branch_name || db.name || "Pangkas"}</span>
        <button className="link" onClick={branchPicker}>
          Ganti cabang
        </button>
      </div>
      <div className="cards">
        <TiltCard className="member">
          <div className="between">
            <strong>
              <Crown />
              Kartu Member
            </strong>
            <span className="id">{me.id}</span>
          </div>
          <div className="member-chip" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <div className="progress">
            <b>{n}</b> / {db.points} Stamp
          </div>
          <div className="stamps">
            {Array.from({ length: db.points }, (_, i) => (
              <div key={i} className={n > i ? "earned" : ""}>
                {n > i ? <Scissors /> : i === db.points - 1 ? <Gift /> : i + 1}
              </div>
            ))}
          </div>
          <div className="between reward">
            <div>
              {me.voucher ? (
                <strong>
                  <Ticket />
                  Voucher aktif
                </strong>
              ) : n >= db.points ? (
                <strong>Siap diklaim!</strong>
              ) : (
                <>
                  <b>{db.points - n} stamp lagi</b> untuk
                  <br />
                  gratis 1x cukur
                </>
              )}
            </div>
            <button className="white" onClick={qr}>
              <QrCode />
              Tampilkan QR Saya
            </button>
          </div>
          {n >= db.points && !me.voucher && (
            <button
              className="primary"
              onClick={() => run({ type: "claim", member: me.id })}
            >
              Klaim Voucher Gratis
            </button>
          )}
        </TiltCard>
        <section className="booking">
          <img src="/chair-lux.png" alt="" />
          <div>
            <CalendarPlus />
            <h2>{next ? "Jadwal Cukur" : "Booking Cukur"}</h2>
            {next ? (
              <>
                <p>
                  {fmt(next.start)} · {time(next.start)}
                  <br />
                  {next.service} · {next.barber}
                </p>
                <button className="primary" onClick={() => ticket(next)}>
                  Lihat tiket <ChevronRight />
                </button>
              </>
            ) : (
              <>
                <p>
                  Pilih kapster dan jam
                  <br />
                  sesuai keinginanmu.
                </p>
                <button
                  className="primary"
                  onClick={() =>
                    show("Booking Cukur", (ctx) => <Booking {...ctx} />)
                  }
                >
                  Booking Sekarang <ArrowRight />
                </button>
              </>
            )}
          </div>
        </section>
      </div>
      <div className="between heading">
        <h2>
          <History />
          Riwayat Potong
        </h2>
        {visits.length > 3 && (
          <button className="link" onClick={() => expand(!all)}>
            {all ? "Ringkas" : "Lihat semua"}
            <ArrowUpRight />
          </button>
        )}
      </div>
      <section className="list">
        {!visits.length && <p>Belum ada riwayat potong.</p>}
        {visits.slice(0, all ? undefined : 3).map((v) => (
          <button
            className="visit"
            key={v.id}
            onClick={() =>
              show("Detail Kunjungan", () => (
                <>
                  <h3>{v.service}</h3>
                  {fmt(v.at)} · Kapster {v.barber}
                  <p>{v.note || "Tanpa catatan"}</p>
                  {v.method && (
                    <p>
                      {v.items?.join(", ")} {money(v.total)} · {v.method}
                    </p>
                  )}
                  {v.stamp
                    ? "+1 stamp"
                    : v.free
                      ? "Voucher digunakan"
                      : "Tanpa stamp"}
                </>
              ))
            }
          >
            <span className="cut">
              <Scissors />
            </span>
            <span>
              <b>{v.service}</b>
              <small>{fmt(v.at)}</small>
            </span>
            <small>
              <UserRound />
              {v.barber}
            </small>
            <small>
              <NotebookPen />
              {v.note || "Tanpa catatan"}
            </small>
            <ChevronRight />
          </button>
        ))}
      </section>
    </>
  );
}
