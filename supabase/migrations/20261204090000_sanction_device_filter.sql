-- Deploy schema before app code. Enforcement starts DISABLED; activate only
-- after exact-SHA review, deployment and dedicated-account QA. No history import.
BEGIN;
CREATE TABLE public.moderation_device_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false
);
INSERT INTO public.moderation_device_config DEFAULT VALUES;
CREATE TABLE public.moderation_devices (
  device_hash text PRIMARY KEY CHECK (device_hash ~ '^[a-f0-9]{64}$'),
  blocked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.moderation_device_accounts (
  device_hash text NOT NULL REFERENCES public.moderation_devices ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users ON DELETE CASCADE,
  PRIMARY KEY(device_hash, user_id)
);
CREATE TABLE public.moderation_device_sessions (
  session_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users ON DELETE CASCADE,
  device_hash text NOT NULL REFERENCES public.moderation_devices,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX moderation_device_sessions_user ON public.moderation_device_sessions(user_id);
ALTER TABLE public.moderation_device_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.moderation_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.moderation_device_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.moderation_device_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.moderation_device_config, public.moderation_devices,
 public.moderation_device_accounts, public.moderation_device_sessions FROM anon, authenticated;
GRANT ALL ON public.moderation_device_config, public.moderation_devices,
 public.moderation_device_accounts, public.moderation_device_sessions TO service_role;

-- Preserve only the remaining device restriction before Auth cascades erase
-- account links. Live accounts still use live bans, so ordinary unban is immediate.
-- No deleted account UUID or content is retained by this trigger.
CREATE FUNCTION public.moderation_preserve_deleted_ban()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF OLD.banned_until > now() THEN
    -- Stable lock order for accounts sharing multiple devices.
    PERFORM 1 FROM public.moderation_devices d
      JOIN public.moderation_device_accounts a USING (device_hash)
      WHERE a.user_id=OLD.id ORDER BY d.device_hash FOR UPDATE OF d;
    UPDATE public.moderation_devices d
      SET blocked_until=greatest(d.blocked_until, OLD.banned_until)
      FROM public.moderation_device_accounts a
      WHERE a.user_id=OLD.id AND a.device_hash=d.device_hash;
  END IF;
  RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.moderation_preserve_deleted_ban() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER moderation_preserve_deleted_ban BEFORE DELETE ON auth.users
 FOR EACH ROW EXECUTE FUNCTION public.moderation_preserve_deleted_ban();

CREATE FUNCTION public.moderation_session_allowed(p_user uuid, p_session uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_device text;
BEGIN
  -- Externally callable only by service role. End-user triggers can only
  -- check their own signed principal, never arbitrary users or sessions.
  IF auth.role() IS DISTINCT FROM 'service_role' AND
    (p_user IS DISTINCT FROM auth.uid() OR p_session::text IS DISTINCT FROM auth.jwt()->>'session_id') THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.moderation_device_config WHERE enabled) THEN RETURN true; END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id=p_user AND (banned_until IS NULL OR banned_until <= now())) THEN RETURN false; END IF;
  SELECT device_hash INTO v_device FROM public.moderation_device_sessions
    WHERE session_id=p_session AND user_id=p_user;
  IF v_device IS NULL THEN RETURN NULL; END IF;
  RETURN NOT EXISTS (
    SELECT 1 FROM public.moderation_devices WHERE device_hash=v_device AND blocked_until > now()
  ) AND NOT EXISTS (
    SELECT 1 FROM public.moderation_device_accounts a JOIN auth.users u ON u.id=a.user_id
    WHERE a.device_hash=v_device AND u.banned_until > now()
  );
END $$;
REVOKE ALL ON FUNCTION public.moderation_session_allowed(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.moderation_session_allowed(uuid,uuid) TO service_role;

CREATE FUNCTION public.moderation_bind_device(p_user uuid, p_session uuid, p_device text, p_create boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_bound text;
BEGIN
  -- Serialize enrollment with ban changes/deletion before taking device locks.
  -- A deletion cannot miss a concurrently created account/device link.
  PERFORM 1 FROM auth.users WHERE id=p_user FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.sessions WHERE id=p_session AND user_id=p_user) THEN RETURN false; END IF;
  IF p_device IS NULL OR p_device !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
  -- A retained opaque cookie recreates the SAME identity, never rotates it.
  -- Device/account evidence must not be deleted while a sanction is active.
  INSERT INTO public.moderation_devices(device_hash) VALUES(p_device) ON CONFLICT DO NOTHING;
  PERFORM 1 FROM public.moderation_devices WHERE device_hash=p_device FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.moderation_device_sessions(session_id,user_id,device_hash)
    VALUES(p_session,p_user,p_device) ON CONFLICT DO NOTHING;
  SELECT device_hash INTO v_bound FROM public.moderation_device_sessions WHERE session_id=p_session AND user_id=p_user;
  -- A signed auth session cannot be rebound by clearing/changing the cookie.
  IF v_bound IS DISTINCT FROM p_device THEN RETURN false; END IF;
  INSERT INTO public.moderation_device_accounts VALUES(p_device,p_user) ON CONFLICT DO NOTHING;
  RETURN public.moderation_session_allowed(p_user,p_session);
END $$;
REVOKE ALL ON FUNCTION public.moderation_bind_device(uuid,uuid,text,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.moderation_bind_device(uuid,uuid,text,boolean) TO service_role;

-- Triggers cover direct REST AND SECURITY DEFINER RPCs (RLS alone does not).
-- Service-role routes must verify the session before entering the privileged
-- mutation. Reject banned self-writes, including old JWTs, without blocking
-- moderation performed by service role or another principal (e.g. report triggers).
CREATE FUNCTION public.moderation_guard_community_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_actor uuid; v_session uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.moderation_device_config WHERE enabled) THEN RETURN NEW; END IF;
  v_actor := (to_jsonb(NEW)->>(CASE WHEN TG_TABLE_NAME='profiles' THEN 'id'
    WHEN TG_TABLE_NAME='reports' THEN 'reporter_id' WHEN TG_TABLE_NAME='chat_messages' THEN 'user_id' ELSE 'author_id' END))::uuid;
  -- This guard does not grant UPDATE permission: existing RLS/RPC authorization
  -- still owns maintenance and third-party moderation writes.
  IF TG_OP = 'UPDATE' AND auth.uid() IS DISTINCT FROM v_actor THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id=v_actor AND banned_until > now()) THEN
    RAISE EXCEPTION 'community_access_denied' USING ERRCODE='42501';
  END IF;
  IF auth.role() = 'authenticated' THEN
    v_session := (auth.jwt()->>'session_id')::uuid;
    IF public.moderation_session_allowed(auth.uid(),v_session) IS NULL THEN
      RAISE EXCEPTION 'device_enrollment_required' USING ERRCODE='42501';
    END IF;
    IF public.moderation_session_allowed(auth.uid(),v_session) IS NOT TRUE THEN
      RAISE EXCEPTION 'community_access_denied' USING ERRCODE='42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.moderation_guard_community_write() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER moderation_posts_write BEFORE INSERT OR UPDATE OF title,content,author_id,image_urls,video_urls,board_type,board_id ON public.posts
 FOR EACH ROW EXECUTE FUNCTION public.moderation_guard_community_write();
CREATE TRIGGER moderation_comments_write BEFORE INSERT OR UPDATE OF content,author_id ON public.comments
 FOR EACH ROW EXECUTE FUNCTION public.moderation_guard_community_write();
CREATE TRIGGER moderation_reports_write BEFORE INSERT ON public.reports
 FOR EACH ROW EXECUTE FUNCTION public.moderation_guard_community_write();
CREATE TRIGGER moderation_profiles_write BEFORE INSERT OR UPDATE OF nickname,team_id ON public.profiles
 FOR EACH ROW EXECUTE FUNCTION public.moderation_guard_community_write();
CREATE TRIGGER moderation_chat_write BEFORE INSERT OR UPDATE OF content,user_id ON public.chat_messages
 FOR EACH ROW EXECUTE FUNCTION public.moderation_guard_community_write();
COMMIT;
