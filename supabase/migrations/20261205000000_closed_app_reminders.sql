-- Closed-app reminders (Web Push), opt-in per device.
--
-- What the server holds: a push subscription per opted-in device, and a short list of reminder times with generic text
-- such as "Session in 15 minutes". It never holds names, notes, scores or athlete ids. Everything else stays inside the
-- encrypted vault. Turning the feature off, or deleting the account, deletes these rows.
--
-- Pieces: two tables, RPCs the signed-in app calls, service-role-only functions the edge function `send-reminders` calls,
-- a one-row private config table (VAPID keys and the cron secret), and a pg_cron job that wakes the edge function only
-- when something is due.

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- ---------- private config: nobody but the service role can read it ----------
create table if not exists public.push_config (
  id int primary key default 1 check (id = 1),
  vapid_public text,
  vapid_private text,
  cron_secret text not null default encode(extensions.gen_random_bytes(24), 'hex')
);
alter table public.push_config enable row level security;
revoke all on public.push_config from anon, authenticated;
insert into public.push_config (id) values (1) on conflict (id) do nothing;

-- ---------- devices ----------
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint text not null unique check (endpoint like 'https://%' and length(endpoint) between 20 and 2000),
  p256dh text not null check (length(p256dh) between 20 and 200),
  auth text not null check (length(auth) between 8 and 100),
  created_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;
drop policy if exists "own subscriptions" on public.push_subscriptions;
create policy "own subscriptions" on public.push_subscriptions for select to authenticated using (user_id = (select auth.uid()));
revoke insert, update, delete on public.push_subscriptions from anon, authenticated;

-- ---------- reminders to send ----------
create table if not exists public.push_reminders (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  endpoint text not null references public.push_subscriptions (endpoint) on delete cascade,
  key text not null check (length(key) between 1 and 120),
  fire_at timestamptz not null,
  grace_s int not null check (grace_s between 60 and 86400),
  title text not null check (length(title) <= 80),
  body text not null check (length(body) <= 160),
  go text not null default 'home' check (go in ('home', 'notifs')),
  sent_at timestamptz,
  unique (endpoint, key)
);
create index if not exists push_reminders_due_idx on public.push_reminders (fire_at) where sent_at is null;
create index if not exists push_reminders_user_idx on public.push_reminders (user_id);
alter table public.push_reminders enable row level security;
revoke all on public.push_reminders from anon, authenticated;

-- ---------- called by the signed-in app ----------
create or replace function public.get_push_public_key() returns text
language sql security definer set search_path = '' stable as $$
  select vapid_public from public.push_config where id = 1
$$;

create or replace function public.register_push_subscription(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  -- an endpoint belongs to one browser; if it was registered under another account on a shared device, it moves here
  delete from public.push_subscriptions where endpoint = p_endpoint;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values (v_uid, p_endpoint, p_p256dh, p_auth);
  -- at most 10 devices per account: the oldest go first
  delete from public.push_subscriptions where id in (
    select id from public.push_subscriptions where user_id = v_uid order by created_at desc offset 10);
end $$;

create or replace function public.unregister_push_subscription(p_endpoint text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = v_uid; -- reminders go with it
end $$;

-- Replaces this device's list of upcoming reminders. Items: [{key, at (ms since epoch), grace (seconds), title, body, go}].
-- Reminders already sent keep their row, so the same one is never sent twice. Test reminders ("test:...") are left alone.
create or replace function public.sync_push_schedule(p_endpoint text, p_items jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); n int;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if not exists (select 1 from public.push_subscriptions where endpoint = p_endpoint and user_id = v_uid) then
    raise exception 'not_subscribed';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) > 300 then
    raise exception 'bad_items';
  end if;
  delete from public.push_reminders where endpoint = p_endpoint and user_id = v_uid and sent_at is null and key not like 'test:%';
  insert into public.push_reminders (user_id, endpoint, key, fire_at, grace_s, title, body, go)
  select v_uid, p_endpoint, left(i.key, 120), to_timestamp(i.at / 1000.0), least(greatest(i.grace, 60), 86400),
         left(i.title, 80), left(coalesce(i.body, ''), 160), case when i.go = 'notifs' then 'notifs' else 'home' end
  from jsonb_to_recordset(p_items) as i(key text, at double precision, grace int, title text, body text, go text)
  where i.key is not null and length(i.key) > 0 and i.at is not null and i.title is not null and length(i.title) > 0
    and to_timestamp(i.at / 1000.0) + make_interval(secs => least(greatest(i.grace, 60), 86400)) > now()
    and to_timestamp(i.at / 1000.0) < now() + interval '14 days'
  on conflict (endpoint, key) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

grant execute on function public.get_push_public_key() to authenticated;
grant execute on function public.register_push_subscription(text, text, text) to authenticated;
grant execute on function public.unregister_push_subscription(text) to authenticated;
grant execute on function public.sync_push_schedule(text, jsonb) to authenticated;
revoke execute on function public.get_push_public_key() from anon, public;
revoke execute on function public.register_push_subscription(text, text, text) from anon, public;
revoke execute on function public.unregister_push_subscription(text) from anon, public;
revoke execute on function public.sync_push_schedule(text, jsonb) from anon, public;

-- ---------- called by the edge function (service role only) ----------
create or replace function public.claim_due_reminders(p_limit int default 200)
returns table (r_id bigint, r_endpoint text, r_tag text, r_title text, r_body text, r_go text, s_p256dh text, s_auth text, r_grace int)
language sql security definer set search_path = '' as $$
  with due as (
    select r.id from public.push_reminders r
    where r.sent_at is null and r.fire_at <= now() and now() <= r.fire_at + make_interval(secs => r.grace_s)
    order by r.fire_at limit p_limit for update skip locked),
  upd as (
    update public.push_reminders r set sent_at = now() from due where r.id = due.id returning r.*)
  select upd.id, upd.endpoint, upd.key, upd.title, upd.body, upd.go, s.p256dh, s.auth, upd.grace_s
  from upd join public.push_subscriptions s on s.endpoint = upd.endpoint
$$;
revoke execute on function public.claim_due_reminders(int) from anon, authenticated, public;
grant execute on function public.claim_due_reminders(int) to service_role;

create or replace function public.drop_push_subscription(p_endpoint text) returns void
language sql security definer set search_path = '' as $$
  delete from public.push_subscriptions where endpoint = p_endpoint
$$;
revoke execute on function public.drop_push_subscription(text) from anon, authenticated, public;
grant execute on function public.drop_push_subscription(text) to service_role;

-- ---------- schedule ----------
-- Every minute, wake the edge function only if something is due. A daily job clears old rows.
select cron.schedule('send-push-reminders', '* * * * *', $cron$
  select net.http_post(
    url := 'https://nvacgolfvkfaaispcsol.supabase.co/functions/v1/send-reminders',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', (select cron_secret from public.push_config where id = 1)),
    body := '{}'::jsonb, timeout_milliseconds := 20000)
  where exists (select 1 from public.push_reminders r where r.sent_at is null and r.fire_at <= now() and now() <= r.fire_at + make_interval(secs => r.grace_s))
$cron$);
select cron.schedule('clear-old-push-reminders', '10 21 * * *', $cron$
  delete from public.push_reminders where coalesce(sent_at, fire_at + make_interval(secs => grace_s)) < now() - interval '3 days'
$cron$);
