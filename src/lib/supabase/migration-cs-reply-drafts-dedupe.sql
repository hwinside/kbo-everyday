-- One intake may issue only one draft, including after cancellation/expiry/sending.
-- Keep historical duplicate rows intact: a separate registry can be backfilled
-- without deleting audit history or silently choosing a still-valid approval link.
-- Apply before deploying the API's 409 handling. Rollback: drop the trigger first.
begin;
lock table public.cs_reply_drafts in share row exclusive mode;

create table if not exists public.cs_reply_draft_intakes (
  cs_id text primary key,
  first_seen_at timestamptz not null default now()
);
alter table public.cs_reply_draft_intakes enable row level security;
revoke all on public.cs_reply_draft_intakes from public, anon, authenticated;
grant select, insert on public.cs_reply_draft_intakes to service_role;

insert into public.cs_reply_draft_intakes (cs_id, first_seen_at)
select cs_id, min(created_at) from public.cs_reply_drafts group by cs_id
on conflict (cs_id) do nothing;

create or replace function public.guard_cs_reply_draft_intake()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public
as $$
begin
  -- A unique index serializes concurrent inserts; the claim rolls back together
  -- with the draft if any later validation/constraint fails.
  insert into public.cs_reply_draft_intakes (cs_id) values (new.cs_id);
  return new;
end;
$$;
revoke all on function public.guard_cs_reply_draft_intake() from public, anon, authenticated;
drop trigger if exists cs_reply_draft_intake_guard on public.cs_reply_drafts;
create trigger cs_reply_draft_intake_guard
before insert on public.cs_reply_drafts
for each row execute function public.guard_cs_reply_draft_intake();
commit;
