-- Opt-in only: no change to the existing loader or completion function.
-- One source lock covers baseline validation, backup, staging and completion.
BEGIN;
CREATE TABLE IF NOT EXISTS public.genius_namu_backups (
  backup_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_key text NOT NULL,
  installed_generation bigint NOT NULL,
  installed_hash text NOT NULL,
  installed_token uuid NOT NULL,
  payload jsonb NOT NULL,
  checksum bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  restored_at timestamptz
);
ALTER TABLE public.genius_namu_backups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.genius_namu_backups FROM PUBLIC, anon, authenticated, service_role;

-- p_rows is the full ordered, previously verified snapshot, not a partial fetch.
CREATE OR REPLACE FUNCTION public.swap_namu_player(
  p_key text, p_base bigint, p_old_hash text, p_old_count integer,
  p_hash text, p_count integer, p_rows jsonb
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp SET timezone = 'UTC' AS $$
DECLARE
  s public.genius_rag_sources%ROWTYPE;
  saved jsonb;
  token uuid := gen_random_uuid();
  generation bigint;
  bid uuid;
  anchor public.genius_rag_chunks%ROWTYPE;
BEGIN
  IF p_key NOT IN ('namu:player:64340','namu:player:68242') THEN
    RAISE EXCEPTION 'outside pilot';
  END IF;
  SELECT * INTO STRICT s FROM public.genius_rag_sources WHERE source_key=p_key FOR UPDATE;
  IF (s.source_kind='namu_document' AND s.entity_type='player' AND s.ingestion_status='ready'
      AND p_key='namu:player:' || s.entity_id AND s.resolution_status='resolved' AND s.tombstoned_at IS NULL
      AND s.active_claim_generation=p_base AND s.content_hash=p_old_hash
      AND p_count>0 AND jsonb_array_length(p_rows)=p_count AND p_hash ~ '^[0-9a-f]{64}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'stale or invalid input';
  END IF;
  SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) INTO saved FROM public.genius_rag_chunks c
    WHERE c.source_key=p_key AND c.claim_generation=p_base;
  IF (p_old_count>0 AND jsonb_array_length(saved)=p_old_count) IS NOT TRUE
    OR (SELECT sum(length(r->>'content')) FROM jsonb_array_elements(p_rows) r)
       < 0.70 * (SELECT sum(length(r->>'content')) FROM jsonb_array_elements(saved) r)
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(saved) oldrow WHERE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_rows) newrow WHERE newrow->>'section_path'=oldrow->>'section_path'
      AND coalesce(newrow#>>'{metadata,documentCanonicalUrl}',s.canonical_url)=coalesce(oldrow#>>'{metadata,documentCanonicalUrl}',s.canonical_url))) THEN
    RAISE EXCEPTION 'incomplete snapshot';
  END IF;
  generation := s.claim_generation+1;
  saved := jsonb_build_object('source',to_jsonb(s),'rows',saved);
  INSERT INTO public.genius_namu_backups(source_key,installed_generation,installed_hash,installed_token,payload,checksum)
    VALUES(p_key,generation,p_hash,token,saved,sha256(convert_to(saved::text,'UTF8'))) RETURNING backup_id INTO bid;
  UPDATE public.genius_rag_sources SET ingestion_status='ingesting',claim_token=token,
    claim_generation=generation,lease_until=clock_timestamp()+interval '5 minutes' WHERE source_key=p_key;
  INSERT INTO public.genius_rag_chunks(source_key,source_kind,entity_type,entity_id,page_title,canonical_url,
    revision,section_path,chunk_index,content,document_content_hash,content_hash,source_grade,crawled_at,
    as_of,claim_token,claim_generation,embedding,metadata)
  SELECT p_key,s.source_kind,s.entity_type,s.entity_id,s.page_title,s.canonical_url,
    x.revision,x.section_path,x.chunk_index,x.content,x.document_content_hash,x.content_hash,s.source_grade,
    x.crawled_at,x.as_of,token,generation,x.embedding,x.metadata
  FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS item(row_data,idx),
    jsonb_populate_record(NULL::public.genius_rag_chunks,item.row_data) x
  WHERE x.chunk_index=item.idx-1 AND x.content_hash=encode(sha256(convert_to(x.content,'UTF8')),'hex')
    AND x.document_content_hash ~ '^[0-9a-f]{64}$';
  SELECT * INTO STRICT anchor FROM public.genius_rag_chunks WHERE source_key=p_key
    AND claim_generation=generation AND section_path=s.page_title ORDER BY chunk_index LIMIT 1;
  IF NOT public.complete_baseball_genius_rag_corpus_source(p_key,token,generation,anchor.revision,
      p_hash,anchor.crawled_at,anchor.crawled_at+interval '7 days',p_count) THEN
    RAISE EXCEPTION 'completion rejected';
  END IF;
  RETURN bid;
END;
$$;
REVOKE ALL ON FUNCTION public.swap_namu_player(text,bigint,text,integer,text,integer,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.swap_namu_player(text,bigint,text,integer,text,integer,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.restore_namu_player(p_backup uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp SET timezone = 'UTC' AS $$
DECLARE
  b public.genius_namu_backups%ROWTYPE;
  s public.genius_rag_sources%ROWTYPE;
  prior public.genius_rag_sources%ROWTYPE;
  original uuid;
  actual jsonb;
BEGIN
  SELECT * INTO STRICT b FROM public.genius_namu_backups WHERE backup_id=p_backup FOR UPDATE;
  SELECT * INTO STRICT s FROM public.genius_rag_sources WHERE source_key=b.source_key FOR UPDATE;
  IF b.restored_at IS NOT NULL OR s.ingestion_status<>'ready' OR s.tombstoned_at IS NOT NULL
     OR s.claim_generation<>b.installed_generation OR s.active_claim_generation<>b.installed_generation
     OR s.content_hash IS DISTINCT FROM b.installed_hash
     OR NOT EXISTS (SELECT 1 FROM public.genius_rag_chunks WHERE source_key=b.source_key
        AND claim_generation=b.installed_generation AND claim_token=b.installed_token) THEN
    RAISE EXCEPTION 'stale backup';
  END IF;
  IF b.checksum<>sha256(convert_to(b.payload::text,'UTF8')) THEN RAISE EXCEPTION 'damaged backup'; END IF;
  prior := jsonb_populate_record(NULL::public.genius_rag_sources,b.payload->'source');
  IF prior.identity_fingerprint IS DISTINCT FROM s.identity_fingerprint THEN RAISE EXCEPTION 'identity drift'; END IF;
  original := (b.payload#>>'{rows,0,claim_token}')::uuid;
  -- Replay the exact historical rows through the owner trigger. The temporary claim is never committed.
  UPDATE public.genius_rag_sources SET ingestion_status='ingesting',active_claim_generation=0,
    claim_generation=prior.active_claim_generation,claim_token=original,lease_until=clock_timestamp()+interval '5 minutes'
    WHERE source_key=b.source_key;
  INSERT INTO public.genius_rag_chunks(id,source_key,source_kind,entity_type,entity_id,page_title,canonical_url,
    revision,section_path,chunk_index,content,document_content_hash,content_hash,source_grade,crawled_at,
    as_of,claim_token,claim_generation,embedding,metadata,created_at) OVERRIDING SYSTEM VALUE
  SELECT id,source_key,source_kind,entity_type,entity_id,page_title,canonical_url,revision,section_path,
    chunk_index,content,document_content_hash,content_hash,source_grade,crawled_at,as_of,claim_token,
    claim_generation,embedding,metadata,created_at
  FROM jsonb_populate_recordset(NULL::public.genius_rag_chunks,b.payload->'rows');
  UPDATE public.genius_rag_sources SET ingestion_status='ready',active_claim_generation=prior.active_claim_generation,
    claim_generation=s.claim_generation,claim_token=NULL,lease_until=NULL,revision=prior.revision,
    content_hash=prior.content_hash,crawled_at=prior.crawled_at,ingested_at=prior.ingested_at,
    stale_after=prior.stale_after,metadata=prior.metadata,updated_at=now() WHERE source_key=b.source_key;
  DELETE FROM public.genius_rag_chunks WHERE source_key=b.source_key AND claim_generation=b.installed_generation;
  SELECT jsonb_agg(to_jsonb(c) ORDER BY id) INTO actual FROM public.genius_rag_chunks c
    WHERE source_key=b.source_key AND claim_generation=prior.active_claim_generation;
  IF actual IS DISTINCT FROM b.payload->'rows' THEN RAISE EXCEPTION 'restore mismatch'; END IF;
  UPDATE public.genius_namu_backups SET restored_at=clock_timestamp() WHERE backup_id=p_backup;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.restore_namu_player(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.restore_namu_player(uuid) TO service_role;
COMMIT;
