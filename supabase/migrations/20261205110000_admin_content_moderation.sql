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
  PERFORM pg_advisory_xact_lock(hashtext('report_blind:' || p_type || ':' || p_id::text));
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
-- 운영자가 복구한 대상은 다시 자동 숨김하지 않는다. 신고 접수와 수동 재검토는 유지.
CREATE OR REPLACE FUNCTION auto_blind_on_report()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count   INT;
  v_author  UUID;
  v_blinded BOOLEAN := false;
  -- 시스템(크보팬 운영팀) 계정 — chat_messages.deleted_by(→profiles) 귀속용 안정 상수
  c_system  UUID := '7b58d68e-e212-40aa-a96d-5018cb82cc81';
BEGIN
  -- ① 동일 대상에 대한 동시 신고 트리거를 직렬화한다(race-free count).
  --    advisory xact lock 은 커밋 시 자동 해제 → 뒤 트랜잭션이 앞 트랜잭션의 "커밋된"
  --    신고까지 정확히 세게 된다. lock 없으면 동시 3건이 서로를 못 봐서 임계값을 놓친다.
  PERFORM pg_advisory_xact_lock(
    hashtext('report_blind:' || NEW.target_type || ':' || NEW.target_id::text)
  );

  -- ③ "서로 다른 직접 신고자 수"만 센다. 차단 시 자동 생성되는 신고(reason='block')는
  --    오제재 방지를 위해 제외. reports UNIQUE(reporter_id,target_type,target_id) 이므로
  --    행 수 = 서로 다른 신고자 수.
  SELECT count(*) INTO v_count
    FROM reports
   WHERE target_type = NEW.target_type
     AND target_id   = NEW.target_id
     AND reason <> 'block'
     AND NOT EXISTS (SELECT 1 FROM public.content_moderation_state s WHERE s.target_type=NEW.target_type AND s.target_id=NEW.target_id AND NOT s.hidden);

  IF NEW.target_type = 'post' THEN
    -- report_count 는 표시용 누적 카운터(기존 유지). 숨김 판정은 직접 신고자 수 기준.
    UPDATE posts SET report_count = report_count + 1 WHERE id = NEW.target_id;
    IF v_count >= 3 THEN
      UPDATE posts SET is_hidden = true
        WHERE id = NEW.target_id AND is_hidden = false
        RETURNING author_id INTO v_author;
      IF FOUND THEN v_blinded := true; END IF;
    END IF;

  ELSIF NEW.target_type = 'comment' THEN
    UPDATE comments SET report_count = report_count + 1 WHERE id = NEW.target_id;
    IF v_count >= 3 THEN
      UPDATE comments SET is_hidden = true
        WHERE id = NEW.target_id AND is_hidden = false
        RETURNING author_id INTO v_author;
      IF FOUND THEN v_blinded := true; END IF;
    END IF;

  ELSIF NEW.target_type = 'chat' THEN
    IF v_count >= 3 THEN
      UPDATE chat_messages
         SET content    = '삭제된 메시지입니다',
             deleted_at = now(),
             deleted_by = c_system
       WHERE id = NEW.target_id AND deleted_at IS NULL
       RETURNING user_id INTO v_author;
      IF FOUND THEN v_blinded := true; END IF;
    END IF;
  END IF;

  -- 전환 성공 시에만 outbox 적재(멱등: 대상당 1건). 같은 트랜잭션이라 블라인드와 원자적.
  IF v_blinded THEN
    INSERT INTO report_blind_notices (target_type, target_id, author_id)
    VALUES (NEW.target_type, NEW.target_id, v_author)
    ON CONFLICT (target_type, target_id) DO NOTHING;
  END IF;

  RETURN NEW;
END;
$$;
COMMIT;
