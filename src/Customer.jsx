import React, { useState } from "react";
import { QRCodeSVG } from "qrcode.react";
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
export function Booking({ db, me, run, now, walk = false, linked = false }) {
  const { staff, services } = db;
  const [instant] = useState(now);
  const initial = walk && staff.find((b) => available(db, b, instant, instant));
  const [barber, B] = useState(initial || staff[0]),
    [service, S] = useState(Object.keys(services)[0]),
    [date, D] = useState(dateKey(now)),
    [slot, T] = useState(initial ? instant : null),
    [name, N] = useState("");
  const duration = db.durations?.services?.[service] ?? db.minutes;
  let dates = Array.from({ length: 7 }, (_, i) => now + i * day);
  let slots = Array.from(
    {
      length: Math.max(
        0,
        1 +
          Math.floor(
            ((new Date(date + "T" + db.closes) -
              new Date(date + "T" + db.opens)) /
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
  return (
    <>
      <label>1. Pilih kapster</label>
      <div className="choices">
        {staff.map((b) => (
          <button
            key={b}
            aria-pressed={barber === b}
            onClick={() => {
              B(b);
              T(
                walk && available(db, b, instant, instant, duration)
                  ? instant
                  : null,
              );
            }}
          >
            {b}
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
            disabled={!available(db, barber, t, walk ? instant : now, duration)}
            aria-pressed={slot === t}
            onClick={() => T(t)}
          >
            {walk && !i ? "Kini" : time(t)}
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
          !slot || !available(db, barber, slot, walk ? instant : now, duration)
        }
        onClick={() =>
          run({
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
        {walk ? "Lock Walk-in" : "Konfirmasi Booking"}
      </button>
    </>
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
  return (
    <>
      <div className="cards">
        <section className="member">
          <div className="between">
            <strong>
              <Crown />
              Kartu Member
            </strong>
            <span className="id">{me.id}</span>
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
        </section>
        <section className="booking">
          <img src="/chair.png" alt="" />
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
                <button
                  className="primary"
                  onClick={() =>
                    show("Jadwal Cukur", () => (
                      <>
                        <h3>
                          {next.service} · {next.barber}
                        </h3>
                        {fmt(next.start)} · {time(next.start)}
                        {next.here ? (
                          <p>Sudah hadir</p>
                        ) : (
                          <button
                            className="dark"
                            onClick={() => run({ type: "cancel", id: next.id })}
                          >
                            Batalkan booking
                          </button>
                        )}
                      </>
                    ))
                  }
                >
                  Detail <ChevronRight />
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
