import { subscription, denied, staffRole } from "../_shared/shop.js";
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  active,
  access,
  perform,
  snapshot,
  validSlug,
  empty,
  ensure,
} from "../_shared/access.js";
const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, apikey, content-type, x-client-info",
  "Cache-Control": "no-store",
};
const reply = (body: unknown) => Response.json(body, { headers });
const service = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  try {
    const token = req.headers
      .get("Authorization")
      ?.match(/^Bearer (.+)$/i)?.[1];
    if (!token) return reply({ login: true });
    const {
      data: { user },
      error,
    } = await service.auth.getUser(token);
    if (error || !user) return reply({ login: true });
    const { role, shop, action: a } = await req.json();
    const shops = () => service.from("barber_shops");
    if (role === "super_admin") {
      const { data } = await service
        .from("barber_admins")
        .select("user_id")
        .eq("user_id", user.id)
        .maybeSingle();
      ensure(data);
      if (a) {
        ensure(validSlug(a.slug));
        if (a.type === "create") {
          ensure(
            typeof a.name === "string" && a.name.trim() && a.name.length <= 40,
          );
          const result = await shops().insert({
            slug: a.slug,
            state: empty(a.name.trim()),
            changed_by: user.id,
          });
          ensure(!result.error, "Gagal membuat cabang. Periksa kode toko.");
        } else {
          ensure(
            a.type === "subscription" &&
              typeof a.enabled === "boolean" &&
              Number.isSafeInteger(a.until_ms) &&
              (!a.enabled || a.until_ms > Date.now()),
          );
          const result = await shops()
            .update({
              enabled: a.enabled,
              trial: a.trial === true,
              until_ms: a.until_ms,
              changed_by: user.id,
            })
            .eq("slug", a.slug)
            .select("slug")
            .single();
          ensure(!result.error, "Gagal mengubah langganan.");
        }
        return reply({ message: "Tersimpan" });
      }
      const result = await shops()
        .select(
          "slug,enabled,trial,until_ms,name:state->>name,branch_name:state->>branch_name",
        )
        .order("slug");
      ensure(!result.error, "Gagal memuat cabang.");
      return reply({
        shops: result.data?.map((s) => ({
          ...s,
          ...subscription(s),
          name: s.branch_name || s.name,
        })),
      });
    }
    ensure(validSlug(shop));
    const { data: s } = await shops()
      .select("*")
      .eq("slug", shop)
      .maybeSingle();
    ensure(s, "Cabang tidak ditemukan.");
    if (!active(s)) return reply(denied);
    const identity = {
      id: user.id,
      email: user.email_confirmed_at ? user.email : undefined,
      phone: user.phone_confirmed_at
        ? user.phone?.replace(/^\+/, "")
        : undefined,
    };
    if (["login", "owner", "kasir"].includes(role)) {
      const actual = staffRole(s.state, identity, s.owner_id);
      ensure(actual, "Akun staf tidak aktif atau belum terdaftar.");
      if (actual !== role) {
        ensure(!a);
        return reply({ staffRole: actual });
      }
    }
    const me = access(s.state, role, identity, s.owner_id);
    if (a) {
      ensure(JSON.stringify(a).length < 500000, "Data terlalu besar.");
      const message = perform(s.state, role, identity, a, s.owner_id);
      const result = await shops()
        .update({ state: s.state, changed_by: user.id })
        .eq("slug", shop)
        .eq("revision", s.revision)
        .eq("enabled", true)
        .gt("until_ms", Date.now())
        .select("revision")
        .single();
      ensure(
        !result.error,
        "Data atau akses telah berubah. Muat ulang dan coba lagi.",
      );
      return reply({ message });
    }
    if (role === "member" && !me)
      return reply({ register: true, phone: identity.phone });
    return reply({ ...snapshot(s.state, role, me), ...subscription(s) });
  } catch (err) {
    return reply({
      error:
        err instanceof Error && !(err instanceof TypeError)
          ? err.message
          : "Permintaan tidak valid.",
    });
  }
});
