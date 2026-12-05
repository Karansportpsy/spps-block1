// Sends due reminders as Web Push messages. Called once a minute by pg_cron (only when something is due).
// It sees reminder times and generic text only: no names, notes, scores or athlete ids exist on the server.
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const same = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method" }, 405);
  const { data: cfg, error: ce } = await sb.from("push_config").select("*").eq("id", 1).single();
  if (ce || !cfg) return json({ error: "config" }, 500);
  if (!same(req.headers.get("x-cron-secret") ?? "", cfg.cron_secret)) return json({ error: "unauthorised" }, 401);

  // First run: make the signing keys here, so the private key never leaves the server.
  let pub: string | null = cfg.vapid_public, priv: string | null = cfg.vapid_private;
  if (!pub || !priv) {
    const k = webpush.generateVAPIDKeys();
    await sb.from("push_config").update({ vapid_public: k.publicKey, vapid_private: k.privateKey }).eq("id", 1).is("vapid_public", null);
    const { data: again } = await sb.from("push_config").select("vapid_public,vapid_private").eq("id", 1).single();
    pub = again?.vapid_public ?? null; priv = again?.vapid_private ?? null;
    if (!pub || !priv) return json({ error: "keys" }, 500);
  }
  webpush.setVapidDetails("https://app.winmindperform.com", pub, priv);

  const { data: due, error } = await sb.rpc("claim_due_reminders", { p_limit: 200 });
  if (error) {
    await sb.rpc("record_push_run", { p_due: 0, p_sent: 0, p_gone: 0, p_failed: 0, p_error: "claim: " + String(error.message ?? error) });
    return json({ error: "claim" }, 500);
  }
  let sent = 0, gone = 0, failed = 0, firstError: string | null = null;
  await Promise.allSettled((due ?? []).map(async (r: Record<string, unknown>) => {
    try {
      await webpush.sendNotification(
        { endpoint: r.r_endpoint as string, keys: { p256dh: r.s_p256dh as string, auth: r.s_auth as string } },
        JSON.stringify({ title: r.r_title, body: r.r_body, go: r.r_go, tag: r.r_tag }),
        { TTL: Math.min(Number(r.r_grace) || 600, 3600), urgency: "high", timeout: 15000 },
      );
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) { gone++; await sb.rpc("drop_push_subscription", { p_endpoint: r.r_endpoint }); }
      else { failed++; firstError ??= `push ${code ?? ""} ${String((e as Error).message ?? e)}`; console.error("push failed", code ?? "", String((e as Error).message ?? e).slice(0, 200)); }
    }
  }));
  // Heartbeat for the health check: records that the sender ran, and the outcome. Counts and a trimmed error only.
  await sb.rpc("record_push_run", { p_due: (due ?? []).length, p_sent: sent, p_gone: gone, p_failed: failed, p_error: firstError });
  return json({ due: (due ?? []).length, sent, gone, failed });
});
