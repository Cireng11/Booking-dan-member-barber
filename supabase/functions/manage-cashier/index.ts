import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function generateTempPassword(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  return `Pk-${hex}!`;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    const token = authHeader?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) {
      return jsonResponse(
        { success: false, error_code: "UNAUTHORIZED", message: "Token login diperlukan." },
        401,
      );
    }

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );

    const {
      data: { user },
      error: userErr,
    } = await admin.auth.getUser(token);
    if (userErr || !user) {
      return jsonResponse(
        { success: false, error_code: "UNAUTHORIZED", message: "Sesi login tidak valid." },
        401,
      );
    }

    const body = await req.json();
    const branchId: string = body?.branch_id;
    const accounts: Array<{ name: string; email: string }> = Array.isArray(body?.accounts)
      ? body.accounts
      : [];
    const managedEmails: Set<string> | null = Array.isArray(body?.managed_emails)
      ? new Set(body.managed_emails.map((e: string) => String(e).trim().toLowerCase()))
      : null;

    if (!branchId) {
      return jsonResponse(
        { success: false, error_code: "INVALID_BRANCH", message: "branch_id wajib diisi." },
        400,
      );
    }

    // Verify caller is super_admin or active owner of this branch
    const { data: caller } = await admin
      .from("profiles")
      .select("id, role, branch_id")
      .eq("auth_user_id", user.id)
      .eq("is_active", true)
      .maybeSingle();

    const isAllowed =
      caller &&
      (caller.role === "super_admin" ||
        (caller.role === "owner" && caller.branch_id === branchId));

    if (!isAllowed) {
      return jsonResponse(
        {
          success: false,
          error_code: "FORBIDDEN",
          message: "Hanya Owner cabang yang dapat mengelola akun kasir.",
        },
        403,
      );
    }

    // Check branch subscription guard
    const { data: branch } = await admin
      .from("branches")
      .select("id, is_active, subscription_status, subscription_ends_at")
      .eq("id", branchId)
      .maybeSingle();

    if (!branch) {
      return jsonResponse(
        { success: false, error_code: "BRANCH_NOT_FOUND", message: "Cabang tidak ditemukan." },
        404,
      );
    }

    const isLocked =
      !branch.is_active ||
      ["expired", "suspended"].includes(branch.subscription_status) ||
      (branch.subscription_ends_at && Date.now() > Date.parse(branch.subscription_ends_at));

    if (isLocked) {
      return jsonResponse(
        {
          success: false,
          error_code: "SUBSCRIPTION_LOCKED",
          message: "Masa langganan cabang berakhir.",
        },
        403,
      );
    }

    // Fetch existing cashiers in this branch
    const { data: existingCashiers } = await admin
      .from("profiles")
      .select("id, auth_user_id, full_name, email, is_active")
      .eq("branch_id", branchId)
      .eq("role", "cashier");

    const byEmail = new Map(
      (existingCashiers || [])
        .filter((c) => c.email)
        .map((c) => [c.email.toLowerCase(), c]),
    );

    const desiredEmails = new Set<string>();
    const createdAccounts: Array<{ name: string; email: string; temp_password: string }> = [];

    for (const acc of accounts) {
      const email = String(acc.email || "").trim().toLowerCase();
      const name = String(acc.name || "").trim();
      if (!email || !name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) continue;

      desiredEmails.add(email);
      const existing = byEmail.get(email);

      if (existing) {
        await admin
          .from("profiles")
          .update({ full_name: name, is_active: true })
          .eq("id", existing.id);
      } else {
        // Create confirmed auth user with temporary password
        const tempPassword = generateTempPassword();
        const { data: created, error: createErr } = await admin.auth.admin.createUser({
          email,
          password: tempPassword,
          email_confirm: true,
          user_metadata: { full_name: name },
        });

        let authUserId = created?.user?.id;
        let wasNewlyCreated = Boolean(authUserId);

        if (createErr && !authUserId) {
          // If email already exists in auth.users, look it up cleanly
          const { data: usersPage } = await admin.auth.admin.listUsers({
            page: 1,
            perPage: 1000,
          });
          const foundUser = usersPage?.users?.find(
            (u) => u.email?.toLowerCase() === email,
          );
          if (!foundUser) {
            return jsonResponse(
              {
                success: false,
                error_code: "AUTH_CREATE_FAILED",
                message: `Gagal membuat akun kasir ${email}: ${createErr.message}`,
              },
              400,
            );
          }
          authUserId = foundUser.id;
          wasNewlyCreated = false;
        }

        // Prevent hijacking an existing owner/super_admin profile
        const { data: existingProfile } = await admin
          .from("profiles")
          .select("id, role, branch_id")
          .eq("auth_user_id", authUserId!)
          .maybeSingle();

        if (existingProfile) {
          if (
            ["super_admin", "owner"].includes(existingProfile.role) ||
            existingProfile.branch_id !== branchId
          ) {
            return jsonResponse(
              {
                success: false,
                error_code: "EMAIL_IN_USE",
                message: `Email ${email} sudah digunakan oleh akun lain.`,
              },
              409,
            );
          }
          await admin
            .from("profiles")
            .update({ full_name: name, email, role: "cashier", is_active: true })
            .eq("id", existingProfile.id);
        } else {
          await admin.from("profiles").insert({
            auth_user_id: authUserId,
            branch_id: branchId,
            role: "cashier",
            full_name: name,
            email,
            is_active: true,
          });
        }

        if (wasNewlyCreated) {
          createdAccounts.push({ name, email, temp_password: tempPassword });
        }
      }
    }

    // Revoke branch cashiers that were explicitly managed in the UI and removed
    for (const c of existingCashiers || []) {
      const email = (c.email || "").toLowerCase();
      const isManaged = managedEmails ? managedEmails.has(email) : true;
      if (email && isManaged && !desiredEmails.has(email) && c.is_active) {
        await admin
          .from("profiles")
          .update({ is_active: false })
          .eq("id", c.id);
      }
    }

    return jsonResponse({
      success: true,
      created_accounts: createdAccounts,
      message:
        createdAccounts.length > 0
          ? `Akun kasir baru dibuat: ${createdAccounts
              .map((a) => `${a.email} (Password awal: ${a.temp_password})`)
              .join(", ")}`
          : "Akses kasir diperbarui.",
    });
  } catch (err) {
    return jsonResponse(
      {
        success: false,
        error_code: "INTERNAL_ERROR",
        message: err instanceof Error ? err.message : "Terjadi kesalahan server.",
      },
      500,
    );
  }
});
