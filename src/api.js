import { seed, day, normalize } from "./domain";
import {
  defaults,
  empty,
  active,
  access,
  perform,
  snapshot,
  validSlug,
  ensure,
} from "../supabase/functions/_shared/access";
import {
  subscription,
  locked,
  denied,
  staffRole,
} from "../supabase/functions/_shared/shop";
const routes = {
  "/": "member",
  "/login": "login",
  "/owner": "owner",
  "/kasir": "kasir",
  "/sys-admin": "super_admin",
};
export const role = routes[location.pathname.replace(/\/$/, "") || "/"];
const staffPage = ["login", "owner", "kasir"].includes(role);
export function destination(db) {
  if (!staffPage || locked(db)) return;
  const target = db.login ? "login" : db.staffRole;
  if (["login", "kasir", "owner"].includes(target) && target !== role)
    return "/" + target + location.search;
}
export const shop = new URLSearchParams(location.search).get("shop") || "utama";
export const demo = import.meta.env.VITE_DATA_SOURCE !== "supabase";
const admin = role === "super_admin";
const session =
  (demo ? "demo:" : "live:") +
  "session:" +
  (staffPage ? "staff" : role) +
  ":" +
  shop;
function mock() {
  const key = "pangkas.shops.v2";
  const dataKey = (s) => (s === "utama" ? "pangkas.v1" : "pangkas.shop." + s);
  function shops() {
    return (
      JSON.parse(localStorage.getItem(key) || "null") || [
        {
          slug: "utama",
          name: "Pangkas",
          enabled: true,
          until_ms: Date.now() + 30 * day,
          owner: "owner@demo.test",
        },
      ]
    );
  }
  if (!localStorage.getItem(key))
    localStorage.setItem(key, JSON.stringify(shops()));
  function load(s) {
    const raw = localStorage.getItem(dataKey(s.slug));
    const data = raw
      ? JSON.parse(raw)
      : s.slug === "utama"
        ? seed()
        : empty(s.name);
    const db = {
      ...defaults,
      name: s.name,
      accounts: [{ name: "Dimas", email: "kasir@demo.test" }],
      ...data,
    };
    if (!raw) localStorage.setItem(dataKey(s.slug), JSON.stringify(db));
    return db;
  }
  function user() {
    return JSON.parse(localStorage.getItem(session) || "null");
  }
  function request(a, identity = user()) {
    if (!identity) {
      if (admin) return { login: true };
      const s = shops().find((x) => x.slug === shop);
      ensure(s, "Cabang tidak ditemukan.");
      if (!active(s) || s.simulateLock) return denied;
      const { name, logo, address, coords, maps_url, branch_name } = load(s);
      return {
        login: true,
        name,
        logo,
        address,
        coords,
        maps_url,
        branch_name,
        ...subscription(s),
      };
    }
    const all = shops();
    if (admin) {
      ensure(identity.email === "admin@demo.test");
      if (a) {
        ensure(validSlug(a.slug));
        let s = all.find((x) => x.slug === a.slug);
        if (a.type === "create") {
          ensure(!s, "Kode toko sudah dipakai.");
          all.push({
            slug: a.slug,
            name: a.name,
            owner: a.owner.trim().toLowerCase(),
            enabled: false,
            until_ms: 0,
          });
        } else {
          ensure(s);
          if (a.type === "simulate") s.simulateLock = a.on;
          else {
            ensure(a.type === "subscription");
            s.until_ms = a.until_ms;
            s.enabled = a.enabled;
            s.trial = !!a.trial;
          }
        }
        localStorage.setItem(key, JSON.stringify(all));
      }
      return {
        shops: all.map((s) => ({
          ...s,
          ...subscription(s),
          name: load(s).branch_name || load(s).name,
        })),
      };
    }
    let s = all.find((x) => x.slug === shop);
    ensure(s, "Cabang tidak ditemukan.");
    if (!active(s) || s.simulateLock) return denied;
    const db = load(s);
    if (staffPage) {
      const actual = staffRole(db, identity, s.owner);
      ensure(actual, "Akun staf tidak aktif atau belum terdaftar.");
      if (actual !== role) {
        ensure(!a);
        return { staffRole: actual };
      }
    }
    let me = access(db, role, identity, s.owner);
    if (a) {
      const message = perform(db, role, identity, a, s.owner);
      localStorage.setItem(dataKey(shop), JSON.stringify(db));
      return { message };
    }
    if (role === "member" && !me)
      return { register: true, phone: identity.phone };
    return { ...snapshot(db, role, me), ...subscription(s) };
  }
  return {
    read: () => request(),
    write: (a) =>
      navigator.locks
        ? navigator.locks.request(key, () => request(a))
        : request(a),
    async send() {},
    async verify(value, code) {
      ensure(code === "123456", "Kode demo salah.");
      const identity =
        role === "member"
          ? { id: value, phone: normalize(value) }
          : { id: value, email: value };
      const result = request(null, identity);
      localStorage.setItem(session, JSON.stringify(identity));
      return result;
    },
    logout() {
      localStorage.removeItem(session);
    },
    subscribe(fn) {
      const listener = (e) => {
        if ([key, session, dataKey(shop)].includes(e.key) || admin) fn();
      };
      window.addEventListener("storage", listener);
      return () => window.removeEventListener("storage", listener);
    },
  };
}
async function remote() {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient(
    import.meta.env.VITE_SUPABASE_URL,
    import.meta.env.VITE_SUPABASE_ANON_KEY,
    { auth: { storageKey: session } },
  );
  const contact = (value) =>
    role === "member" ? { phone: "+" + normalize(value) } : { email: value };
  async function request(action) {
    if (!(await client.auth.getSession()).data.session) {
      if (admin) return { login: true };
      const { data, error } = await client.rpc("barber_public", { code: shop });
      if (error || !data) throw Error("Cabang tidak ditemukan.");
      return data;
    }
    const { data, error } = await client.functions.invoke("barber", {
      body: { role, shop, action },
    });
    if (error) {
      const body = await error.context?.json?.().catch(() => null);
      if (locked(body)) return denied;
      throw Error("Gagal memeriksa akses. Silakan masuk kembali.");
    }
    if (locked(data)) return denied;
    if (data.error) throw Error(data.error);
    return data;
  }
  return {
    read: () => request(),
    write: request,
    async send(value) {
      const { error } = await client.auth.signInWithOtp({
        ...contact(value),
        options: { shouldCreateUser: role === "member" || role === "login" },
      });
      if (error) throw Error(error.message);
    },
    async verify(value, token) {
      const { error } = await client.auth.verifyOtp({
        ...contact(value),
        token,
        type: role === "member" ? "sms" : "email",
      });
      if (error) throw Error(error.message);
      return request();
    },
    logout: () => client.auth.signOut({ scope: "local" }),
    subscribe(fn) {
      const ch = client
        .channel("shop:" + shop)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "barber_events",
            filter: "slug=eq." + shop,
          },
          fn,
        )
        .subscribe();
      let timer = setInterval(fn, 30000);
      return () => {
        clearInterval(timer);
        client.removeChannel(ch);
      };
    },
  };
}
export const api = demo ? mock() : await remote();
