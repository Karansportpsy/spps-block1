# Watching the closed-app reminder sender

Reminders when SPPS is closed depend on a chain: a pg_cron job (every minute) wakes the `send-reminders` function, which sends
Web Push messages. If any link stops, reminders stop quietly. This check makes that visible.

## The health address
`GET https://nvacgolfvkfaaispcsol.supabase.co/functions/v1/push-health`

| Result | Meaning |
|---|---|
| HTTP 200, `"status":"ok"` | Everything is working. |
| HTTP 200, `"status":"degraded"` | The sender runs, but a push service refused a message in the last 15 minutes. Usually temporary. |
| HTTP 503, `"status":"down"` | Reminders may not be delivered. Act on it. |

The body holds true/false checks only. It never contains a name, device, reminder or time.

## Get told when it goes down (free, about two minutes)
1. Make a free account on an uptime monitor such as UptimeRobot or Better Stack.
2. Add a monitor of type **HTTP(s)** for the address above, checking every 5 minutes.
3. Set alerts to email you (and the phone app, if you like). A 503 counts as down, so no keyword setting is needed.
4. Optional: add a second monitor with the keyword option set to alert if `"status":"ok"` is missing, to also catch "degraded".

## What each check means and what to do
| Check | False means | First thing to try |
|---|---|---|
| `scheduler_ok` | The every-minute job is off, failed, or has not run in 3 minutes. | In Supabase, open Integrations, Cron, and look at `send-push-reminders`. Re-enable it, or re-run the migration `20261205120000_push_health.sql`. |
| `sender_ok` | The function answered the scheduler with an error in the last 15 minutes. | Supabase, Edge Functions, `send-reminders`, Logs. A redeploy usually fixes it. |
| `sender_recent` | The function has not recorded a run in 10 minutes (it runs every 5 minutes even when idle). | Same as above. Also check the function is still deployed. |
| `nothing_overdue` | A reminder that was due more than 3 minutes ago is still waiting. | Same as above. Reminders already due are sent when the sender recovers, up to their grace period. |
| `sends_ok` | A push service refused a message recently. | Usually a brief outage. If it persists, read `last_error` in the `push_health` table. |

## Notes
- The scheduler also calls the function every 5 minutes when nothing is due, so a silent failure shows within about 10 minutes.
- The daily cleanup also trims the scheduler's own run log after 7 days.
- Nothing here tests delivery to a particular phone. Use Settings, then "Send a closed-app test", for that.
