begin;
create function public.review_allteam_hide(p_event bigint, p_restore boolean)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare
  e public.content_moderation_log%rowtype;
  item jsonb;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'forbidden' using errcode='42501'; end if;
  select * into e from public.content_moderation_log where id=p_event and target_type='post' and hidden and reason like '[allteam-cron:v1] %';
  if not found then raise exception 'not_available' using errcode='PT409'; end if;
  if p_restore then
    perform pg_advisory_xact_lock(hashtext('report_blind:post:'||e.target_id::text));
    perform 1 from public.posts where id=e.target_id for update;
  end if;
  -- A later recovery permanently consumes this event, even after a subsequent hide.
  if exists(select 1 from public.content_moderation_log where target_type='post' and target_id=e.target_id and id>e.id and not hidden) then
    return jsonb_build_object('status','restored');
  end if;
  if clock_timestamp() >= e.created_at + interval '168 hours' then return jsonb_build_object('status','expired'); end if;
  select jsonb_build_object('id',p.id,'title',p.title,'content',p.content,'reason',e.reason,'at',e.created_at)
    into item from public.posts p join public.content_moderation_state s on s.target_type='post' and s.target_id=p.id
    where p.id=e.target_id and p.is_hidden and p.board_type in ('team','free','poll','player')
      and s.hidden and s.updated_at=e.created_at and s.reason=e.reason
      and not exists(select 1 from public.content_moderation_log newer where newer.target_type='post' and newer.target_id=p.id and newer.id>e.id);
  if item is null then raise exception 'state_changed' using errcode='PT409'; end if;
  if p_restore then
    perform public.admin_moderate_content('post',e.target_id,false,true,'[allteam-restore:v1] 관리자 오판 정정 #'||p_event::text);
    if not exists(select 1 from public.posts where id=e.target_id and is_hidden=false) then raise exception 'restore_failed'; end if;
    return jsonb_build_object('restored',true,'id',e.target_id);
  end if;
  return item;
end $$;
revoke all on function public.review_allteam_hide(bigint,boolean) from public,anon,authenticated;
grant execute on function public.review_allteam_hide(bigint,boolean) to service_role;
-- No scheduler or automatic activation here. The caller must supply the reviewed version.
create function public.hide_allteam_post(p_post bigint,p_version text,p_reason text)
returns bigint language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare
  current_version text;
  event_id bigint;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'forbidden' using errcode='42501'; end if;
  if p_reason is null or length(trim(p_reason)) not between 1 and 240 then raise exception 'invalid_reason' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtext('report_blind:post:'||p_post::text));
  select md5(jsonb_build_array(p.title,p.content,case when p.board_type='poll' then
     (select jsonb_agg(o.label_snapshot order by o.position) from public.poll_options o where o.post_id=p.id) end,
     p.image_urls,p.video_urls)::text) into current_version
    from public.posts p where p.id=p_post and p.is_hidden is not true
    and p.board_type in ('team','player','free','poll') and p.team_tags @> '["lg", "doosan", "kt", "ssg", "nc", "kia", "lotte", "samsung", "hanwha", "kiwoom"]'::jsonb for update;
  if current_version is null or current_version is distinct from p_version or exists(
    select 1 from public.content_moderation_log where target_type='post' and target_id=p_post and not hidden
  ) then raise exception 'not_eligible' using errcode='PT409'; end if;
  perform public.admin_moderate_content('post',p_post,true,false,'[allteam-cron:v1] 크론 자동 판정: '||trim(p_reason));
  select l.id into strict event_id from public.content_moderation_log l join public.content_moderation_state s
    on s.target_id=l.target_id and s.target_type=l.target_type and s.updated_at=l.created_at and s.reason=l.reason
    where l.target_type='post' and l.target_id=p_post and l.hidden and s.hidden;
  return event_id;
end $$;
revoke all on function public.hide_allteam_post(bigint,text,text) from public,anon,authenticated;
grant execute on function public.hide_allteam_post(bigint,text,text) to service_role;
commit;
