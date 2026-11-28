-- Append-only record of each user's acceptance of the Terms of Use, Privacy Policy and Clinical Disclaimer.
-- Users may add and read their own rows; nobody can edit them through the API. Rows are removed with the account.
create table if not exists public.legal_acceptances (
  id           bigint generated always as identity primary key,
  user_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  doc_version  text not null check (char_length(doc_version) between 1 and 40),
  accepted_at  timestamptz,                         -- time shown to the user when they ticked the box (client clock)
  recorded_at  timestamptz not null default now(),  -- server time, authoritative
  device       text check (device is null or char_length(device) <= 80)
);
create index if not exists legal_acceptances_user_idx on public.legal_acceptances(user_id, doc_version);
alter table public.legal_acceptances enable row level security;
revoke all on public.legal_acceptances from anon, authenticated;
grant select, insert on public.legal_acceptances to authenticated;
create policy legal_acceptances_select_own on public.legal_acceptances for select to authenticated using (user_id = (select auth.uid()));
create policy legal_acceptances_insert_own on public.legal_acceptances for insert to authenticated with check (user_id = (select auth.uid()));
