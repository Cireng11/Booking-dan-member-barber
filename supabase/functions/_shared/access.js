import { mapsLink, publicCatalog, staffRole } from "./shop.js";
import { staff, services, extras, day, normalize, update } from "./domain.js";
export const defaults = {
  staff,
  services,
  extras,
  accounts: [],
  inactive: {},
  rates: {},
  durations: {},
  maps_url: "",
  address: "Dago, Bandung",
  opens: "09:00",
  closes: "21:00",
  minutes: 30,
  commission: 30,
  retention: 25,
  points: 10,
  cooldown: 7,
  tolerance: 15,
};
export function empty(name) {
  return {
    ...defaults,
    name,
    address: "",
    staff: [],
    services: {},
    extras: {},
    members: [],
    queue: [],
    visits: [],
    is_pos_enabled: false,
  };
}
export const active = (s, now = Date.now()) => s.enabled && s.until_ms > now;
export const validSlug = (s) =>
  typeof s === "string" && /^[a-z0-9][a-z0-9-]{0,47}$/.test(s);
export function ensure(
  ok,
  message = "Kamu tidak memiliki akses ke halaman ini.",
) {
  if (!ok) throw Error(message);
}
export function access(db, role, user, owner) {
  if (role === "owner") ensure(user.id && owner === user.id);
  else if (role === "kasir") ensure(staffRole(db, user, owner) === "kasir");
  else ensure(role === "member" && user.phone);
  return db.members.find((m) => m.wa === user.phone);
}
export function snapshot(db, role, me) {
  if (role === "owner") return db;
  const catalog = publicCatalog(db);
  if (role === "kasir")
    return {
      ...db,
      ...catalog,
      accounts: [],
      members: db.members.map(({ id, name, wa, stamps, voucher }) => ({
        id,
        name,
        wa,
        stamps,
        voucher,
      })),
      visits: db.visits.filter((v) => v.at > Date.now() - day),
    };
  const {
    name,
    logo,
    address,
    coords,
    staff,
    services,
    minutes,
    opens,
    closes,
    points,
    tolerance,
  } = db;
  return {
    name,
    logo,
    address,
    coords,
    branch_name: db.branch_name,
    staff: catalog.staff,
    services: catalog.services,
    maps_url: db.maps_url,
    durations: { services: db.durations?.services },
    minutes,
    opens,
    closes,
    points,
    tolerance,
    members: me ? [me] : [],
    visits: db.visits.filter((v) => me && v.member === me.id),
    queue: db.queue.map((q) =>
      me && q.member === me.id
        ? q
        : { barber: q.barber, start: q.start, minutes: q.minutes },
    ),
  };
}
export function perform(db, role, user, a, owner) {
  const me = access(db, role, user, owner);
  if (role === "owner") ensure(["brand", "pos", "settings"].includes(a.type));
  if (role === "kasir")
    ensure(["add", "present", "link", "finish"].includes(a.type));
  if (role === "member") {
    if (a.type === "register") ensure(!me && normalize(a.wa) === user.phone);
    else {
      ensure(me && ["claim", "cancel", "add", "reschedule"].includes(a.type));
      if (a.type === "cancel" || a.type === "reschedule")
        ensure(db.queue.some((q) => q.id === a.id && q.member === me.id));
      a.member = me.id;
    }
  }
  if (a.type === "brand")
    ensure(
      typeof a.name === "string" &&
        (!a.logo ||
          (typeof a.logo === "string" &&
            /^data:image\/png;base64,[a-zA-Z0-9+/=]+$/.test(a.logo))),
    );
  if (a.type === "pos") ensure(typeof a.on === "boolean");
  if (a.type === "register")
    ensure(typeof a.name === "string" && a.name.length <= 50);
  if (a.type === "finish")
    ensure(
      typeof a.note === "string" &&
        a.note.length <= 1000 &&
        Array.isArray(a.items),
    );
  if (a.type === "add") {
    const walk = role === "kasir";
    a = {
      type: "add",
      id: crypto.randomUUID(),
      member: a.member || null,
      name: String(a.name || "").slice(0, 60),
      kind: walk ? "Walk-in" : "Booking",
      barber: a.barber,
      service: a.service,
      start: a.start,
    };
    ensure(
      Number.isFinite(a.start) &&
        a.start > Date.now() - 120000 &&
        a.start < Date.now() + 8 * day,
      "Waktu tidak valid.",
    );
    if (!walk) {
      const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
      const local = new Date(a.start + 7 * 3600000);
      const offset =
        local.getUTCHours() * 60 + local.getUTCMinutes() - minutes(db.opens);
      ensure(
        offset >= 0 &&
          offset % db.minutes === 0 &&
          offset + (db.durations?.services?.[a.service] ?? db.minutes) <=
            minutes(db.closes) - minutes(db.opens) &&
          a.start % 60000 === 0,
        "Slot tidak sesuai jam operasional WIB.",
      );
    }
    if (a.member) ensure(db.members.some((m) => m.id === a.member));
  }
  if (a.type === "register")
    a.member = "PG-" + crypto.randomUUID().slice(0, 12);
  if (a.type === "finish") a.operator = user.id;
  if (a.type === "settings") {
    validateSettings(db, a.settings);
    return "Pengaturan disimpan";
  }
  return update(db, a);
}
export function validateSettings(db, s) {
  ensure(
    s.branch_name?.trim() && s.branch_name.length <= 40,
    "Isi nama cabang.",
  );
  ensure(
    !s.maps_url || mapsLink(s),
    "Gunakan tautan HTTPS Google Maps yang valid.",
  );
  for (const group of ["staff", "services", "extras"]) {
    const names = group === "staff" ? s.staff : Object.keys(s[group]);
    const values = group === "staff" ? s.rates : s.durations[group] || {};
    ensure(
      (s.inactive[group] || []).every((n) => names.includes(n)),
      "Status tidak valid.",
    );
    ensure(
      Object.entries(values).every(
        ([n, v]) =>
          names.includes(n) &&
          Number.isFinite(v) &&
          (group === "staff"
            ? v >= 0 && v <= 100
            : Number.isInteger(v) &&
              v >= (group === "services" ? 1 : 0) &&
              v <= 1440),
      ),
      "Periksa komisi atau durasi.",
    );
  }
  ensure(s.address?.trim() && s.address.length <= 120, "Isi alamat cabang.");
  ensure(
    !s.coords ||
      (Array.isArray(s.coords) &&
        s.coords.length === 2 &&
        s.coords.every(
          (x, i) => Number.isFinite(x) && Math.abs(x) <= (i ? 180 : 90),
        )),
    "Koordinat tidak valid.",
  );
  for (const [key, min, max] of [
    ["minutes", 5, 240],
    ["points", 1, 20],
    ["commission", 0, 100],
    ["cooldown", 0, 365],
    ["retention", 1, 365],
    ["tolerance", 0, 120],
  ])
    ensure(
      Number.isInteger(s[key]) && s[key] >= min && s[key] <= max,
      "Periksa angka pengaturan.",
    );
  ensure(
    [s.opens, s.closes].every((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)) &&
      s.opens < s.closes &&
      +new Date("2026-01-01T" + s.closes) - new Date("2026-01-01T" + s.opens) >=
        s.minutes * 60000,
    "Periksa jam buka, tutup, dan durasi.",
  );
  for (const group of [s.services, s.extras])
    ensure(
      Object.values(group).every(
        (p) => Number.isSafeInteger(p) && p > 0 && p <= 1e9,
      ),
      "Harga harus positif.",
    );
  for (const names of [s.staff, Object.keys(s.services), Object.keys(s.extras)])
    ensure(
      names.every(
        (n) =>
          n.trim() && n.length <= 50 && !Object.hasOwn(Object.prototype, n),
      ) && new Set(names.map((n) => n.toLowerCase())).size === names.length,
      "Nama kosong, ganda, atau tidak valid.",
    );
  ensure(
    s.accounts.every(
      (a) =>
        s.staff.includes(a.name) && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a.email),
    ) && new Set(s.accounts.map((a) => a.email)).size === s.accounts.length,
    "Email kasir tidak valid atau sudah dipakai.",
  );
  ensure(
    db.queue.every(
      (q) => s.staff.includes(q.barber) && Object.hasOwn(s.services, q.service),
    ),
    "Selesaikan antrean terkait sebelum menghapus atau mengganti nama kapster dan layanan.",
  );
  ensure(
    db.members.every((m) => m.stamps <= s.points),
    "Target lebih kecil dari stamp member saat ini.",
  );
  for (const key of [...Object.keys(defaults), "coords", "branch_name"])
    db[key] = s[key];
}
