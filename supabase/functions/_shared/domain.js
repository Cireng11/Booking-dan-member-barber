import { publicCatalog } from "./shop.js";
export const staff = ["Dimas", "Bagas", "Rizky"];
export const services = {
  "Gentleman Cut": 50000,
  "Haircut & Shave": 75000,
  "Kids Cut": 35000,
};
export const extras = { Pomade: 65000, "Hair Tonic": 35000 };
export const methods = ["Tunai", "QRIS", "Transfer"];
export const money = (n) => "Rp" + n.toLocaleString("id-ID");
export const day = 86400000;
export function dateKey(t) {
  let d = new Date(t);
  return new Date(+d + 7 * 3600000).toISOString().slice(0, 10);
}
export const fmt = (
  t,
  options = { day: "numeric", month: "long", year: "numeric" },
) =>
  new Date(t).toLocaleDateString("id-ID", {
    ...options,
    timeZone: "Asia/Jakarta",
  });
export const time = (t) =>
  new Date(t + 7 * 3600000).toISOString().slice(11, 16);
export const normalize = (s) => s.replace(/[ +()-]/g, "").replace(/^0/, "62");
export function available(
  db,
  barber,
  start,
  now = Date.now(),
  duration = db.minutes,
) {
  const buffer = db.buffer_minutes ?? 0;
  return (
    start >= now &&
    !db.queue.some(
      (q) =>
        q.barber === barber &&
        start < q.start + (q.minutes || 30) * 60000 &&
        q.start < start + (duration + buffer) * 60000,
    )
  );
}
export function seed(now = Date.now()) {
  let members = [
    "Raka Pratama",
    "Andi Saputra",
    "Kevin Putra",
    "Fajar Aditya",
    "Bayu Prakoso",
    "Ilham Akbar",
    "Deni Wijaya",
  ].map((name, i) => ({
    name,
    id: "PG-" + (1024 + i),
    wa: "62812000000" + (10 + i),
    stamps: [7, 4, 9, 10, 2, 5, 6][i],
    last: now - [18, 29, 38, 12, 2, 31, 47][i] * day,
  }));
  let visits = [
    "Fade 2-1, atas 2 cm",
    "Low taper, atas tetap panjang",
    "French crop, poni pendek",
    "Mid fade, tekstur natural",
    "Side part",
  ].map((note, i) => ({
    id: i,
    member: members[0].id,
    barber: staff[i % 2],
    service: Object.keys(services)[i % 2],
    at: now - [18, 47, 75, 105, 135][i] * day,
    note,
    stamp: true,
  }));
  for (let i = 0; i < 4; i++)
    visits.push({
      id: 10 + i,
      at: now,
      barber: staff[i % 3],
      method: methods[i % 3],
      total: 50000,
      commission: 15000,
      service: "Gentleman Cut",
      stamp: i !== 2,
    });
  let queue = members.slice(1, 5).map((m, i) => ({
    id: "Q" + i,
    member: m.id,
    name: m.name,
    start: now + i * 1800000,
    barber: staff[i % 3],
    service: Object.keys(services)[i % 2],
    kind: i === 1 ? "Walk-in" : "Booking",
    here: i < 2,
  }));
  members.forEach((m) => (m.lastStamp = m.last));
  return { members, queue, visits, is_pos_enabled: false };
}
function check(ok, message = "Data sudah berubah. Silakan coba lagi.") {
  if (!ok) throw Error(message);
}
export function update(db, a, now = Date.now()) {
  const { staff, services, extras } = publicCatalog(db);
  const member = db.members.find((m) => m.id === a.member);
  const q = db.queue.find((x) => x.id === a.id);
  let msg = "";
  switch (a.type) {
    case "brand":
      check(a.name.trim() && a.name.length <= 40);
      db.name = a.name;
      db.logo = a.logo;
      msg = "Identitas cabang diperbarui";
      break;
    case "pos":
      db.is_pos_enabled = a.on;
      break;
    case "register": {
      let wa = normalize(a.wa);
      check(
        /^628\d{7,11}$/.test(wa) && a.name.trim(),
        "Masukkan nama dan nomor WhatsApp Indonesia yang valid.",
      );
      check(
        !db.members.some((m) => m.wa === wa),
        "Nomor ini sudah terdaftar. Pilih akun yang tersedia.",
      );
      db.members.push({ name: a.name.trim(), wa, id: a.member, stamps: 0 });
      break;
    }
    case "claim":
      check(member?.stamps === db.points && !member.voucher);
      member.stamps = 0;
      member.voucher = true;
      msg = "Voucher siap digunakan. Tunjukkan QR saat di kasir.";
      break;
    case "add": {
      const walk = a.kind === "Walk-in";
      check(
        staff.includes(a.barber) &&
          Object.hasOwn(services, a.service) &&
          (walk || member),
      );
      check(
        available(
          db,
          a.barber,
          a.start,
          walk ? 0 : now,
          db.durations?.services?.[a.service] ?? db.minutes,
        ),
        "Slot sudah terisi atau lewat. Pilih waktu lain.",
      );
      check(
        !member || !db.queue.some((x) => x.member === member.id),
        "Member ini sudah ada di antrean.",
      );
      db.queue.push({
        ...a,
        minutes: db.durations?.services?.[a.service] ?? db.minutes,
        commissionRate: db.rates?.[a.barber] ?? db.commission,
        price: services[a.service],
        name: member?.name || a.name.trim() || "Tamu",
        here: walk,
      });
      msg = walk ? "Slot walk-in dikunci" : "Booking berhasil disimpan";
      break;
    }
    case "present":
      check(q);
      q.here = true;
      break;
    case "link":
      check(q && member && !q.member);
      check(
        !db.queue.some((x) => x.member === member.id),
        "Member ini sudah ada di antrean.",
      );
      q.member = member.id;
      q.name = member.name;
      break;
    case "cancel":
      check(q && !q.here);
      db.queue = db.queue.filter((x) => x !== q);
      break;
    case "reschedule": {
      check(q && !q.here);
      check(staff.includes(a.barber) && Object.hasOwn(services, a.service));
      const nextDur = db.durations?.services?.[a.service] ?? db.minutes;
      const otherDb = { ...db, queue: db.queue.filter((x) => x !== q) };
      check(
        available(otherDb, a.barber, a.start, now, nextDur),
        "Slot baru sudah terisi atau lewat. Jadwal lama tetap aman.",
      );
      q.barber = a.barber;
      q.service = a.service;
      q.start = a.start;
      q.minutes = nextDur;
      q.price = services[a.service];
      msg = "Jadwal booking berhasil diubah.";
      break;
    }
    case "finish": {
      check(q?.here && db.is_pos_enabled === a.pos && q.member === a.member);
      const paid = db.is_pos_enabled;
      check(!paid || methods.includes(a.method));
      check(!a.free || member?.voucher);
      let stamp = false;
      if (member) {
        if (a.free) member.voucher = false;
        else if (member.stamps >= db.points)
          msg = "Kartu penuh. Klaim voucher dulu agar bisa menambah stamp.";
        else if (member.lastStamp && now - member.lastStamp < db.cooldown * day)
          msg =
            "Kunjungan tersimpan. Stamp berikutnya bisa didapat mulai " +
            fmt(member.lastStamp + db.cooldown * day) +
            " (jeda " +
            db.cooldown +
            " hari).";
        else {
          stamp = true;
          member.stamps++;
          member.lastStamp = now;
        }
        member.last = now;
      }
      const price = a.free ? 0 : (q.price ?? db.services[q.service]);
      const items = paid
        ? Object.keys(extras).filter((x) => a.items.includes(x))
        : [];
      db.visits.unshift({
        ...q,
        at: now,
        operator: a.operator,
        note: a.note,
        stamp,
        free: a.free,
        items,
        ...(paid
          ? {
              method: a.method,
              total: price + items.reduce((s, k) => s + extras[k], 0),
              commission: Math.round(
                (price *
                  (q.commissionRate ?? db.rates?.[q.barber] ?? db.commission)) /
                  100,
              ),
            }
          : {}),
      });
      db.queue = db.queue.filter((x) => x !== q);
      msg ||= stamp
        ? "Kunjungan selesai. +1 stamp berhasil!"
        : a.free
          ? "Voucher digunakan. Kunjungan selesai."
          : "Tamu selesai tanpa stamp.";
      break;
    }
    default:
      throw Error("Aksi tidak dikenal");
  }
  return msg;
}
