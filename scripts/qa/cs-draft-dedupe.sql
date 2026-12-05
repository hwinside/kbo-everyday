-- Run only in an isolated disposable PostgreSQL database, after the existing
-- CS schema and migration-cs-reply-drafts-dedupe.sql. Reviewer-owned QA.
begin;
do $$
begin
  insert into public.cs_reply_drafts (token, cs_id, kind, body)
  values ('qa-cs-dedupe-first', 'qa:cs:dedupe', 'store_review', 'first');
  begin
    insert into public.cs_reply_drafts (token, cs_id, kind, body)
    values ('qa-cs-dedupe-second', 'qa:cs:dedupe', 'store_review', 'second');
    raise exception 'duplicate accepted';
  exception when unique_violation then null;
  end;
  update public.cs_reply_drafts set status = 'sent' where cs_id = 'qa:cs:dedupe';
  begin
    insert into public.cs_reply_drafts (token, cs_id, kind, body)
    values ('qa-cs-dedupe-third', 'qa:cs:dedupe', 'store_review', 'third');
    raise exception 'sent intake reopened';
  exception when unique_violation then null;
  end;
  begin
    insert into public.cs_reply_drafts (token, cs_id, kind, body)
    values ('qa-cs-dedupe-invalid', 'qa:cs:retry', 'invalid', 'invalid');
  exception when check_violation then null;
  end;
  if exists (select 1 from public.cs_reply_draft_intakes where cs_id = 'qa:cs:retry') then
    raise exception 'failed insert leaked a claim';
  end if;
  insert into public.cs_reply_drafts (token, cs_id, kind, body)
  values ('qa-cs-dedupe-valid', 'qa:cs:retry', 'store_review', 'valid');
  if has_table_privilege('anon', 'public.cs_reply_draft_intakes', 'INSERT')
    or has_table_privilege('authenticated', 'public.cs_reply_draft_intakes', 'SELECT') then
    raise exception 'intake registry exposed';
  end if;
end $$;
rollback;
