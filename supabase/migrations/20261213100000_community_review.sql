-- Requires the reviewed device schema. Does not enable device restrictions.
begin;
create index if not exists moderation_accounts_by_user on public.moderation_device_accounts(user_id);
create function public.community_review_signals(post_ids bigint[], comment_ids bigint[])
returns table(kind text, target bigint, suspended boolean, linked_ban boolean, reported_targets bigint)
language sql stable security definer set search_path = pg_catalog as $$
  with targets as (
    select 'post' as kind, id, author_id from public.posts where id = any(post_ids[1:200])
    union all
    select 'comment', id, author_id from public.comments where id = any(comment_ids[1:200])
  )
  select t.kind, t.id, coalesce(u.banned_until > now(), false),
    case when exists (select 1 from public.moderation_device_config where enabled)
      and exists (select 1 from public.moderation_device_accounts where user_id = t.author_id)
    then exists (
      select 1 from public.moderation_device_accounts own
      join public.moderation_devices d using(device_hash)
      where own.user_id = t.author_id and (d.blocked_until > now() or exists (
        select 1 from public.moderation_device_accounts peer join auth.users banned on banned.id = peer.user_id
        where peer.device_hash = own.device_hash and peer.user_id <> t.author_id and banned.banned_until > now()
      ))
    ) end,
    count(*) over (partition by t.author_id)
  from targets t join auth.users u on t.author_id = u.id;
$$;
revoke all on function public.community_review_signals(bigint[],bigint[]) from public, anon, authenticated;
grant execute on function public.community_review_signals(bigint[],bigint[]) to service_role;
-- No text or device data in the cooldown ledger. Separate budgets per action.
create table public.community_write_clock (
  actor uuid references auth.users on delete cascade,
  channel text not null,
  written_at timestamptz not null,
  primary key (actor,channel)
);
alter table public.community_write_clock enable row level security;
revoke all on public.community_write_clock from public, anon, authenticated;
create function public.guard_new_community_writer() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor_id uuid := auth.uid();
  wait_seconds integer := case tg_table_name when 'posts' then 30 when 'comments' then 5 else 10 end;
begin
  if actor_id is null then return new; end if;
  if tg_table_name = 'dm_messages' then
    if actor_id <> new.sender_id or exists (
      select 1 from public.dm_conversations c where c.id = new.conversation_id
        and '7b58d68e-e212-40aa-a96d-5018cb82cc81'::uuid in (c.user1_id,c.user2_id)
    ) then return new; end if;
  elsif actor_id <> new.author_id then return new;
  end if;
  if not exists (select 1 from auth.users where id=actor_id and created_at > now()-interval '24 hours') then return new; end if;
  if new.content ~* '(open[.]kakao[.]com|discord[.]gg|t[.]me)/' then
    raise sqlstate 'PT422' using message='가입 첫날에는 외부 채팅 초대 링크를 올릴 수 없어요.';
  end if;
  if tg_op='UPDATE' then return new; end if;
  insert into public.community_write_clock as w values(actor_id,tg_table_name,clock_timestamp())
  on conflict(actor,channel) do update set written_at=excluded.written_at
    where w.written_at <= excluded.written_at - make_interval(secs=>wait_seconds);
  if not found then raise sqlstate 'PT429' using message=format('가입 첫날에는 %s초 간격으로 작성해 주세요.', wait_seconds); end if;
  return new;
end $$;
revoke all on function public.guard_new_community_writer() from public, anon, authenticated;
create trigger community_first_day_post before insert or update of content on public.posts for each row execute function public.guard_new_community_writer();
create trigger community_first_day_comment before insert or update of content on public.comments for each row execute function public.guard_new_community_writer();
create trigger community_first_day_message before insert on public.dm_messages for each row execute function public.guard_new_community_writer();
commit;
