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
-- Trigger-unit regression fixtures isolate the guard from existing RLS/other
-- triggers. They do NOT prove production report-trigger/RLS integration.
-- The public protected-table integration checks above remain required too.
CREATE TEMP TABLE posts(author_id uuid, content text);
CREATE TEMP TABLE profiles(id uuid, nickname text);
CREATE TEMP TABLE chat_messages(user_id uuid, content text);
CREATE TEMP TABLE reports(reporter_id uuid);
CREATE TRIGGER qa_posts BEFORE INSERT OR UPDATE ON pg_temp.posts
 FOR EACH ROW EXECUTE FUNCTION public.moderation_guard_community_write();
CREATE TRIGGER qa_profiles BEFORE INSERT OR UPDATE ON pg_temp.profiles
 FOR EACH ROW EXECUTE FUNCTION public.moderation_guard_community_write();
CREATE TRIGGER qa_chat BEFORE INSERT OR UPDATE ON pg_temp.chat_messages
 FOR EACH ROW EXECUTE FUNCTION public.moderation_guard_community_write();
CREATE TRIGGER qa_reports BEFORE INSERT ON pg_temp.reports
 FOR EACH ROW EXECUTE FUNCTION public.moderation_guard_community_write();
INSERT INTO pg_temp.posts VALUES('00000000-0000-4000-8000-00000000d001','original');
INSERT INTO pg_temp.profiles VALUES('00000000-0000-4000-8000-00000000d001','original');
INSERT INTO pg_temp.chat_messages VALUES('00000000-0000-4000-8000-00000000d001','original');
UPDATE auth.users SET banned_until=now()+interval '7 days' WHERE id='00000000-0000-4000-8000-00000000d001';
-- Privileged INSERT must still reject a banned author. No authenticated
-- session check follows this path: deleting the live-ban guard must fail here.
DO $$ BEGIN
 BEGIN
  INSERT INTO pg_temp.posts VALUES('00000000-0000-4000-8000-00000000d001','banned server post');
  RAISE EXCEPTION 'service-role banned post INSERT allowed';
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM <> 'community_access_denied' THEN RAISE; END IF;
 END;
 BEGIN
  INSERT INTO pg_temp.chat_messages VALUES('00000000-0000-4000-8000-00000000d001','banned server chat');
  RAISE EXCEPTION 'service-role banned chat INSERT allowed';
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM <> 'community_access_denied' THEN RAISE; END IF;
 END;
 BEGIN
  INSERT INTO pg_temp.reports VALUES('00000000-0000-4000-8000-00000000d001');
  RAISE EXCEPTION 'service-role banned report INSERT allowed';
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM <> 'community_access_denied' THEN RAISE; END IF;
 END;
END $$;
-- Unbanned privileged INSERTs remain possible (avoid blanket denial).
INSERT INTO pg_temp.reports VALUES('00000000-0000-4000-8000-00000000d002');
-- service_role can clean banned authors' post bodies and nicknames.
UPDATE pg_temp.posts SET content='moderated';
UPDATE pg_temp.profiles SET nickname='moderated';
-- A third party with an unregistered session must not have an automatic
-- moderation UPDATE rejected by this guard. Existing authorization is separate.
SELECT set_config('request.jwt.claims','{"role":"authenticated","sub":"00000000-0000-4000-8000-00000000d002","session_id":"00000000-0000-4000-8000-00000000e099"}',true);
UPDATE pg_temp.chat_messages SET content='삭제된 메시지입니다';
DO $$ BEGIN
 IF (SELECT content FROM pg_temp.posts) <> 'moderated' THEN RAISE EXCEPTION 'maintenance post failed'; END IF;
 IF (SELECT nickname FROM pg_temp.profiles) <> 'moderated' THEN RAISE EXCEPTION 'maintenance nickname failed'; END IF;
 IF (SELECT content FROM pg_temp.chat_messages) <> '삭제된 메시지입니다' THEN RAISE EXCEPTION 'third-party moderation failed'; END IF;
END $$;
-- Counterexamples: the banned principal still cannot INSERT or self-UPDATE.
SELECT set_config('request.jwt.claims','{"role":"authenticated","sub":"00000000-0000-4000-8000-00000000d001","session_id":"00000000-0000-4000-8000-00000000e001"}',true);
DO $$ BEGIN
 BEGIN
  INSERT INTO pg_temp.chat_messages VALUES(auth.uid(),'banned insert');
  RAISE EXCEPTION 'banned self INSERT allowed';
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM <> 'community_access_denied' THEN RAISE; END IF;
 END;
 BEGIN
  UPDATE pg_temp.posts SET content='banned edit';
  RAISE EXCEPTION 'banned self UPDATE allowed';
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM <> 'community_access_denied' THEN RAISE; END IF;
 END;
 BEGIN
  UPDATE pg_temp.profiles SET nickname='banned edit';
  RAISE EXCEPTION 'banned nickname UPDATE allowed';
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM <> 'community_access_denied' THEN RAISE; END IF;
 END;
END $$;
SELECT set_config('request.jwt.claims','{"role":"service_role"}',true);
UPDATE auth.users SET banned_until=NULL WHERE id='00000000-0000-4000-8000-00000000d001';
-- Retained credential with a cleaned empty device row recovers the same identity.
DELETE FROM public.moderation_devices WHERE device_hash=repeat('c',64);
DO $$ BEGIN
 IF NOT public.moderation_bind_device('00000000-0000-4000-8000-00000000d002','00000000-0000-4000-8000-00000000e004',repeat('c',64),false) THEN RAISE EXCEPTION 'retained cookie rejected'; END IF;
END $$;
-- Deletion preservation uses fresh fixture accounts (no unrelated content FKs).
INSERT INTO auth.users(id,aud,role,email) VALUES
 ('00000000-0000-4000-8000-00000000d003','authenticated','authenticated','deleted-ban@example.invalid'),
 ('00000000-0000-4000-8000-00000000d004','authenticated','authenticated','deleted-clean@example.invalid');
INSERT INTO auth.sessions(id,user_id) VALUES
 ('00000000-0000-4000-8000-00000000e005','00000000-0000-4000-8000-00000000d003'),
 ('00000000-0000-4000-8000-00000000e006','00000000-0000-4000-8000-00000000d004');
SELECT public.moderation_bind_device('00000000-0000-4000-8000-00000000d003','00000000-0000-4000-8000-00000000e005',repeat('a',64),false);
SELECT public.moderation_bind_device('00000000-0000-4000-8000-00000000d004','00000000-0000-4000-8000-00000000e006',repeat('b',64),false);
UPDATE auth.users SET banned_until=now()+interval '7 days' WHERE id='00000000-0000-4000-8000-00000000d003';
DELETE FROM auth.users WHERE id IN ('00000000-0000-4000-8000-00000000d003','00000000-0000-4000-8000-00000000d004');
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM public.moderation_device_accounts WHERE user_id IN ('00000000-0000-4000-8000-00000000d003','00000000-0000-4000-8000-00000000d004')) THEN RAISE EXCEPTION 'deleted account identifier retained'; END IF;
 IF (SELECT blocked_until FROM public.moderation_devices WHERE device_hash=repeat('a',64)) IS DISTINCT FROM now()+interval '7 days' THEN RAISE EXCEPTION 'remaining ban lost or extended'; END IF;
 IF public.moderation_session_allowed('00000000-0000-4000-8000-00000000d002','00000000-0000-4000-8000-00000000e002') IS DISTINCT FROM false THEN RAISE EXCEPTION 'deleted ban no longer blocks shared device'; END IF;
 IF public.moderation_session_allowed('00000000-0000-4000-8000-00000000d002','00000000-0000-4000-8000-00000000e003') IS DISTINCT FROM true THEN RAISE EXCEPTION 'clean deletion blocked unrelated device'; END IF;
 IF public.moderation_bind_device('00000000-0000-4000-8000-00000000d003','00000000-0000-4000-8000-00000000e005',repeat('a',64),false) IS DISTINCT FROM false THEN RAISE EXCEPTION 'deleted principal rebound'; END IF;
END $$;
-- Expiry and operator reversal are independent of a now-deleted Auth row.
UPDATE public.moderation_devices SET blocked_until=now()-interval '1 second' WHERE device_hash=repeat('a',64);
DO $$ BEGIN
 IF public.moderation_session_allowed('00000000-0000-4000-8000-00000000d002','00000000-0000-4000-8000-00000000e002') IS DISTINCT FROM true THEN RAISE EXCEPTION 'expired preserved ban still active'; END IF;
END $$;
ROLLBACK;
