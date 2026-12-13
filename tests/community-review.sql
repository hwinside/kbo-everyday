-- Only in a new, disposable PostgreSQL cluster (tests/community-review.sh).
create role service_role;
create role authenticated;
create role anon;
create schema auth;
create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
create table public.dm_conversations(id bigint primary key,user1_id uuid,user2_id uuid);
create table public.dm_messages(id bigint primary key,sender_id uuid,content text,conversation_id bigint);
insert into public.dm_conversations values (1,'7b58d68e-e212-40aa-a96d-5018cb82cc81','00000000-0000-0000-0000-000000000001');
grant insert on public.dm_messages to authenticated;
create table auth.users(id uuid primary key, created_at timestamptz default now(), banned_until timestamptz);
create table public.posts(id bigint primary key, author_id uuid, content text, created_at timestamptz default now());
create table public.comments(like public.posts including all);
grant insert on public.posts,public.comments to authenticated;
create table public.moderation_device_accounts(device_hash text, user_id uuid);
create table public.moderation_device_config(enabled boolean);
create table public.moderation_devices(device_hash text,blocked_until timestamptz);
insert into auth.users(id,banned_until) values ('00000000-0000-0000-0000-000000000001',null),('00000000-0000-0000-0000-000000000002',now()+interval '1 day');
insert into public.posts values (1,'00000000-0000-0000-0000-000000000001','hello');
insert into public.comments values (1,'00000000-0000-0000-0000-000000000002','hi');
insert into public.moderation_device_config values(false);
insert into public.moderation_devices values ('test',null);
insert into public.moderation_device_accounts select 'test',id from auth.users;
\if :candidate
\ir ../supabase/migrations/20261213100000_community_review.sql
\endif
DO $$ BEGIN
 assert to_regprocedure('public.community_review_signals(bigint[],bigint[])') is not null, 'missing review signals';
 assert not has_function_privilege('anon','public.community_review_signals(bigint[],bigint[])','EXECUTE');
 assert not has_function_privilege('authenticated','public.community_review_signals(bigint[],bigint[])','EXECUTE');
END $$;
set role service_role;
DO $$ BEGIN
 assert (select count(*)=2 from public.community_review_signals('{1,1,2}','{1}'));
 assert (select linked_ban is null and not suspended from public.community_review_signals('{1}','{}'));
END $$;
reset role;
update public.moderation_device_config set enabled=true;
set role service_role;
DO $$ BEGIN
 assert (select linked_ban and not suspended from public.community_review_signals('{1}','{}'));
 assert (select not linked_ban and suspended from public.community_review_signals('{}','{1}'));
END $$;
reset role;
update auth.users set banned_until=now()-interval '1 minute';
set role authenticated;
set test.uid='00000000-0000-0000-0000-000000000001';
DO $$ declare actor uuid := '00000000-0000-0000-0000-000000000001'; begin
  begin
    insert into public.posts values(10,actor,'https://open.kakao.com/o/example');
    raise exception 'external invitation accepted';
  exception when sqlstate 'PT422' then null; end;
  insert into public.posts values(11,actor,'안녕하세요');
  insert into public.comments values(12,actor,'반갑습니다');
  insert into public.dm_messages values(13,actor,'질문입니다');
  insert into public.dm_messages values(17,actor,'신고합니다',1);
  begin
    insert into public.posts values(14,actor,'두번째 글');
    raise exception 'rapid post accepted';
  exception when sqlstate 'PT429' then null; end;
  begin
    insert into public.dm_messages values(15,actor,'또 질문');
    raise exception 'rapid dm accepted';
  exception when sqlstate 'PT429' then null; end;
end $$;
reset role;
update auth.users set created_at=now()-interval '2 days';
set role authenticated;
insert into public.posts values(16,'00000000-0000-0000-0000-000000000001','second');
reset role;
set role service_role;
DO $$ BEGIN
 assert (select not linked_ban from public.community_review_signals('{1}','{}'));
END $$;
