/* Public configuration. The publishable key is safe in the browser: row-level security
   lets each signed-in practitioner reach only their own encrypted record. */
window.SPPS_CONFIG = {
  url: "https://nvacgolfvkfaaispcsol.supabase.co",
  key: "sb_publishable_hRvfTka8j-LFnDjAabfNPQ_tqxoFuZA",
  /* Cloudflare Turnstile site key (public). Empty = no human check. Steps: docs/human-check.md */
  turnstileSiteKey: "0x4AAAAAAGr-t1jkX4OH7SPF"
};
