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
 ('00000000-0000-4000-8000-00000000e003','00000000-0000-4000-8000-00000000d002');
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
 IF public.moderation_session_allowed('00000000-0000-4000-8000-00000000d002','00000000-0000-4000-8000-00000000e099') THEN RAISE EXCEPTION 'unbound session allowed'; END IF;
END $$;
ROLLBACK;
