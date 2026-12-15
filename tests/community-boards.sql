create table public.posts(id bigint primary key, author_id uuid default '00000000-0000-0000-0000-000000000001', board_type text,board_id text,team_tags jsonb,player_tags jsonb, title text,content text,created_at timestamptz default now(),is_hidden boolean default false,like_count int,comment_count int);
create sequence fixture_ids start 6;
alter table posts alter column id set default nextval('fixture_ids');
create table poll_polls(post_id bigint,allow_multiple boolean,closes_at timestamptz,created_at timestamptz);
create table poll_options(post_id bigint,position int,kind text,ref_id text,label_snapshot text,image_snapshot text);
\i :poll_rpc
revoke all on function public.create_poll(uuid,text,text,boolean,timestamptz,jsonb,jsonb,jsonb) from public;
grant execute on function public.create_poll(uuid,text,text,boolean,timestamptz,jsonb,jsonb,jsonb) to service_role;
grant select on posts to anon,authenticated;
grant insert on posts to authenticated;
\ir ../supabase/migrations/20260807020000_posts_require_team_scope.sql
\ir ../supabase/migrations/20260905043000_posts_popularity.sql
\ir ../supabase/migrations/20260908063000_home_team_latest_posts.sql
insert into posts(id,board_type,board_id,team_tags,content) values (1,'free','general','["lg"]','야구 이전'),(2,'team','lg','["lg"]','#자유이야기 이전');
insert into posts(id,board_type,board_id,team_tags,content,is_hidden) values
(90,'free','general','["lg","kt","ssg","nc","kia","doosan","samsung","lotte","hanwha","kiwoom"]','#자유이야기 기존 야구 글',true);
alter table posts enable row level security;
create policy public_posts on posts for select to anon,authenticated using(true);
create policy fixture_writer on posts for insert to authenticated with check(true);
\ir ../supabase/migrations/20260929094000_home_team_latest_posts_rls_plan.sql
\if :boards
\ir ../supabase/migrations/20261213120000_community_boards.sql
\endif
set role authenticated;
insert into posts(id,board_type,board_id,team_tags,content,like_count) values
(3,'free','daily','["lg"]','오늘 점심',9),(4,'team','lg','["lg"]','야구',3),(5,'team','kt','["kt"]','다른팀',2);
reset role;
set role service_role;
select create_daily_poll('00000000-0000-0000-0000-000000000001','점심','투표',false,now()+interval '1 day',
  '[{"kind":"etc","label":"피자"},{"kind":"etc","label":"치킨"}]');
reset role;
update posts set like_count=5 where id=6;
set role authenticated;
insert into posts(id,board_type,board_id,team_tags,is_hidden) values(7,'free','daily','[]',true);
do $$begin
 begin insert into posts(id,board_type,board_id,team_tags) values(8,'free','general','[]'); raise exception 'baseball without tags'; exception when check_violation then null; end;
 assert (select not is_daily and board_id='general' and jsonb_array_length(team_tags)=10 from posts where id=90);
 assert not has_function_privilege('authenticated','public.create_daily_poll(uuid,text,text,boolean,timestamptz,jsonb)','execute');
 assert (select is_daily and team_tags='[]' and player_tags='[]' from posts where id=3), 'daily must clear submitted tags';
 assert (select is_daily and content='투표' and team_tags='[]' and player_tags='[]' from posts where id=6);
 assert not exists(select 1 from pg_proc p cross join lateral unnest(p.proconfig) cfg where p.oid='public.create_daily_poll(uuid,text,text,boolean,timestamptz,jsonb)'::regprocedure and cfg like 'kbo.%'), 'no custom function settings on hosted DB';
 begin insert into posts(id,board_type,board_id,team_tags) values(9,'poll','poll','[]'); raise exception 'untagged regular poll'; exception when check_violation then null; end;
 assert (select array_agg(id order by id) from posts where is_daily)='{2,3,6,7}';
 assert (select array_agg(id) from home_board_latest_posts('lg',3))='{6,4,3}';
 assert (select array_agg(id) from home_board_latest_posts('lg',10,'{}','{}',(select created_at from posts where id=3),3))='{2,1}';
 assert (select array_agg(id) from home_board_latest_posts(null,3))='{6,5,4}';
 assert not exists(select from home_board_latest_posts('lg',10,'{}','{00000000-0000-0000-0000-000000000001}'));
 assert (select array_agg(id) from home_popular_posts(now()-interval '1 day',4))='{3,6,4,5}';
 assert (select array_agg(id) from home_popular_posts(now()-interval '1 day',10,'lg'))='{3,6,4,2,1}';
 assert (select array_agg(id) from home_popular_posts(now()-interval '1 day',2,'lg','{}','{}','{3,6}'))='{4,2}';
 assert (select board_type='free' and board_id='daily' and content='이전' and team_tags='[]' from posts where id=2);
 assert (select array_agg(id) from search_posts('이전'))='{1}';
end$$;
reset role;
do $$begin
 begin update posts set is_daily=false where id=3; raise exception 'board changed'; exception when check_violation then null; end;
 update posts set content='수정' where id=6;
 assert (select is_daily from posts where id=6);
 assert not exists(select from home_popular_posts(now()-interval '1 day',10,null,'{}','{00000000-0000-0000-0000-000000000001}'));
end$$;
set role anon;
do $$ begin assert (select array_agg(id) from home_board_latest_posts('lg',3))='{6,4,3}'; end $$;
reset role;
\ir ../supabase/migrations/20261215110000_home_baseball_pages.sql
-- More than one raw page of daily posts must not displace baseball rows.
insert into posts(id,board_type,board_id,team_tags,like_count,created_at)
select i,'team','lg','["lg"]',100+i,now() from generate_series(101,121) i;
insert into posts(id,board_type,board_id,team_tags,like_count,created_at)
select i,'free','daily','[]',100+i,now() from generate_series(201,240) i;
set role authenticated;
do $$begin
 assert (select array_agg(id) from home_baseball_latest_posts(null,6))='{121,120,119,118,117,116}', 'latest: first 5 + peek after filter';
 assert (select array_agg(id) from home_baseball_latest_posts('lg',6))='{121,120,119,118,117,116}';
 assert (select array_agg(id) from home_baseball_latest_posts('lg',16,'{}','{}',(select created_at from posts where id=117),117))=array(select generate_series(116,101,-1)::bigint);
 assert not exists(select from home_baseball_latest_posts(null,6,'{}','{00000000-0000-0000-0000-000000000001}'));
 assert (select array_agg(id) from home_baseball_popular_posts(now()-interval '1 day',6))='{121,120,119,118,117,116}';
 assert (select array_agg(id) from home_baseball_popular_posts(now()-interval '1 day',16,null,'{}','{}','{121,120,119,118,117}'))=array(select generate_series(116,101,-1)::bigint);
 assert not exists(select from home_baseball_popular_posts(now()-interval '1 day',6,null,'{}','{00000000-0000-0000-0000-000000000001}'));
end$$;
set role anon;
do $$begin
 assert (select count(*) from home_baseball_latest_posts('lg',100))=23;
 assert (select count(*) from home_baseball_popular_posts(now()-interval '1 day',100))=24;
 assert (select count(*) from home_baseball_popular_posts(now()-interval '1 day',100) where is_daily)=0;
end$$;
