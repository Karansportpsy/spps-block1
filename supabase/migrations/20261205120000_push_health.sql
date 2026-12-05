-- Health check for the closed-app reminder sender.
--
-- Four things must all be true for reminders to be delivered:
--   scheduler_ok    pg_cron's every-minute job is active, ran in the last 3 minutes and did not fail
--   sender_ok       the send-reminders function answered the scheduler's calls without errors in the last 15 minutes
--   sender_recent   the function recorded a run in the last 10 minutes (the cron job also calls it every 5 minutes when idle)
--   nothing_overdue no reminder that should have gone out more than 3 minutes ago is still waiting
-- A fifth, sends_ok, is softer: a push service refused a message in the last 15 minutes (status "degraded").
-- The public push-health function returns only these true/false values. Nothing about any person or reminder.

create table if not exists public.push_health (
  id int primary key default 1 check (id = 1),
  last_run_at timestamptz,
  last_due int not null default 0,
  last_sent int not null default 0,
  last_gone int not null default 0,
  last_failed int not null default 0,
  last_failure_at timestamptz,
  last_error text
);
alter table public.push_health enable row level security;
revoke all on public.push_health from anon, authenticated;
insert into public.push_health (id) values (1) on conflict (id) do nothing;

create or replace function public.record_push_run(p_due int, p_sent int, p_gone int, p_failed int, p_error text) returns void
language sql security definer set search_path = '' as $$
  update public.push_health set
    last_run_at = now(), last_due = p_due, last_sent = p_sent, last_gone = p_gone, last_failed = p_failed,
    last_failure_at = case when p_failed > 0 or p_error is not null then now() else last_failure_at end,
    last_error = case when p_error is not null then left(regexp_replace(p_error, 'https?://\S+', '[url]', 'g'), 200) else last_error end
  where id = 1
$$;

create or replace function public.push_health() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  j public.push_health%rowtype; sched_active boolean; sched_last timestamptz; sched_status text;
  overdue int; http_bad int; c jsonb; st text;
begin
  select active into sched_active from cron.job where jobname = 'send-push-reminders';
  select d.start_time, d.status into sched_last, sched_status
    from cron.job_run_details d join cron.job cj on cj.jobid = d.jobid
    where cj.jobname = 'send-push-reminders' order by d.start_time desc limit 1;
  select count(*) into overdue from public.push_reminders
    where sent_at is null and fire_at < now() - interval '3 minutes' and now() <= fire_at + make_interval(secs => grace_s);
  select count(*) into http_bad from net._http_response
    where created > now() - interval '15 minutes' and (status_code is null or status_code >= 400);
  select * into j from public.push_health where id = 1;
  c := jsonb_build_object(
    'scheduler_ok', coalesce(sched_active, false) and coalesce(sched_last > now() - interval '3 minutes', false) and coalesce(sched_status, '') <> 'failed',
    'sender_ok', http_bad = 0,
    'sender_recent', coalesce(j.last_run_at > now() - interval '10 minutes', false),
    'nothing_overdue', overdue = 0,
    'sends_ok', coalesce(j.last_failure_at < now() - interval '15 minutes', true));
  st := case
    when not ((c->>'scheduler_ok')::boolean and (c->>'sender_ok')::boolean and (c->>'sender_recent')::boolean and (c->>'nothing_overdue')::boolean) then 'down'
    when not (c->>'sends_ok')::boolean then 'degraded'
    else 'ok' end;
  return jsonb_build_object('status', st, 'checks', c);
end $$;

revoke execute on function public.record_push_run(int, int, int, int, text) from anon, authenticated, public;
revoke execute on function public.push_health() from anon, authenticated, public;
grant execute on function public.record_push_run(int, int, int, int, text) to service_role;
grant execute on function public.push_health() to service_role;

-- The scheduler also wakes the function every 5 minutes when nothing is due, so a silent failure shows within minutes.
select cron.schedule('send-push-reminders', '* * * * *', $cron$
  select net.http_post(
    url := 'https://nvacgolfvkfaaispcsol.supabase.co/functions/v1/send-reminders',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', (select cron_secret from public.push_config where id = 1)),
    body := '{}'::jsonb, timeout_milliseconds := 20000)
  where extract(minute from now())::int % 5 = 0
     or exists (select 1 from public.push_reminders r where r.sent_at is null and r.fire_at <= now() and now() <= r.fire_at + make_interval(secs => r.grace_s))
$cron$);

-- Daily housekeeping now also trims the scheduler's own run log.
select cron.schedule('clear-old-push-reminders', '10 21 * * *', $cron$
  delete from public.push_reminders where coalesce(sent_at, fire_at + make_interval(secs => grace_s)) < now() - interval '3 days';
  delete from cron.job_run_details where end_time < now() - interval '7 days'
$cron$);
