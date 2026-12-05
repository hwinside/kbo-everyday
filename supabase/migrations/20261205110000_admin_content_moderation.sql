-- Service-role-only moderation. No production application without separate approval.
BEGIN;
CREATE TABLE public.content_moderation_state (
  target_type text NOT NULL CHECK (target_type IN ('post','comment','chat')),
  target_id bigint NOT NULL,
  hidden boolean NOT NULL,
  reason text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (target_type,target_id)
);
CREATE TABLE public.content_moderation_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  target_type text NOT NULL,
  target_id bigint NOT NULL,
  hidden boolean NOT NULL,
  reason text NOT NULL,
  actor text NOT NULL DEFAULT 'authenticated_admin',
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Only currently hidden messages retain original text. Restore/delete removes it.
CREATE TABLE public.moderated_chat_originals (
  message_id bigint PRIMARY KEY REFERENCES public.chat_messages(id) ON DELETE CASCADE,
  content text NOT NULL,
  hidden_at timestamptz NOT NULL
);
ALTER TABLE public.content_moderation_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.content_moderation_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.moderated_chat_originals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.content_moderation_state, public.content_moderation_log, public.moderated_chat_originals FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.content_moderation_state, public.content_moderation_log, public.moderated_chat_originals TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.content_moderation_log_id_seq TO service_role;

CREATE FUNCTION public.admin_moderate_content(p_type text, p_id bigint, p_hidden boolean, p_expected_hidden boolean, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_hidden boolean;
  v_row jsonb;
  v_table text;
  v_original public.moderated_chat_originals%ROWTYPE;
  v_time timestamptz := clock_timestamp();
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  IF p_type IS NULL OR p_type NOT IN ('post','comment','chat') OR p_id IS NULL OR p_id<=0 OR p_hidden IS NULL OR p_expected_hidden IS NULL
     OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE='22023';
  END IF;
  v_table := CASE p_type WHEN 'post' THEN 'posts' WHEN 'comment' THEN 'comments' ELSE 'chat_messages' END;
  EXECUTE format('SELECT to_jsonb(t) FROM public.%I t WHERE id=$1 FOR UPDATE',v_table) INTO v_row USING p_id;
  IF v_row IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE='P0002'; END IF;
  IF p_type='post' AND v_row->>'board_type' IN ('announcement','news') THEN
    RAISE EXCEPTION 'bridge_not_supported' USING ERRCODE='22023';
  END IF;
  v_hidden := CASE WHEN p_type='chat' THEN v_row->>'deleted_at' IS NOT NULL ELSE coalesce((v_row->>'is_hidden')::boolean,false) END;
  IF v_hidden IS DISTINCT FROM p_expected_hidden THEN RAISE EXCEPTION 'state_changed' USING ERRCODE='40001'; END IF;
  IF v_hidden = p_hidden THEN RETURN jsonb_build_object('hidden',v_hidden,'changed',false); END IF;
  IF p_type='chat' THEN
    IF p_hidden THEN
      INSERT INTO public.moderated_chat_originals(message_id,content,hidden_at) VALUES(p_id,v_row->>'content',v_time);
      UPDATE public.chat_messages SET content='삭제된 메시지입니다',deleted_at=v_time,deleted_by=NULL WHERE id=p_id;
    ELSE
      SELECT * INTO v_original FROM public.moderated_chat_originals WHERE message_id=p_id FOR UPDATE;
      IF NOT FOUND OR v_original.hidden_at IS DISTINCT FROM (v_row->>'deleted_at')::timestamptz
        OR v_row->>'content' IS DISTINCT FROM '삭제된 메시지입니다' OR v_row->>'deleted_by' IS NOT NULL THEN
        RAISE EXCEPTION 'not_restorable' USING ERRCODE='22023';
      END IF;
      UPDATE public.chat_messages SET content=v_original.content,deleted_at=NULL,deleted_by=NULL WHERE id=p_id;
      DELETE FROM public.moderated_chat_originals WHERE message_id=p_id;
    END IF;
  ELSE
    EXECUTE format('UPDATE public.%I SET is_hidden=$1 WHERE id=$2',v_table) USING p_hidden,p_id;
  END IF;
  INSERT INTO public.content_moderation_state(target_type,target_id,hidden,reason,updated_at)
  VALUES(p_type,p_id,p_hidden,btrim(p_reason),v_time)
  ON CONFLICT(target_type,target_id) DO UPDATE SET hidden=excluded.hidden,reason=excluded.reason,updated_at=excluded.updated_at;
  INSERT INTO public.content_moderation_log(target_type,target_id,hidden,reason,created_at) VALUES(p_type,p_id,p_hidden,btrim(p_reason),v_time);
  IF NOT p_hidden THEN
    UPDATE public.report_blind_notices SET notified_at=now(),claimed_at=NULL,last_error='moderation_restored'
    WHERE target_type=p_type AND target_id=p_id AND notified_at IS NULL;
  END IF;
  RETURN jsonb_build_object('hidden',p_hidden,'changed',true);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_moderate_content(text,bigint,boolean,boolean,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_moderate_content(text,bigint,boolean,boolean,text) TO service_role;

-- A writer may permanently delete their own admin-hidden message; never resurrect it.
CREATE OR REPLACE FUNCTION public.delete_own_chat_message(p_message_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_caller uuid := auth.uid(); v_row public.chat_messages%ROWTYPE;
BEGIN
  IF v_caller IS NULL THEN RAISE EXCEPTION 'not_authenticated' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_row FROM public.chat_messages WHERE id=p_message_id FOR UPDATE;
  IF NOT FOUND OR v_row.user_id IS DISTINCT FROM v_caller OR
    (v_row.deleted_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.moderated_chat_originals WHERE message_id=p_message_id)) THEN
    RAISE EXCEPTION 'not_owner_or_already_deleted' USING ERRCODE='42501';
  END IF;
  UPDATE public.chat_messages SET content='삭제된 메시지입니다',deleted_at=clock_timestamp(),deleted_by=v_caller WHERE id=p_message_id;
  DELETE FROM public.moderated_chat_originals WHERE message_id=p_message_id;
END;
$$;
REVOKE ALL ON FUNCTION public.delete_own_chat_message(bigint) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.delete_own_chat_message(bigint) TO authenticated;
-- Direct authenticated UPDATE must not undo moderation. Invoker context deliberately
-- permits existing SECURITY DEFINER report triggers and service-role admin writers.
CREATE FUNCTION public.guard_content_hidden_update()
RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  IF current_user IN ('anon','authenticated') AND NEW.is_hidden IS DISTINCT FROM OLD.is_hidden THEN
    RAISE EXCEPTION 'moderation_field_forbidden' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER posts_guard_hidden BEFORE UPDATE OF is_hidden ON public.posts FOR EACH ROW EXECUTE FUNCTION public.guard_content_hidden_update();
CREATE TRIGGER comments_guard_hidden BEFORE UPDATE OF is_hidden ON public.comments FOR EACH ROW EXECUTE FUNCTION public.guard_content_hidden_update();
COMMIT;
