create schema auth;
create function auth.role() returns text language sql as $$ select current_setting('request.jwt.claim.role',true) $$;
create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
create table posts(id bigint primary key, board_type text, title text,content text,team_tags jsonb default '["lg", "doosan", "kt", "ssg", "nc", "kia", "lotte", "samsung", "hanwha", "kiwoom"]',image_urls jsonb,video_urls text[],is_hidden boolean default false);
create table report_blind_notices(target_type text,target_id bigint,notified_at timestamptz,claimed_at timestamptz,last_error text);
create table poll_options(post_id bigint,position int,label_snapshot text);
create table comments(id bigint primary key,is_hidden boolean);
create table chat_messages(id bigint primary key,content text,deleted_at timestamptz,deleted_by uuid,user_id uuid);
\ir ../supabase/migrations/20261205110000_admin_content_moderation.sql
\ir ../supabase/migrations/20261206010000_admin_moderation_conflict.sql
\ir ../supabase/migrations/20261213130000_allteam_restore.sql
insert into posts(id,board_type,content) values(7,'free','sample'),(8,'team','control');
-- Function-level caller checks are independent of EXECUTE grants.
set request.jwt.claim.role='authenticated';
set role service_role;
do $$begin
  begin
    perform public.review_allteam_hide(1,false);
    raise exception 'unexpected review access';
  exception when insufficient_privilege then assert sqlerrm = 'forbidden'; end;
  begin
    perform public.hide_allteam_post(7,'stale','인사글');
    raise exception 'unexpected hide access';
  exception when insufficient_privilege then assert sqlerrm = 'forbidden'; end;
end$$;
reset role;
set request.jwt.claim.role='service_role';
set role service_role;
do $$begin
 if has_function_privilege('anon','public.review_allteam_hide(bigint,boolean)','EXECUTE') or has_function_privilege('authenticated','public.review_allteam_hide(bigint,boolean)','EXECUTE') then raise exception 'invalid grants'; end if;
 if has_function_privilege('authenticated','public.hide_allteam_post(bigint,text,text)','EXECUTE') or has_function_privilege('anon','public.hide_allteam_post(bigint,text,text)','EXECUTE') then raise exception 'hide grants'; end if;
 begin perform public.hide_allteam_post(7,'stale','인사글'); raise exception 'changed'; exception when sqlstate 'PT409' then null; end;
 perform public.hide_allteam_post(7,md5(jsonb_build_array(null,'sample',null,null,null)::text),'인사글');
 perform admin_moderate_content('post',8,true,false,'manual');
 if (review_allteam_hide(1,false)->>'content') is distinct from 'sample' then raise exception 'preview'; end if;
 begin perform review_allteam_hide(2,true); raise exception 'manual'; exception when sqlstate 'PT409' then null; end;
 if review_allteam_hide(1,true)->>'restored' is distinct from 'true' then raise exception 'restore'; end if;
 assert review_allteam_hide(1,true)->>'status'='restored';
 begin perform public.hide_allteam_post(7,md5(jsonb_build_array(null,'sample',null,null,null)::text),'인사글'); raise exception 're-hidden'; exception when sqlstate 'PT409' then null; end;
 perform admin_moderate_content('post',7,true,false,'[allteam-cron:v1] 재검토');
 assert review_allteam_hide(1,true)->>'status'='restored';
end$$;
reset role;
do $$begin if (select count(*) from content_moderation_log)<>4 or (select count(*) from posts where is_hidden)<>2 then raise exception 'wrong final state'; end if;end$$;
update content_moderation_log set created_at=now()-interval '8 days' where id=4;
set role service_role;
do $$begin assert review_allteam_hide(4,true)->>'status'='expired';end$$;
reset role;
\echo ALLTEAM_RESTORE_PASS
