// Public health check for the closed-app reminder sender. Point a free uptime monitor at it.
// Returns 200 {"status":"ok"} or {"status":"degraded"}, and 503 {"status":"down"} when reminders may not be delivered.
// The body holds true/false checks only: nothing about any person, device or reminder.
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };

Deno.serve(async (req) => {
  if (req.method !== "GET" && req.method !== "HEAD") return new Response(null, { status: 405 });
  const { data, error } = await sb.rpc("push_health");
  if (error || !data) return new Response(req.method === "HEAD" ? null : JSON.stringify({ status: "down", checks: { health_query_ok: false } }), { status: 503, headers });
  return new Response(req.method === "HEAD" ? null : JSON.stringify(data), { status: data.status === "down" ? 503 : 200, headers });
});
