import { createClient } from "npm:@supabase/supabase-js@2";

const allowedOrigins = new Set([
  "https://got-games-schedule.aclclouds.online",
  "https://www.got-games-schedule.aclclouds.online",
  "https://jasoncoker010101-cmd.github.io",
]);

function headersFor(req: Request) {
  const origin = req.headers.get("origin") || "";
  return {
    "Access-Control-Allow-Origin": allowedOrigins.has(origin) ? origin : "https://got-games-schedule.aclclouds.online",
    "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
    "Cache-Control": "no-store",
  };
}

function reply(req: Request, body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headersFor(req), "Content-Type": "application/json" },
  });
}

function decodeClaims(token: string): Record<string, any> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Invalid session token.");
  const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
  const padded = payload + "=".repeat((4 - payload.length % 4) % 4);
  return JSON.parse(atob(padded));
}

function bearer(req: Request): string {
  const value = req.headers.get("authorization") || "";
  if (!value.startsWith("Bearer ")) throw new Error("Sign in again to continue.");
  return value.slice(7);
}

function validUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function isOwner(admin: ReturnType<typeof createClient>, userId: string) {
  const { data, error } = await admin.from("user_roles")
    .select("user_id").eq("user_id", userId).eq("role", "owner").maybeSingle();
  if (error) throw new Error("Could not verify the owner role.");
  return Boolean(data);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: headersFor(req) });
  if (req.method !== "POST") return reply(req, { error: "Method not allowed." }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !serviceKey) return reply(req, { error: "Server authentication is not configured." }, 503);

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  try {
    const body = await req.json();
    const action = String(body?.action || "");
    const sourceToken = bearer(req);
    const { data: sourceAuth, error: sourceError } = await admin.auth.getUser(sourceToken);
    if (sourceError || !sourceAuth.user) return reply(req, { error: "Your sign-in expired. Sign in again." }, 401);

    const sourceClaims = decodeClaims(sourceToken);
    const userId = sourceAuth.user.id;
    const sourceSessionId = sourceClaims.session_id;
    if (sourceClaims.sub !== userId || !validUuid(sourceSessionId)) {
      return reply(req, { error: "Invalid sign-in session. Please sign in again." }, 401);
    }
    if (!(await isOwner(admin, userId))) return reply(req, { error: "This account does not have the G.O.T owner role." }, 403);

    if (action === "begin") {
      const amr = Array.isArray(sourceClaims.amr) ? sourceClaims.amr : [];
      const passwordEntry = amr.find((entry: any) => entry?.method === "password");
      const passwordAge = passwordEntry?.timestamp ? Date.now() / 1000 - Number(passwordEntry.timestamp) : Infinity;
      if (!Number.isFinite(passwordAge) || passwordAge < -30 || passwordAge > 300) {
        return reply(req, { error: "For security, sign in with your password again before requesting a code." }, 401);
      }

      const { data: previous, error: previousError } = await admin.from("site_doctor_access_challenges")
        .select("created_at").eq("user_id", userId).eq("password_session_id", sourceSessionId).maybeSingle();
      if (previousError) throw new Error("Could not check the verification request.");
      if (previous?.created_at && Date.now() - new Date(previous.created_at).getTime() < 55_000) {
        return reply(req, { error: "A code was requested recently. Check your email before requesting another." }, 429);
      }

      const now = new Date();
      const expiresAt = new Date(now.getTime() + 10 * 60_000).toISOString();
      const { error: upsertError } = await admin.from("site_doctor_access_challenges").upsert({
        user_id: userId,
        password_session_id: sourceSessionId,
        created_at: now.toISOString(),
        expires_at: expiresAt,
      }, { onConflict: "user_id,password_session_id" });
      if (upsertError) throw new Error("Could not start email verification.");
      return reply(req, { ok: true, expires_at: expiresAt, email: sourceAuth.user.email || "" });
    }

    if (action === "complete") {
      const secondToken = String(body?.second_factor_access_token || "");
      if (!secondToken) return reply(req, { error: "Enter the code sent to your email." }, 400);

      const { data: secondAuth, error: secondError } = await admin.auth.getUser(secondToken);
      if (secondError || !secondAuth.user || secondAuth.user.id !== userId) {
        return reply(req, { error: "The email code could not be verified for this account." }, 401);
      }
      const secondClaims = decodeClaims(secondToken);
      const secondSessionId = secondClaims.session_id;
      if (!validUuid(secondSessionId) || secondSessionId === sourceSessionId || secondClaims.sub !== userId) {
        return reply(req, { error: "Email verification did not create a new secure session. Try again." }, 401);
      }
      const secondAmr = Array.isArray(secondClaims.amr) ? secondClaims.amr : [];
      const emailEntry = secondAmr.find((entry: any) => entry?.method === "otp" || entry?.method === "magiclink");
      const emailAge = emailEntry?.timestamp ? Date.now() / 1000 - Number(emailEntry.timestamp) : Infinity;
      if (!Number.isFinite(emailAge) || emailAge < -30 || emailAge > 600) {
        return reply(req, { error: "That email verification is too old. Request a new code." }, 401);
      }

      const { data: challenge, error: challengeError } = await admin.from("site_doctor_access_challenges")
        .select("created_at,expires_at")
        .eq("user_id", userId)
        .eq("password_session_id", sourceSessionId)
        .maybeSingle();
      if (challengeError) throw new Error("Could not check the verification request.");
      if (!challenge || new Date(challenge.expires_at).getTime() <= Date.now()) {
        await admin.from("site_doctor_access_challenges").delete()
          .eq("user_id", userId).eq("password_session_id", sourceSessionId);
        return reply(req, { error: "Your verification request expired. Sign in again and request a new code." }, 410);
      }

      const challengeCreated = new Date(challenge.created_at).getTime();
      const emailVerifiedAt = Number(emailEntry.timestamp) * 1000;
      if (emailVerifiedAt < challengeCreated - 30_000) {
        return reply(req, { error: "That email verification was not requested for this sign-in. Request a new code." }, 401);
      }

      const expiresAt = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
      const { error: grantError } = await admin.from("site_doctor_access_grants").upsert({
        user_id: userId,
        session_id: secondSessionId,
        verified_at: new Date().toISOString(),
        expires_at: expiresAt,
      }, { onConflict: "user_id,session_id" });
      if (grantError) throw new Error("Could not unlock Site Doctor access.");
      await admin.from("site_doctor_access_challenges").delete()
        .eq("user_id", userId).eq("password_session_id", sourceSessionId);
      return reply(req, { ok: true, expires_at: expiresAt });
    }

    if (action === "check") {
      const { data: grant, error: grantCheckError } = await admin.from("site_doctor_access_grants")
        .select("expires_at")
        .eq("user_id", userId)
        .eq("session_id", sourceSessionId)
        .maybeSingle();
      if (grantCheckError) throw new Error("Could not check daily Site Doctor access.");
      if (!grant || new Date(grant.expires_at).getTime() <= Date.now()) {
        return reply(req, { error: "Daily Site Doctor access has expired. Sign in and verify your email again." }, 401);
      }
      return reply(req, { ok: true, expires_at: grant.expires_at });
    }

    if (action === "revoke") {
      const { error } = await admin.from("site_doctor_access_grants").delete()
        .eq("user_id", userId).eq("session_id", sourceSessionId);
      if (error) throw new Error("Could not close the Site Doctor access grant.");
      return reply(req, { ok: true });
    }

    return reply(req, { error: "Unknown action." }, 400);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Verification failed.";
    return reply(req, { error: message }, 400);
  }
});
