-- Dedicated LOCAL test database only. Never run against production.
-- Apply migration first. Entire fixture is rolled back, including Auth users.
BEGIN;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
INSERT INTO auth.users(id, aud, role, email) VALUES
 ('00000000-0000-4000-8000-00000000d001','authenticated','authenticated','device-qa-a@example.invalid'),
 ('00000000-0000-4000-8000-00000000d002','authenticated','authenticated','device-qa-b@example.invalid');
INSERT INTO auth.sessions(id,user_id) VALUES
 ('00000000-0000-4000-8000-00000000e001','00000000-0000-4000-8000-00000000d001'),
 ('00000000-0000-4000-8000-00000000e002','00000000-0000-4000-8000-00000000d002'),
 ('00000000-0000-4000-8000-00000000e003','00000000-0000-4000-8000-00000000d002'),
 ('00000000-0000-4000-8000-00000000e004','00000000-0000-4000-8000-00000000d002');
DO $$ BEGIN
 IF NOT public.moderation_bind_device('00000000-0000-4000-8000-00000000d001','00000000-0000-4000-8000-00000000e001',repeat('a',64),true) THEN RAISE EXCEPTION 'first bind'; END IF;
 IF NOT public.moderation_bind_device('00000000-0000-4000-8000-00000000d002','00000000-0000-4000-8000-00000000e002',repeat('a',64),false) THEN RAISE EXCEPTION 'shared device bind'; END IF;
 IF NOT public.moderation_bind_device('00000000-0000-4000-8000-00000000d002','00000000-0000-4000-8000-00000000e003',repeat('b',64),true) THEN RAISE EXCEPTION 'unrelated device bind'; END IF;
 IF public.moderation_bind_device('00000000-0000-4000-8000-00000000d001','00000000-0000-4000-8000-00000000e002',repeat('a',64),false) THEN RAISE EXCEPTION 'foreign session accepted'; END IF;
 IF public.moderation_bind_device('00000000-0000-4000-8000-00000000d002','00000000-0000-4000-8000-00000000e002',repeat('b',64),false) THEN RAISE EXCEPTION 'session rebound'; END IF;
END $$;
UPDATE public.moderation_device_config SET enabled=true;
UPDATE auth.users SET banned_until=now()+interval '7 days' WHERE id='00000000-0000-4000-8000-00000000d001';
DO $$ BEGIN
 IF public.moderation_session_allowed('00000000-0000-4000-8000-00000000d001','00000000-0000-4000-8000-00000000e001') THEN RAISE EXCEPTION 'banned JWT allowed'; END IF;
 IF public.moderation_session_allowed('00000000-0000-4000-8000-00000000d002','00000000-0000-4000-8000-00000000e002') THEN RAISE EXCEPTION 'shared banned device allowed'; END IF;
 IF NOT public.moderation_session_allowed('00000000-0000-4000-8000-00000000d002','00000000-0000-4000-8000-00000000e003') THEN RAISE EXCEPTION 'unrelated device denied'; END IF;
 IF public.moderation_session_allowed('00000000-0000-4000-8000-00000000d002','00000000-0000-4000-8000-00000000e099') IS NOT NULL THEN RAISE EXCEPTION 'unbound session allowed'; END IF;
END $$;
-- Re-enrolling a banned account must not persist its ban on the device.
DO $$ BEGIN
 IF public.moderation_bind_device('00000000-0000-4000-8000-00000000d001','00000000-0000-4000-8000-00000000e001',repeat('a',64),false) THEN RAISE EXCEPTION 'banned enrollment allowed'; END IF;
END $$;
-- Ban removal must immediately release the shared device without a second update.
UPDATE auth.users SET banned_until=NULL WHERE id='00000000-0000-4000-8000-00000000d001';
DO $$ BEGIN
 IF NOT public.moderation_session_allowed('00000000-0000-4000-8000-00000000d002','00000000-0000-4000-8000-00000000e002') THEN RAISE EXCEPTION 'unban did not release device'; END IF;
END $$;
-- Real protected-table INSERT with signed-request claims; not just function calls.
INSERT INTO public.profiles(id,nickname,team_id) VALUES
 ('00000000-0000-4000-8000-00000000d001','device_qa_a',1),
 ('00000000-0000-4000-8000-00000000d002','device_qa_b',1);
UPDATE auth.users SET banned_until=now()+interval '7 days' WHERE id='00000000-0000-4000-8000-00000000d001';
SELECT set_config('request.jwt.claims','{"role":"authenticated","sub":"00000000-0000-4000-8000-00000000d002","session_id":"00000000-0000-4000-8000-00000000e002"}',true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 BEGIN
  INSERT INTO public.chat_messages(room_id,user_id,content) VALUES('team:1','00000000-0000-4000-8000-00000000d002','must be denied');
  RAISE EXCEPTION 'shared-device chat INSERT allowed';
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM <> 'community_access_denied' THEN RAISE; END IF;
 END;
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{"role":"authenticated","sub":"00000000-0000-4000-8000-00000000d002","session_id":"00000000-0000-4000-8000-00000000e003"}',true);
SET LOCAL ROLE authenticated;
INSERT INTO public.chat_messages(room_id,user_id,content) VALUES('team:1','00000000-0000-4000-8000-00000000d002','unrelated device allowed');
RESET ROLE;
SELECT set_config('request.jwt.claims','{"role":"service_role"}',true);
UPDATE auth.users SET banned_until=NULL WHERE id='00000000-0000-4000-8000-00000000d001';
-- Retained credential with a cleaned empty device row recovers the same identity.
DELETE FROM public.moderation_devices WHERE device_hash=repeat('c',64);
DO $$ BEGIN
 IF NOT public.moderation_bind_device('00000000-0000-4000-8000-00000000d002','00000000-0000-4000-8000-00000000e004',repeat('c',64),false) THEN RAISE EXCEPTION 'retained cookie rejected'; END IF;
END $$;
ROLLBACK;
