export function subscription(s, now = Date.now()) {
  const until_ms = Number(s.until_ms) || 0;
  return {
    until_ms,
    subscription_ends_at: until_ms ? new Date(until_ms).toISOString() : null,
    status: !s.enabled
      ? "suspended"
      : until_ms <= now
        ? "expired"
        : s.trial
          ? "trial"
          : "active",
  };
}
export const locked = (s) =>
  s?.blocked ||
  s?.error_code === "SUBSCRIPTION_LOCKED" ||
  ["expired", "suspended"].includes(s?.status);
export const denied = { error_code: "SUBSCRIPTION_LOCKED", blocked: true };
export function staffRole(db, user, owner) {
  if (user.id && user.id === owner) return "owner";
  if (
    user.email &&
    db.accounts.some(
      (a) =>
        a.email === user.email.toLowerCase() &&
        !db.inactive?.staff?.includes(a.name),
    )
  )
    return "kasir";
  return null;
}
export function publicCatalog(db) {
  const visible = (group, name) => !db.inactive?.[group]?.includes(name);
  const filter = (group) =>
    Object.fromEntries(
      Object.entries(db[group]).filter(([n]) => visible(group, n)),
    );
  return {
    staff: db.staff.filter((n) => visible("staff", n)),
    services: filter("services"),
    extras: filter("extras"),
  };
}
export function mapsLink({ maps_url, coords, address }) {
  if (maps_url) {
    try {
      const u = new URL(maps_url);
      if (u.protocol !== "https:" || u.username || u.password || u.port)
        return "";
      if (
        ["maps.app.goo.gl", "maps.google.com", "maps.google.co.id"].includes(
          u.hostname,
        ) ||
        ([
          "google.com",
          "www.google.com",
          "google.co.id",
          "www.google.co.id",
          "goo.gl",
        ].includes(u.hostname) &&
          /^\/maps(?:\/|$)/.test(u.pathname))
      )
        return u.href;
    } catch {}
    return "";
  }
  return coords
    ? "https://www.google.com/maps/dir/?api=1&destination=" + coords.join(",")
    : address && address !== "Alamat belum diatur"
      ? "https://www.google.com/maps/search/?api=1&query=" +
        encodeURIComponent(address)
      : "";
}
