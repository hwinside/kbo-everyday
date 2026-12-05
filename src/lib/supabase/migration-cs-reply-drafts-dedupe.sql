-- One live draft per intake; retries reuse it, canceled/expired drafts can be reissued.
-- Keep historical duplicate rows intact: a separate registry can be backfilled
-- without deleting audit history or silently choosing a still-valid approval link.
-- Apply before deploying the RPC caller. Rollback API first, then drop RPC/trigger.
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

-- Serialize creation per intake, retaining legacy rows and their capabilities.
create or replace function public.guard_cs_reply_draft_intake()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public
as $$
begin
  insert into public.cs_reply_draft_intakes (cs_id) values (new.cs_id)
    on conflict (cs_id) do nothing;
  perform 1 from public.cs_reply_draft_intakes where cs_id = new.cs_id for update;
  if exists (select 1 from public.cs_reply_drafts where cs_id = new.cs_id
    and (status = 'sent' or (status in ('pending', 'approved', 'processing') and expires_at > now()))) then
    raise exception using errcode = 'P0001', message = 'cs_draft_active_or_sent';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_cs_reply_draft_intake() from public, anon, authenticated;
drop trigger if exists cs_reply_draft_intake_guard on public.cs_reply_drafts;
create trigger cs_reply_draft_intake_guard before insert on public.cs_reply_drafts
for each row execute function public.guard_cs_reply_draft_intake();

-- API calls this transaction instead of INSERT: retries return the original
-- token/body; only canceled/expired drafts may be replaced. Never reopen sent.
create or replace function public.create_cs_reply_draft(p_draft jsonb)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  v_cs_id text := p_draft->>'cs_id';
  v_row public.cs_reply_drafts;
begin
  if nullif(btrim(v_cs_id), '') is null then raise exception 'missing cs_id'; end if;
  insert into public.cs_reply_draft_intakes(cs_id) values(v_cs_id) on conflict do nothing;
  perform 1 from public.cs_reply_draft_intakes where cs_id = v_cs_id for update;
  -- Lock existing rows against approval/cancel updates while choosing a draft.
  perform 1 from public.cs_reply_drafts where cs_id = v_cs_id order by id for update;
  if exists(select 1 from public.cs_reply_drafts where cs_id = v_cs_id and status = 'sent') then
    return jsonb_build_object('outcome', 'sent');
  end if;
  select * into v_row from public.cs_reply_drafts where cs_id = v_cs_id
    and status in ('pending','approved','processing') and expires_at > now()
    order by created_at, id limit 1;
  if found then
    if v_row.kind is distinct from p_draft->>'kind'
      or v_row.user_id is distinct from (p_draft->>'user_id')::uuid
      or v_row.conversation_id is distinct from (p_draft->>'conversation_id')::uuid
      or v_row.feedback_id is distinct from (p_draft->>'feedback_id')::uuid then
      return jsonb_build_object('outcome', 'target_mismatch');
    end if;
    return jsonb_build_object('outcome','reused','id',v_row.id,'token',v_row.token);
  end if;
  insert into public.cs_reply_drafts(token,cs_id,kind,user_id,conversation_id,feedback_id,body,title,cs_content)
    values(p_draft->>'token',v_cs_id,p_draft->>'kind',(p_draft->>'user_id')::uuid,
      (p_draft->>'conversation_id')::uuid,(p_draft->>'feedback_id')::uuid,
      p_draft->>'body',p_draft->>'title',p_draft->>'cs_content') returning * into v_row;
  return jsonb_build_object('outcome','created','id',v_row.id,'token',v_row.token);
end;
$$;
revoke all on function public.create_cs_reply_draft(jsonb) from public, anon, authenticated;
grant execute on function public.create_cs_reply_draft(jsonb) to service_role;
commit;
