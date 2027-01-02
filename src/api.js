import { seed, day, dateKey, normalize } from "./domain";
import {
  defaults,
  empty,
  active,
  access,
  perform,
  snapshot,
  validSlug,
  ensure,
  validateSettings,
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
  "/kapster": "barber",
  "/sys-admin": "super_admin",
};
export const role = routes[location.pathname.replace(/\/$/, "") || "/"];
const staffPage = ["login", "owner", "kasir", "barber"].includes(role);

export function destination(db) {
  if (!staffPage || locked(db)) return;
  const target = db.login ? "login" : db.staffRole;
  const routePath = target === "barber" ? "kapster" : target;
  if (["login", "kasir", "owner", "barber"].includes(target) && target !== role)
    return "/" + routePath + location.search;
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

// ----------------------------------------------------------------------------
// MOCK ADAPTER (Local demo / Playwright smoke tests when VITE_DATA_SOURCE=mock)
// ----------------------------------------------------------------------------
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
    async listBranches() {
      return shops()
        .filter((item) => active(item) && !item.simulateLock)
        .map((item) => ({
          slug: item.slug,
          name: load(item).branch_name || load(item).name,
        }));
    },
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
    async updatePassword() {
      throw Error("Tidak tersedia di mode demo.");
    },
    isRecoveryUrl() {
      return false;
    },
    onPasswordRecovery() {
      return () => {};
    },
    async loadVisitsByDate(d) {
      const s = shops().find((x) => x.slug === shop);
      if (!s) return [];
      return (load(s).visits || []).filter((v) => dateKey(v.at) === d);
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

// ----------------------------------------------------------------------------
// LIVE SUPABASE ADAPTER (8-Table Relational Schema + 14 RPCs + RLS + Realtime)
// ----------------------------------------------------------------------------
const METHOD_TO_DB = {
  Tunai: "cash",
  QRIS: "qris",
  Transfer: "transfer",
  Debit: "debit",
  Voucher: "voucher",
};
const DB_TO_METHOD = {
  cash: "Tunai",
  qris: "QRIS",
  transfer: "Transfer",
  debit: "Debit",
  voucher: "Voucher",
};

function toShopSubscription(branch) {
  const status = branch.subscription_status || "suspended";
  const endsMs =
    status === "expired"
      ? 0
      : branch.subscription_ends_at
        ? Date.parse(branch.subscription_ends_at)
        : status === "active" || status === "trial"
          ? Date.now() + 365 * day
          : 0;
  const enabled = branch.is_active !== false && status !== "suspended";
  return {
    enabled,
    trial: status === "trial",
    until_ms: endsMs,
    subscription_ends_at: branch.subscription_ends_at || null,
    status: !enabled ? "suspended" : endsMs <= Date.now() ? "expired" : status,
  };
}

function isBranchLocked(branch) {
  const sub = toShopSubscription(branch);
  return (
    branch.is_active === false ||
    ["expired", "suspended"].includes(branch.subscription_status) ||
    (sub.until_ms > 0 && sub.until_ms <= Date.now())
  );
}

function hhmm(val, fallback) {
  if (!val) return fallback;
  return String(val).slice(0, 5);
}

function checkRpc(data, error, fallbackMsg = "Permintaan gagal diproses.") {
  if (error) throw Error(error.message || fallbackMsg);
  if (data && data.success === false) {
    if (data.error_code === "SUBSCRIPTION_LOCKED") return denied;
    throw Error(data.message || fallbackMsg);
  }
  return data;
}

async function remote() {
  const { createClient } = await import("@supabase/supabase-js");
  // Separate storage keys so Supabase Auth never wipes our PIN member session
  const authStorageKey = session + ":auth";
  const memberStorageKey = "pangkas:member_session:" + shop;
  const client = createClient(
    import.meta.env.VITE_SUPABASE_URL,
    import.meta.env.VITE_SUPABASE_ANON_KEY,
    { auth: { storageKey: authStorageKey } },
  );

  // Local state cache for resolving UI names <-> UUIDs cleanly during writes
  let cache = {
    branch: null,
    barbersByName: new Map(),
    barbersById: new Map(),
    servicesByName: new Map(),
    extrasByName: new Map(),
    membersByToken: new Map(),
    queueById: new Map(),
  };

  function getMemberSession() {
    try {
      return JSON.parse(localStorage.getItem(memberStorageKey) || "null");
    } catch {
      return null;
    }
  }

  function setMemberSession(obj) {
    if (obj) localStorage.setItem(memberStorageKey, JSON.stringify(obj));
    else localStorage.removeItem(memberStorageKey);
  }

  async function loadPublicBranch() {
    const { data, error } = await client.rpc("get_branch_public_by_slug", {
      p_slug: shop,
    });
    const res = checkRpc(data, error, "Cabang tidak ditemukan.");
    if (locked(res)) return denied;
    const b = res.branch;
    cache.branch = b;
    return {
      login: true,
      branch_id: b.id,
      name: b.name,
      branch_name: b.name,
      logo: b.logo_url || null,
      address: b.address || "",
      maps_url: b.maps_url || "",
      coords:
        b.latitude != null && b.longitude != null
          ? [Number(b.latitude), Number(b.longitude)]
          : null,
      ...toShopSubscription(b),
    };
  }

  async function loadMemberState() {
    const memSess = getMemberSession();
    if (!memSess?.phone) return loadPublicBranch();

    const { data, error } = await client.rpc("get_member_portal_state", {
      p_branch_slug: shop,
      p_phone_wa: memSess.phone,
      p_session_token: memSess.sessionToken || null,
    });
    if (error) throw Error(error.message);
    if (data?.error_code === "SUBSCRIPTION_LOCKED") return denied;
    if (
      ["MEMBER_NOT_FOUND", "SESSION_INVALID", "MEMBER_CARD_NOT_FOUND"].includes(
        data?.error_code,
      )
    ) {
      setMemberSession(null);
      return loadPublicBranch();
    }
    if (data?.success === false) {
      throw Error(data.message || "Gagal memuat data member.");
    }

    const b = data.branch;
    const m = data.member;
    cache.branch = b;
    cache.barbersByName = new Map(
      (data.barbers || []).map((x) => [x.full_name, x]),
    );
    cache.servicesByName = new Map(
      (data.services || []).map((x) => [x.name, x]),
    );

    const memberObj = {
      id: m.qr_code_token,
      profileId: m.id,
      cardId: m.card_id,
      name: m.full_name,
      wa: m.phone_wa,
      stamps: m.current_stamps || 0,
      voucher: Boolean(m.active_voucher_code),
      voucherCode: m.active_voucher_code || null,
      last: m.last_visit_at ? Date.parse(m.last_visit_at) : null,
      lastStamp: m.last_stamp_at ? Date.parse(m.last_stamp_at) : null,
    };
    cache.membersByToken = new Map([[memberObj.id, memberObj]]);

    const queue = (data.queue || []).map((q) => {
      const start = Date.parse(q.start_time);
      const blocked = Date.parse(q.blocked_until || q.end_time);
      const minutes = Math.max(1, Math.round((blocked - start) / 60000));
      if (q.is_mine) {
        return {
          id: q.id,
          member: memberObj.id,
          name: memberObj.name,
          barber: q.barber_name,
          service: q.service_name || "Layanan",
          kind: q.booking_type === "walk_in" ? "Walk-in" : "Booking",
          start,
          minutes,
          here: q.status === "in_progress",
        };
      }
      return {
        barber: q.barber_name,
        start,
        minutes,
        here: q.status === "in_progress",
      };
    });

    const visits = (data.visits || []).map((v) => ({
      id: v.id,
      member: memberObj.id,
      at: Date.parse(v.completed_at),
      barber: v.barber_name,
      service: v.service_name,
      note: v.haircut_notes || "",
      stamp: Boolean(v.stamp_earned),
      free: Boolean(v.voucher_used),
      method: v.payment_method
        ? DB_TO_METHOD[v.payment_method] || v.payment_method
        : undefined,
      total: v.total_amount != null ? Number(v.total_amount) : undefined,
      items: Array.isArray(v.items) ? v.items : [],
    }));

    return {
      branch_id: b.id,
      name: b.name,
      branch_name: b.name,
      logo: b.logo_url || null,
      address: b.address || "",
      maps_url: b.maps_url || "",
      coords:
        b.latitude != null && b.longitude != null
          ? [Number(b.latitude), Number(b.longitude)]
          : null,
      opens: hhmm(b.open_time, "09:00"),
      closes: hhmm(b.close_time, "21:00"),
      minutes: b.slot_interval_minutes || 30,
      buffer_minutes: b.buffer_minutes ?? 15,
      tolerance: b.buffer_minutes ?? 15,
      points: b.stamps_for_free_cut || 10,
      cooldown: b.stamp_cooldown_days ?? 7,
      retention: b.retention_days ?? 25,
      is_pos_enabled: Boolean(b.is_pos_enabled),
      staff: (data.barbers || []).map((x) => x.full_name),
      services: Object.fromEntries(
        (data.services || []).map((s) => [s.name, Number(s.price)]),
      ),
      durations: {
        services: Object.fromEntries(
          (data.services || []).map((s) => [
            s.name,
            Number(s.duration_minutes),
          ]),
        ),
      },
      members: [memberObj],
      queue,
      visits,
      ...toShopSubscription(b),
    };
  }

  async function loadAdminState() {
    const {
      data: { session: authSess },
    } = await client.auth.getSession();
    if (!authSess) return { login: true };

    const { data: myProfile, error: profErr } = await client
      .from("profiles")
      .select("id, role")
      .eq("auth_user_id", authSess.user.id)
      .eq("is_active", true)
      .maybeSingle();

    if (profErr || !myProfile || myProfile.role !== "super_admin") {
      throw Error("Akun ini bukan Super Admin.");
    }

    const { data: branches, error } = await client
      .from("branches")
      .select("*")
      .order("created_at", { ascending: true });
    if (error) throw Error(error.message);

    cache.branchesBySlug = new Map((branches || []).map((b) => [b.slug, b]));

    return {
      shops: (branches || []).map((b) => ({
        id: b.id,
        slug: b.slug || b.id,
        name: b.name,
        ...toShopSubscription(b),
      })),
    };
  }

  async function loadStaffState() {
    const {
      data: { session: authSess },
    } = await client.auth.getSession();
    if (!authSess) return loadPublicBranch();

    const { data: myProfile, error: profErr } = await client
      .from("profiles")
      .select("id, role, branch_id, full_name")
      .eq("auth_user_id", authSess.user.id)
      .eq("is_active", true)
      .maybeSingle();

    if (profErr || !myProfile) {
      throw Error("Profil staf tidak ditemukan atau tidak aktif.");
    }

    const uiRole =
      myProfile.role === "owner"
        ? "owner"
        : myProfile.role === "cashier"
          ? "kasir"
          : myProfile.role === "barber"
            ? "barber"
            : null;

    if (!uiRole) {
      throw Error(
        myProfile.role === "super_admin"
          ? "Akun ini adalah Super Admin. Gunakan halaman /sys-admin."
          : "Akun ini tidak memiliki akses dashboard staf.",
      );
    }

    if (uiRole !== role) {
      return { staffRole: uiRole };
    }

    const { data: branch, error: bErr } = await client
      .from("branches")
      .select("*")
      .eq("id", myProfile.branch_id)
      .single();
    if (bErr || !branch) throw Error("Cabang tidak ditemukan.");
    const requestedShop = new URLSearchParams(location.search).get("shop");
    if (requestedShop && branch.slug && branch.slug !== requestedShop) {
      throw Error("Akun staf Anda tidak terdaftar pada cabang ini.");
    }
    if (isBranchLocked(branch)) return denied;

    cache.branch = branch;

    const [
      profilesRes,
      catalogRes,
      cardsRes,
      activeBookingsRes,
      completedBookingsRes,
      vouchersRes,
    ] = await Promise.all([
      client
        .from("profiles")
        .select("*")
        .eq("branch_id", branch.id)
        .order("full_name"),
      client
        .from("catalog_items")
        .select("*")
        .eq("branch_id", branch.id)
        .order("name"),
      client.from("member_cards").select("*").eq("branch_id", branch.id),
      client
        .from("bookings")
        .select("*")
        .eq("branch_id", branch.id)
        .in("status", ["pending", "confirmed", "checked_in", "in_progress"])
        .order("start_time"),
      (() => {
            const today = dateKey(Date.now());
            const dayStart = new Date(today + "T00:00:00+07:00").toISOString();
            const dayEnd = new Date(
              today + "T23:59:59.999+07:00",
            ).toISOString();
            return client
              .from("bookings")
              .select("*")
              .eq("branch_id", branch.id)
              .eq("status", "completed")
              .gte("completed_at", dayStart)
              .lte("completed_at", dayEnd)
              .order("completed_at", { ascending: false });
          })(),
      client
        .from("stamp_logs")
        .select(
          "member_card_id, voucher_code, booking_id, log_type, voucher_used_at, voucher_used_booking_id",
        )
        .eq("branch_id", branch.id),
    ]);

    if (profilesRes.error) throw Error(profilesRes.error.message);
    if (catalogRes.error) throw Error(catalogRes.error.message);
    if (cardsRes.error) throw Error(cardsRes.error.message);
    if (activeBookingsRes.error) throw Error(activeBookingsRes.error.message);
    if (completedBookingsRes.error) throw Error(completedBookingsRes.error.message);

    const profiles = profilesRes.data || [];
    const catalog = catalogRes.data || [];
    const cards = cardsRes.data || [];
    const stampLogs = vouchersRes.data || [];

    const profileById = new Map(profiles.map((p) => [p.id, p]));
    const catalogById = new Map(catalog.map((c) => [c.id, c]));
    const cardByCustomerId = new Map(cards.map((c) => [c.customer_id, c]));

    const activeVoucherByCardId = new Map();
    const earnedBookingIds = new Set();
    const voucherBookingIds = new Set();
    for (const sl of stampLogs) {
      if (sl.log_type === "redeem" && !sl.voucher_used_at && sl.voucher_code) {
        activeVoucherByCardId.set(sl.member_card_id, sl.voucher_code);
      }
      if (sl.log_type === "earn" && sl.booking_id) {
        earnedBookingIds.add(sl.booking_id);
      }
      if (sl.voucher_used_booking_id) {
        voucherBookingIds.add(sl.voucher_used_booking_id);
      }
    }

    const barbers = profiles.filter((p) => p.role === "barber");
    const barberNamesSet = new Set(barbers.map((b) => b.full_name));
    const activeCashiers = profiles.filter(
      (p) => p.role === "cashier" && p.is_active && p.email,
    );
    const shownCashierAccounts = activeCashiers
      .filter((c) => barberNamesSet.has(c.full_name))
      .map((c) => ({ name: c.full_name, email: c.email }));
    cache.managedCashierEmails = shownCashierAccounts.map((c) =>
      c.email.toLowerCase(),
    );
    const visibleBarbers =
      uiRole === "owner" ? barbers : barbers.filter((b) => b.is_active);
    const servicesList = catalog.filter((c) => c.item_type === "service");
    const productsList = catalog.filter((c) => c.item_type === "product");
    const visibleServices =
      uiRole === "owner"
        ? servicesList
        : servicesList.filter((s) => s.is_active);
    const visibleProducts =
      uiRole === "owner"
        ? productsList
        : productsList.filter((p) => p.is_active);

    cache.barbersByName = new Map(barbers.map((b) => [b.full_name, b]));
    cache.barbersById = new Map(barbers.map((b) => [b.id, b]));
    cache.servicesByName = new Map(servicesList.map((s) => [s.name, s]));
    cache.extrasByName = new Map(productsList.map((p) => [p.name, p]));

    const customers = profiles.filter(
      (p) => p.role === "customer" && p.is_active,
    );
    const members = customers
      .map((c) => {
        const card = cardByCustomerId.get(c.id);
        if (!card) return null;
        const voucherCode = activeVoucherByCardId.get(card.id) || null;
        return {
          id: card.qr_code_token,
          profileId: c.id,
          cardId: card.id,
          name: c.full_name,
          wa: c.phone_wa || "",
          stamps: card.current_stamps || 0,
          voucher: Boolean(voucherCode),
          voucherCode,
          last: card.last_visit_at ? Date.parse(card.last_visit_at) : null,
          lastStamp: card.last_stamp_at ? Date.parse(card.last_stamp_at) : null,
          noShowCount: card.no_show_count || 0,
        };
      })
      .filter(Boolean);

    cache.membersByToken = new Map(members.map((m) => [m.id, m]));

    const queue = (activeBookingsRes.data || []).map((bk) => {
      const barber = profileById.get(bk.barber_id);
      const svc = bk.service_id ? catalogById.get(bk.service_id) : null;
      const card = bk.customer_id ? cardByCustomerId.get(bk.customer_id) : null;
      const cust = bk.customer_id ? profileById.get(bk.customer_id) : null;
      const start = Date.parse(bk.start_time);
      const blocked = Date.parse(bk.blocked_until || bk.end_time);
      const item = {
        id: bk.id,
        member: card?.qr_code_token || null,
        customerId: bk.customer_id || null,
        name: cust?.full_name || bk.customer_name_snapshot || "Tamu",
        barber: barber?.full_name || "Kapster",
        barberId: bk.barber_id,
        service:
          svc?.name || Array.from(cache.servicesByName.keys())[0] || "Layanan",
        serviceId: bk.service_id || null,
        price: svc ? Number(svc.price) : 0,
        kind: bk.booking_type === "walk_in" ? "Walk-in" : "Booking",
        start,
        minutes: Math.max(1, Math.round((blocked - start) / 60000)),
        status: bk.status,
        here: ["checked_in", "in_progress"].includes(bk.status),
        started: bk.status === "in_progress",
      };
      return item;
    });
    cache.queueById = new Map(queue.map((q) => [q.id, q]));

    // Today's completed visits power owner audit and cashier daily summary.
    let visits = [];
    {
      const completed = completedBookingsRes.data || [];
      const today = dateKey(Date.now());
      const dayStart = new Date(today + "T00:00:00+07:00").toISOString();
      const dayEnd = new Date(today + "T23:59:59.999+07:00").toISOString();
      const txRes = await client
        .from("transactions")
        .select("*")
        .eq("branch_id", branch.id)
        .eq("payment_status", "paid")
        .gte("paid_at", dayStart)
        .lte("paid_at", dayEnd)
        .order("paid_at", { ascending: false });
      const txIds = (txRes.data || []).map((t) => t.id);
      const txItemsRes = uiRole === "owner" && txIds.length
        ? await client
            .from("transaction_items")
            .select("*")
            .eq("branch_id", branch.id)
            .in("transaction_id", txIds)
        : { data: [] };
      const txByBookingId = new Map(
        (txRes.data || [])
          .filter((t) => t.booking_id)
          .map((t) => [t.booking_id, t]),
      );
      const itemsByTxId = new Map();
      for (const ti of txItemsRes.data || []) {
        if (!itemsByTxId.has(ti.transaction_id)) {
          itemsByTxId.set(ti.transaction_id, []);
        }
        itemsByTxId.get(ti.transaction_id).push(ti.item_name);
      }

      visits = completed.map((bk) => {
        const barber = profileById.get(bk.barber_id);
        const svc = bk.service_id ? catalogById.get(bk.service_id) : null;
        const cust = bk.customer_id ? profileById.get(bk.customer_id) : null;
        const card = bk.customer_id
          ? cardByCustomerId.get(bk.customer_id)
          : null;
        const tx = txByBookingId.get(bk.id);
        return {
          id: bk.id,
          member: card?.qr_code_token || null,
          name: cust?.full_name || bk.customer_name_snapshot || "Tamu",
          barber: barber?.full_name || "Kapster",
          service: svc?.name || "Layanan",
          at: Date.parse(bk.completed_at || bk.updated_at),
          note: bk.haircut_notes || "",
          stamp: earnedBookingIds.has(bk.id),
          free: voucherBookingIds.has(bk.id),
          ...(tx
            ? {
                method: DB_TO_METHOD[tx.payment_method] || tx.payment_method,
                total: Number(tx.total_amount),
                commission: Number(tx.barber_commission),
                items: itemsByTxId.get(tx.id) || [],
              }
            : {}),
        };
      });
    }

    return {
      branch_id: branch.id,
      name: branch.name,
      branch_name: branch.name,
      logo: branch.logo_url || null,
      address: branch.address || "Alamat belum diatur",
      maps_url: branch.maps_url || "",
      coords:
        branch.latitude != null && branch.longitude != null
          ? [Number(branch.latitude), Number(branch.longitude)]
          : null,
      opens: hhmm(branch.open_time, "09:00"),
      closes: hhmm(branch.close_time, "21:00"),
      minutes: branch.slot_interval_minutes || 30,
      buffer_minutes: branch.buffer_minutes ?? 15,
      tolerance: branch.buffer_minutes ?? 15,
      points: branch.stamps_for_free_cut || 10,
      cooldown: branch.stamp_cooldown_days ?? 7,
      retention: branch.retention_days ?? 25,
      commission: Number(branch.default_commission_rate ?? 30),
      is_pos_enabled: Boolean(branch.is_pos_enabled),
      staff: visibleBarbers.map((b) => b.full_name),
      accounts: shownCashierAccounts,
      rates: Object.fromEntries(
        barbers.map((b) => [b.full_name, Number(b.commission_rate || 0)]),
      ),
      services: Object.fromEntries(
        visibleServices.map((s) => [s.name, Number(s.price)]),
      ),
      extras: Object.fromEntries(
        visibleProducts.map((p) => [p.name, Number(p.price)]),
      ),
      durations: {
        services: Object.fromEntries(
          servicesList.map((s) => [s.name, Number(s.duration_minutes)]),
        ),
        extras: Object.fromEntries(
          productsList.map((p) => [p.name, Number(p.duration_minutes || 0)]),
        ),
      },
      inactive: {
        staff: barbers.filter((b) => !b.is_active).map((b) => b.full_name),
        services: servicesList.filter((s) => !s.is_active).map((s) => s.name),
        extras: productsList.filter((p) => !p.is_active).map((p) => p.name),
      },
      members,
      queue,
      visits,
      ...toShopSubscription(branch),
    };
  }

  async function writeAction(a) {
    // 1. SUPER ADMIN WRITES
    if (admin) {
      if (a.type === "create") {
        const { error } = await client.from("branches").insert({
          name: a.name.trim(),
          slug: a.slug.trim().toLowerCase(),
          subscription_status: "suspended",
          is_pos_enabled: false,
        });
        if (error) throw Error("Gagal membuat cabang. Periksa kode toko.");
        return { message: "Cabang baru dibuat (status suspended)." };
      }
      if (a.type === "subscription") {
        const target = cache.branchesBySlug?.get(a.slug);
        if (!target) throw Error("Cabang tidak ditemukan.");
        const nextStatus = !a.enabled
          ? "suspended"
          : a.trial
            ? "trial"
            : "active";
        const endsAt = a.until_ms ? new Date(a.until_ms).toISOString() : null;
        const { data, error } = await client.rpc("admin_set_subscription", {
          p_branch_id: target.id,
          p_status: nextStatus,
          p_ends_at: endsAt,
        });
        checkRpc(data, error, "Gagal mengubah langganan.");
        return { message: "Status langganan diperbarui." };
      }
      throw Error("Aksi admin tidak dikenal.");
    }

    const branchId = cache.branch?.id;
    if (!branchId) throw Error("Data cabang belum dimuat.");

    // 2. MEMBER WRITES
    if (role === "member") {
      const memSess = getMemberSession();
      if (!memSess?.phone) throw Error("Silakan masuk sebagai member.");

      if (a.type === "add") {
        const barber = cache.barbersByName.get(a.barber);
        const service = cache.servicesByName.get(a.service);
        if (!barber || !service) {
          throw Error("Kapster atau layanan tidak ditemukan.");
        }
        const { data, error } = await client.rpc("member_create_booking", {
          p_branch_slug: shop,
          p_phone_wa: memSess.phone,
          p_session_token: memSess.sessionToken || null,
          p_barber_id: barber.id,
          p_service_id: service.id,
          p_start_time: new Date(a.start).toISOString(),
        });
        const res = checkRpc(data, error, "Gagal membuat booking.");
        if (locked(res)) return denied;
        return { message: "Booking berhasil disimpan." };
      }

      if (a.type === "reschedule") {
        const barber = cache.barbersByName.get(a.barber);
        const service = cache.servicesByName.get(a.service);
        if (!barber || !service) {
          throw Error("Kapster atau layanan tidak ditemukan.");
        }
        const { data, error } = await client.rpc("member_reschedule_booking", {
          p_branch_slug: shop,
          p_phone_wa: memSess.phone,
          p_session_token: memSess.sessionToken || null,
          p_booking_id: a.id,
          p_barber_id: barber.id,
          p_service_id: service.id,
          p_new_start_time: new Date(a.start).toISOString(),
        });
        const res = checkRpc(data, error, "Gagal menjadwalkan ulang.");
        if (locked(res)) return denied;
        return { message: res.message || "Jadwal booking berhasil diubah." };
      }

      if (a.type === "cancel") {
        const { data, error } = await client.rpc("member_cancel_booking", {
          p_branch_slug: shop,
          p_phone_wa: memSess.phone,
          p_booking_id: a.id,
          p_session_token: memSess.sessionToken || null,
        });
        const res = checkRpc(data, error, "Gagal membatalkan booking.");
        if (locked(res)) return denied;
        return { message: res.message || "Booking dibatalkan." };
      }

      if (a.type === "claim") {
        const { data, error } = await client.rpc("member_claim_voucher", {
          p_branch_slug: shop,
          p_phone_wa: memSess.phone,
          p_session_token: memSess.sessionToken || null,
        });
        const res = checkRpc(data, error, "Gagal klaim voucher.");
        if (locked(res)) return denied;
        return {
          message:
            (res.message || "Voucher aktif!") +
            (res.voucher_code ? ` (${res.voucher_code})` : ""),
        };
      }

      throw Error("Aksi member tidak dikenal.");
    }

    // 3. OWNER WRITES
    if (role === "owner") {
      if (a.type === "pos") {
        const { error } = await client
          .from("branches")
          .update({ is_pos_enabled: Boolean(a.on) })
          .eq("id", branchId);
        if (error) throw Error(error.message);
        return {
          message: a.on ? "Mode POS diaktifkan." : "Mode POS dinonaktifkan.",
        };
      }

      if (a.type === "brand") {
        const { error } = await client
          .from("branches")
          .update({
            name: a.name.trim(),
            logo_url: a.logo || null,
          })
          .eq("id", branchId);
        if (error) throw Error(error.message);
        return { message: "Identitas cabang diperbarui." };
      }

      if (a.type === "settings") {
        const s = a.settings;
        validateSettings(
          {
            queue: Array.from(cache.queueById.values()),
            members: Array.from(cache.membersByToken.values()),
          },
          s,
        );
        const { error: brErr } = await client
          .from("branches")
          .update({
            name: (s.branch_name || cache.branch.name).trim(),
            address: s.address?.trim() || "Alamat belum diatur",
            maps_url: s.maps_url?.trim() || null,
            latitude: s.coords ? Number(s.coords[0]) : null,
            longitude: s.coords ? Number(s.coords[1]) : null,
            open_time: s.opens,
            close_time: s.closes,
            slot_interval_minutes: Number(s.minutes),
            buffer_minutes: Number(s.tolerance),
            stamps_for_free_cut: Number(s.points),
            stamp_cooldown_days: Number(s.cooldown),
            retention_days: Number(s.retention),
            default_commission_rate: Number(s.commission),
          })
          .eq("id", branchId);
        if (brErr) throw Error(brErr.message);

        // Sync Barbers (profiles with role='barber', auth_user_id nullable)
        const nextStaffSet = new Set(s.staff || []);
        for (const name of s.staff || []) {
          const existing = cache.barbersByName.get(name);
          const isActive = !(s.inactive?.staff || []).includes(name);
          const commRate = Number(s.rates?.[name] ?? s.commission ?? 0);
          if (existing) {
            const { error } = await client
              .from("profiles")
              .update({ commission_rate: commRate, is_active: isActive })
              .eq("id", existing.id);
            if (error) throw Error(error.message);
          } else {
            const { error } = await client.from("profiles").insert({
              auth_user_id: null,
              branch_id: branchId,
              role: "barber",
              full_name: name,
              commission_rate: commRate,
              is_active: isActive,
            });
            if (error) throw Error(error.message);
          }
        }
        for (const [oldName, oldBarber] of cache.barbersByName.entries()) {
          if (!nextStaffSet.has(oldName)) {
            const { error: delErr } = await client
              .from("profiles")
              .delete()
              .eq("id", oldBarber.id);
            if (delErr) {
              // Fallback to soft deactivate if barber has historical bookings
              await client
                .from("profiles")
                .update({ is_active: false })
                .eq("id", oldBarber.id);
            }
          }
        }

        // Sync Services & Products (catalog_items)
        async function syncCatalogGroup(groupKey, itemType, existingMap) {
          const entries = Object.entries(s[groupKey] || {});
          const nextNames = new Set(entries.map(([n]) => n));
          for (const [name, price] of entries) {
            const existing = existingMap.get(name);
            const isActive = !(s.inactive?.[groupKey] || []).includes(name);
            const duration =
              itemType === "service"
                ? Math.max(
                    1,
                    Number(s.durations?.[groupKey]?.[name] ?? s.minutes ?? 30),
                  )
                : 0;
            if (existing) {
              const { error } = await client
                .from("catalog_items")
                .update({
                  price: Number(price),
                  duration_minutes: duration,
                  is_active: isActive,
                })
                .eq("id", existing.id);
              if (error) throw Error(error.message);
            } else {
              const { error } = await client.from("catalog_items").insert({
                branch_id: branchId,
                name,
                item_type: itemType,
                price: Number(price),
                duration_minutes: duration,
                commission_eligible: itemType === "service",
                is_active: isActive,
              });
              if (error) throw Error(error.message);
            }
          }
          for (const [oldName, oldItem] of existingMap.entries()) {
            if (!nextNames.has(oldName)) {
              await client
                .from("catalog_items")
                .update({ is_active: false })
                .eq("id", oldItem.id);
            }
          }
        }

        await syncCatalogGroup("services", "service", cache.servicesByName);
        await syncCatalogGroup("extras", "product", cache.extrasByName);

        // Sync cashier login accounts via Edge Function (only when accounts added/changed)
        let extraMsg = "";
        if (
          Array.isArray(s.accounts) &&
          (s.accounts.length > 0 ||
            (cache.managedCashierEmails || []).length > 0)
        ) {
          const { data: fnData, error: fnErr } = await client.functions.invoke(
            "manage-cashier",
            {
              body: {
                branch_id: branchId,
                accounts: s.accounts,
                managed_emails: cache.managedCashierEmails || [],
              },
            },
          );
          if (fnErr) {
            const errBody = await fnErr.context?.json?.().catch(() => null);
            if (errBody?.error_code === "SUBSCRIPTION_LOCKED") return denied;
            throw Error(errBody?.message || "Gagal menyinkronkan akun kasir.");
          }
          if (fnData?.success === false) {
            if (fnData.error_code === "SUBSCRIPTION_LOCKED") return denied;
            throw Error(fnData.message || "Gagal menyinkronkan akun kasir.");
          }
          if (fnData?.created_accounts?.length) {
            extraMsg = " " + fnData.message;
          }
        }

        return { message: "Pengaturan cabang berhasil disimpan." + extraMsg };
      }

      throw Error("Aksi owner tidak dikenal.");
    }

    // 4. CASHIER WRITES
    if (role === "kasir") {
      if (a.type === "add") {
        const barber = cache.barbersByName.get(a.barber);
        const service = cache.servicesByName.get(a.service);
        const member = a.member ? cache.membersByToken.get(a.member) : null;
        if (!barber) throw Error("Kapster tidak ditemukan.");

        const { data, error } = await client.rpc("lock_walk_in", {
          p_branch_id: branchId,
          p_barber_id: barber.id,
          p_service_id: service?.id || null,
          p_customer_id: member?.profileId || null,
          p_customer_name: member?.name || a.name?.trim() || "Walk-in Guest",
          p_customer_phone: member?.wa || null,
          p_start_time: a.start ? new Date(a.start).toISOString() : null,
        });
        const res = checkRpc(data, error, "Gagal mengunci kursi walk-in.");
        if (locked(res)) return denied;
        return { message: "Kursi walk-in berhasil dikunci." };
      }

      if (a.type === "present") {
        const { data, error } = await client.rpc("staff_checkin_booking", {
          p_booking_id: a.id,
          p_next_status: a.stage === "checked_in" ? "checked_in" : "in_progress",
        });
        const res = checkRpc(data, error, "Gagal memperbarui status kehadiran.");
        if (locked(res)) return denied;
        return { message: res.message || "Pelanggan ditandai hadir." };
      }

      if (a.type === "link") {
        const member = cache.membersByToken.get(a.member);
        if (!member) throw Error("Member tidak ditemukan.");
        const { error } = await client
          .from("bookings")
          .update({
            customer_id: member.profileId,
            customer_name_snapshot: member.name,
            customer_phone_snapshot: member.wa,
          })
          .eq("id", a.id);
        if (error) throw Error(error.message);
        return { message: `Tautan member ${member.name} berhasil.` };
      }

      if (a.type === "no_show") {
        const { data, error } = await client.rpc("mark_booking_no_show", {
          p_booking_id: a.id,
        });
        const res = checkRpc(data, error, "Gagal menandai no-show.");
        if (locked(res)) return denied;
        return { message: "Booking ditandai No-Show." };
      }

      if (a.type === "reset_pin") {
        const member = cache.membersByToken.get(a.member);
        if (!member) throw Error("Member tidak ditemukan.");
        const { data, error } = await client.rpc("staff_reset_member_pin", {
          p_member_card_id: member.cardId,
          p_new_pin: a.pin,
        });
        const res = checkRpc(data, error, "Gagal mereset PIN member.");
        if (locked(res)) return denied;
        return { message: res.message || "PIN member berhasil direset." };
      }

      if (a.type === "finish") {
        const q = cache.queueById.get(a.id);
        const member = a.member ? cache.membersByToken.get(a.member) : null;
        const posEnabled = Boolean(cache.branch?.is_pos_enabled);

        const posItems = [];
        let discountAmount = 0;

        if (posEnabled) {
          const svc =
            (q?.service && cache.servicesByName.get(q.service)) ||
            Array.from(cache.servicesByName.values())[0];
          if (svc) {
            posItems.push({ catalog_item_id: svc.id, quantity: 1 });
            if (a.free) discountAmount = Number(svc.price);
          }
          for (const extraName of a.items || []) {
            const prod = cache.extrasByName.get(extraName);
            if (prod) posItems.push({ catalog_item_id: prod.id, quantity: 1 });
          }
        }

        const dbMethod = posEnabled
          ? a.free && (a.items || []).length === 0
            ? "voucher"
            : METHOD_TO_DB[a.method] || "cash"
          : null;

        const { data, error } = await client.rpc("complete_visit", {
          p_booking_id: a.id,
          p_haircut_notes: a.note || null,
          p_payment_method: dbMethod,
          p_items: posItems,
          p_discount_amount: discountAmount,
          p_voucher_code: a.free ? member?.voucherCode || null : null,
          p_award_stamp: Boolean(member && !a.free),
        });
        const res = checkRpc(data, error, "Gagal menyelesaikan kunjungan.");
        if (locked(res)) return denied;

        let receipt = null;
        if (posEnabled) {
          const { data: transaction, error: transactionError } = await client
            .from("transactions")
            .select("id,total_amount,payment_method,paid_at")
            .eq("booking_id", a.id)
            .eq("payment_status", "paid")
            .order("paid_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          if (!transactionError && transaction) {
            receipt = {
              id: transaction.id,
              total: Number(transaction.total_amount),
              method:
                DB_TO_METHOD[transaction.payment_method] ||
                transaction.payment_method,
              paidAt: transaction.paid_at,
            };
          }
        }

        const st = res.stamp_result;
        if (st && st.success === false) {
          return {
            message: "Kunjungan tersimpan. " + (st.message || "Stamp ditunda."),
            receipt,
          };
        }
        if (st?.success) {
          return {
            message: `Kunjungan selesai. +1 stamp berhasil! (${st.current_stamps}/${st.stamps_for_free_cut})`,
            receipt,
          };
        }
        return {
          message: a.free
            ? "Voucher digunakan. Kunjungan selesai."
            : "Kunjungan selesai.",
          receipt,
        };
      }

      throw Error("Aksi kasir tidak dikenal.");
    }

    // 5. BARBER WRITES (Own schedule check-in / start service)
    if (role === "barber") {
      if (a.type === "present") {
        const { data, error } = await client.rpc("staff_checkin_booking", {
          p_booking_id: a.id,
          p_next_status: a.stage === "checked_in" ? "checked_in" : "in_progress",
        });
        const res = checkRpc(data, error, "Gagal memperbarui status jadwal.");
        if (locked(res)) return denied;
        return { message: res.message || "Status layanan diperbarui." };
      }
      throw Error("Aksi kapster tidak dikenal.");
    }

    throw Error("Akses tidak diizinkan.");
  }

  return {
    read: () => {
      if (admin) return loadAdminState();
      if (role === "member") return loadMemberState();
      return loadStaffState();
    },
    async listBranches() {
      const { data, error } = await client
        .from("branches")
        .select("slug,name")
        .limit(30);
      if (error) throw Error("Daftar cabang belum tersedia.");
      return (data || []).filter((item) => item.slug);
    },
    write: (a) => writeAction(a),

    // Member Auth via WA + PIN 4–6 digit (bcrypt hash + server session_token)
    async memberAuth({ phone, name, pin, signup }) {
      const normalized = normalize(phone);
      if (signup) {
        if (!cache.branch?.id) {
          const pub = await loadPublicBranch();
          if (locked(pub)) return denied;
        }
        const { data, error } = await client.rpc("register_or_get_member", {
          p_branch_id: cache.branch.id,
          p_full_name: name.trim(),
          p_phone_wa: normalized,
          p_pin: pin,
        });
        const res = checkRpc(data, error, "Gagal mendaftarkan member.");
        if (locked(res)) return denied;
        setMemberSession({
          phone: res.profile.phone_wa,
          name: res.profile.full_name,
          sessionToken: res.session_token,
        });
        return res;
      } else {
        const { data, error } = await client.rpc("member_login_with_pin", {
          p_branch_slug: shop,
          p_phone_wa: normalized,
          p_pin: pin,
        });
        const res = checkRpc(data, error, "Gagal masuk member.");
        if (locked(res)) return denied;
        setMemberSession({
          phone: res.profile.phone_wa,
          name: res.profile.full_name,
          sessionToken: res.session_token,
        });
        return res;
      }
    },

    // Email + Password Staff / Super Admin Auth via Supabase Auth
    async staffSignIn(email, password) {
      const { error } = await client.auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password,
      });
      if (error) throw Error("Email atau password salah.");
    },

    async requestPasswordReset(email) {
      const { error } = await client.auth.resetPasswordForEmail(
        email.trim().toLowerCase(),
        { redirectTo: location.origin + "/login" + location.search },
      );
      if (error) throw Error(error.message);
    },

    isRecoveryUrl() {
      return /(?:^|[#&])type=recovery(?:&|$)/.test(location.hash);
    },

    onPasswordRecovery(cb) {
      const { data } = client.auth.onAuthStateChange((event) => {
        if (event === "PASSWORD_RECOVERY") cb();
      });
      return () => data.subscription.unsubscribe();
    },

    async updatePassword(newPassword) {
      if (!newPassword || newPassword.length < 6) {
        throw Error("Password baru minimal 6 karakter.");
      }
      const { error } = await client.auth.updateUser({ password: newPassword });
      if (error) throw Error(error.message);
      if (location.hash.includes("type=recovery")) {
        history.replaceState(null, "", location.pathname + location.search);
      }
    },

    async loadVisitsByDate(d) {
      const branchId = cache.branch?.id;
      if (!branchId) return [];
      const dayStart = new Date(d + "T00:00:00+07:00").toISOString();
      const dayEnd = new Date(d + "T23:59:59.999+07:00").toISOString();
      const [bkRes, txRes, profilesRes, catalogRes, cardsRes, slRes] =
        await Promise.all([
          client
            .from("bookings")
            .select("*")
            .eq("branch_id", branchId)
            .eq("status", "completed")
            .gte("completed_at", dayStart)
            .lte("completed_at", dayEnd)
            .order("completed_at", { ascending: false }),
          client
            .from("transactions")
            .select("*")
            .eq("branch_id", branchId)
            .eq("payment_status", "paid")
            .gte("paid_at", dayStart)
            .lte("paid_at", dayEnd)
            .order("paid_at", { ascending: false }),
          client
            .from("profiles")
            .select("id, full_name")
            .eq("branch_id", branchId),
          client
            .from("catalog_items")
            .select("id, name")
            .eq("branch_id", branchId),
          client
            .from("member_cards")
            .select("customer_id, qr_code_token")
            .eq("branch_id", branchId),
          client
            .from("stamp_logs")
            .select("booking_id, log_type, voucher_used_booking_id")
            .eq("branch_id", branchId),
        ]);
      if (bkRes.error) throw Error(bkRes.error.message);
      const profileById = new Map(
        (profilesRes.data || []).map((p) => [p.id, p]),
      );
      const catalogById = new Map(
        (catalogRes.data || []).map((c) => [c.id, c]),
      );
      const cardByCustomerId = new Map(
        (cardsRes.data || []).map((c) => [c.customer_id, c]),
      );
      const earnedIds = new Set();
      const voucherIds = new Set();
      for (const sl of slRes.data || []) {
        if (sl.log_type === "earn" && sl.booking_id)
          earnedIds.add(sl.booking_id);
        if (sl.voucher_used_booking_id)
          voucherIds.add(sl.voucher_used_booking_id);
      }
      const txByBookingId = new Map(
        (txRes.data || [])
          .filter((t) => t.booking_id)
          .map((t) => [t.booking_id, t]),
      );
      return (bkRes.data || []).map((bk) => {
        const barber = profileById.get(bk.barber_id);
        const svc = bk.service_id ? catalogById.get(bk.service_id) : null;
        const cust = bk.customer_id ? profileById.get(bk.customer_id) : null;
        const card = bk.customer_id
          ? cardByCustomerId.get(bk.customer_id)
          : null;
        const tx = txByBookingId.get(bk.id);
        return {
          id: bk.id,
          member: card?.qr_code_token || null,
          name: cust?.full_name || bk.customer_name_snapshot || "Tamu",
          barber: barber?.full_name || "Kapster",
          service: svc?.name || "Layanan",
          at: Date.parse(bk.completed_at || bk.updated_at),
          note: bk.haircut_notes || "",
          stamp: earnedIds.has(bk.id),
          free: voucherIds.has(bk.id),
          ...(tx
            ? {
                method: DB_TO_METHOD[tx.payment_method] || tx.payment_method,
                total: Number(tx.total_amount),
                commission: Number(tx.barber_commission),
              }
            : {}),
        };
      });
    },

    // Compatibility stubs for mock-only OTP flow
    async send() {},
    async verify() {},

    async logout() {
      setMemberSession(null);
      await client.auth.signOut({ scope: "local" });
    },

    subscribe(fn) {
      const ch = client
        .channel("pangkas-live:" + shop + ":" + role)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "bookings" },
          fn,
        )
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "branches" },
          fn,
        )
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "member_cards" },
          fn,
        )
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "transactions" },
          fn,
        )
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "catalog_items" },
          fn,
        )
        .subscribe();

      const timer = setInterval(fn, 30000);
      return () => {
        clearInterval(timer);
        client.removeChannel(ch);
      };
    },
  };
}

export const api = demo ? mock() : await remote();
