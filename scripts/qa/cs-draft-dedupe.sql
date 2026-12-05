-- Disposable database only. Covers delivery retries and legitimate reissue.
begin;
do $$
declare a jsonb; b jsonb; payload jsonb; st text;
begin
  payload := '{"token":"qa-first","cs_id":"qa:retry","kind":"store_review","body":"original"}'::jsonb;
  a := public.create_cs_reply_draft(payload);
  foreach st in array array['pending','approved','processing'] loop
    update public.cs_reply_drafts set status=st where cs_id='qa:retry';
    b := public.create_cs_reply_draft(payload || '{"token":"qa-second","body":"changed"}'::jsonb);
    if b->>'outcome' <> 'reused' or b->>'token' <> a->>'token' then raise exception 'retry lost original link: %', st; end if;
    if (select body from public.cs_reply_drafts where id=(a->>'id')::uuid) <> 'original' then raise exception 'body overwritten'; end if;
  end loop;
  b := public.create_cs_reply_draft(payload || '{"user_id":"00000000-0000-0000-0000-000000000001"}'::jsonb);
  if b->>'outcome' <> 'target_mismatch' or b ? 'token' then raise exception 'wrong target reused'; end if;
  begin
    insert into public.cs_reply_drafts(token,cs_id,kind,body) values ('direct-bypass','qa:retry','store_review','bad');
    raise exception 'direct insert bypassed guard';
  exception when sqlstate 'P0001' then
    if SQLERRM <> 'cs_draft_active_or_sent' then raise; end if;
  end;
  update public.cs_reply_drafts set status='canceled' where cs_id='qa:retry';
  b := public.create_cs_reply_draft(payload || '{"token":"qa-canceled"}'::jsonb);
  if b->>'outcome' <> 'created' then raise exception 'cancel reissue blocked'; end if;
  update public.cs_reply_drafts set expires_at=now()-interval '1 second' where cs_id='qa:retry';
  b := public.create_cs_reply_draft(payload || '{"token":"qa-expired"}'::jsonb);
  if b->>'outcome' <> 'created' then raise exception 'expiry reissue blocked'; end if;
  update public.cs_reply_drafts set status='sent' where id=(b->>'id')::uuid;
  b := public.create_cs_reply_draft(payload);
  if b->>'outcome' <> 'sent' or b ? 'token' then raise exception 'sent reopened'; end if;
  begin
    perform public.create_cs_reply_draft(payload || '{"cs_id":"qa:token-collision"}'::jsonb);
    raise exception 'token conflict accepted';
  exception when unique_violation then null;
  end;
  if exists(select 1 from public.cs_reply_draft_intakes where cs_id='qa:token-collision') then raise exception 'failed claim leaked'; end if;
  if has_function_privilege('anon','public.create_cs_reply_draft(jsonb)','EXECUTE')
    or has_function_privilege('authenticated','public.create_cs_reply_draft(jsonb)','EXECUTE') then raise exception 'RPC exposed'; end if;
end $$;
rollback;
