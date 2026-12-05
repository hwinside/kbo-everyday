-- Preserve existing ACLs; domain conflicts must not trigger serialization retries.
CREATE OR REPLACE FUNCTION public.admin_moderate_content(p_type text, p_id bigint, p_hidden boolean, p_expected_hidden boolean, p_reason text)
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
  PERFORM pg_advisory_xact_lock(hashtext('report_blind:' || p_type || ':' || p_id::text));
  v_table := CASE p_type WHEN 'post' THEN 'posts' WHEN 'comment' THEN 'comments' ELSE 'chat_messages' END;
  EXECUTE format('SELECT to_jsonb(t) FROM public.%I t WHERE id=$1 FOR UPDATE',v_table) INTO v_row USING p_id;
  IF v_row IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE='P0002'; END IF;
  IF p_type='post' AND v_row->>'board_type' IN ('announcement','news') THEN
    RAISE EXCEPTION 'bridge_not_supported' USING ERRCODE='22023';
  END IF;
  v_hidden := CASE WHEN p_type='chat' THEN v_row->>'deleted_at' IS NOT NULL ELSE coalesce((v_row->>'is_hidden')::boolean,false) END;
  IF v_hidden IS DISTINCT FROM p_expected_hidden THEN RAISE EXCEPTION 'state_changed' USING ERRCODE='PT409'; END IF;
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
