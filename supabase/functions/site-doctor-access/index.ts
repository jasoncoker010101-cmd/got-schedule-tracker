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

    // A valid Supabase password session plus the server-checked owner role
    // is sufficient for Site Doctor. No second email code or daily access grant.
    if (action === "check") return reply(req, { ok: true, user_id: userId });
    if (action === "revoke") return reply(req, { ok: true });

    return reply(req, { error: "Unknown action." }, 400);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Verification failed.";
    return reply(req, { error: message }, 400);
  }
});
