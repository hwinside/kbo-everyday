-- Apply before deploying the two board clients. Existing general rows are baseball.
begin;
set local lock_timeout = '3s';
alter table public.posts add column is_daily boolean not null default false;
-- Only the previous client’s explicit label migrates; never infer from an empty team list.
update public.posts set is_daily=true, board_type='free', board_id='daily',
  team_tags='[]'::jsonb, player_tags='[]'::jsonb,
  content=regexp_replace(content, '^(#자유이야기([[:space:]]+|$))+', '')
where board_type in ('free','team','player')
  and (board_type <> 'free' or coalesce(team_tags,'[]'::jsonb)='[]'::jsonb)
  and content ~ '^#자유이야기([[:space:]]|$)';
create index posts_daily_feed on public.posts(id desc) where is_daily;
create index posts_daily_latest on public.posts(created_at desc,id desc) where is_daily and is_hidden is not true;

CREATE OR REPLACE FUNCTION public.posts_require_team_scope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_tags      jsonb;
  v_canonical int;
BEGIN
  -- New posts never derive their board from user-provided prose.
  NEW.is_daily := coalesce((NEW.board_type='free' and NEW.board_id='daily') or
    (NEW.board_type='poll' and NEW.board_id='poll' and current_setting('kbo.poll_write',true)='1'
      and NEW.team_tags='[{"board":"daily"}]'::jsonb and NEW.player_tags='[]'::jsonb),false);
  IF NEW.is_daily THEN
    NEW.team_tags := '[]'::jsonb;
    NEW.player_tags := '[]'::jsonb;
    RETURN NEW;
  END IF;
  -- jsonb 배열 / text[] 양쪽 스키마를 모두 견디게 jsonb 로 정규화한다.
  v_tags := to_jsonb(NEW.team_tags);
  IF v_tags IS NULL OR jsonb_typeof(v_tags) <> 'array' THEN
    RAISE EXCEPTION 'post requires at least one canonical KBO team tag (public scope)'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT count(*) INTO v_canonical
  FROM jsonb_array_elements_text(v_tags) AS t(slug)
  WHERE t.slug IN (
    'lg', 'doosan', 'kt', 'ssg', 'nc', 'kia', 'lotte', 'samsung', 'hanwha', 'kiwoom'
  );

  IF v_canonical = 0 THEN
    RAISE EXCEPTION 'post requires at least one canonical KBO team tag (public scope)'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;


create function public.keep_community_board() returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  if new.is_daily is distinct from old.is_daily or (old.is_daily and
    (new.team_tags is distinct from old.team_tags or new.player_tags is distinct from old.player_tags)) then
    raise exception 'post board is immutable' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function public.keep_community_board() from public,anon,authenticated;
create trigger keep_community_board before update of is_daily,team_tags,player_tags on public.posts
  for each row execute function public.keep_community_board();

create or replace function public.search_posts(
  q text,
  before_id bigint default null,
  page_size int default 20
)
returns setof public.posts
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  raw text := btrim(coalesce(q, ''));
  pat text;
begin
  -- 길이 가드: 1자(트리그램 미형성·전수 탐색)·51자 이상은 빈 결과. 에러가 아니라 빈 집합이어야
  -- 클라이언트가 "검색 결과 없음"으로 자연 처리된다.
  if char_length(raw) < 2 or char_length(raw) > 50 then
    return;
  end if;

  -- LIKE 메타문자 이스케이프(유일 지점). 역슬래시를 먼저 처리해야 뒤에서 넣는 이스케이프 문자가 다시 이스케이프되지 않는다.
  pat := '%' || replace(replace(replace(raw, '\', '\\'), '%', '\%'), '_', '\_') || '%';

  return query
    select p.*
    from public.posts p
    where not p.is_daily and p.is_hidden is not true
      and p.board_type in ('team', 'player', 'free', 'poll')
      and (p.title ilike pat escape '\' or p.content ilike pat escape '\')
      and (before_id is null or p.id < before_id)
    order by p.id desc
    limit least(greatest(coalesce(page_size, 20), 1), 50);
end;
$$;

comment on function public.search_posts(text, bigint, int) is
  '야구 게시판 제목·본문 부분일치 검색. 길이 가드·LIKE 이스케이프는 이 함수가 유일 지점. id desc 키셋, limit ≤ 50.';

grant execute on function public.search_posts(text, bigint, int) to anon, authenticated;
-- Keep the indexed team RPC and its ACL intact. Merge both streams before LIMIT.
create function public.home_board_latest_posts(
  p_team_slug text,
  p_limit integer,
  p_other_kbo_ids text[] default '{}',
  p_blocked uuid[] default '{}',
  p_before_created_at timestamptz default null,
  p_before_id bigint default null
)
returns setof public.posts
language sql
stable
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
  select mixed.* from (
    (select t.* from public.home_team_latest_posts(p_team_slug,100,p_other_kbo_ids,p_blocked,p_before_created_at,p_before_id) t
      where p_team_slug is not null and not t.is_daily)
    union all
    (select p.* from public.posts p
      where p.is_hidden is not true and p.board_type in ('team','player','free','poll')
        and (p_team_slug is null or p.is_daily)
        and not (p.author_id = any(coalesce(p_blocked,'{}')))
        and ((p_before_created_at is null and p_before_id is null) or (p.created_at,p.id)<(p_before_created_at,p_before_id))
      order by p.created_at desc,p.id desc limit 100)
  ) mixed order by mixed.created_at desc,mixed.id desc
  limit least(greatest(coalesce(p_limit,0),0),100);
$$;
revoke all on function public.home_board_latest_posts(text,integer,text[],uuid[],timestamptz,bigint) from public;
grant execute on function public.home_board_latest_posts(text,integer,text[],uuid[],timestamptz,bigint) to anon,authenticated;
-- Scoped to this call, restored automatically on return, including exceptions.
-- Keep create_poll's transaction, poll/poll pair, validations and edit lock intact.
create function public.create_daily_poll(p_author_id uuid, p_title text, p_content text,
  p_allow_multiple boolean, p_closes_at timestamptz, p_options jsonb)
returns bigint language sql volatile security invoker
set search_path=pg_catalog,public,pg_temp
as $$
  -- The service-only wrapper passes a typed marker, never a user slug. The INSERT
  -- trigger consumes it before storage. No custom function setting is required.
  select public.create_poll(p_author_id,p_title,p_content,p_allow_multiple,p_closes_at,p_options,'[{"board":"daily"}]'::jsonb,'[]'::jsonb);
$$;
revoke all on function public.create_daily_poll(uuid,text,text,boolean,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.create_daily_poll(uuid,text,text,boolean,timestamptz,jsonb) to service_role;

create or replace function public.home_popular_posts(
  p_since timestamptz,
  p_limit integer,
  p_team_slug text default null,
  p_other_kbo_ids text[] default '{}',
  p_blocked uuid[] default '{}',
  p_exclude bigint[] default '{}'
)
returns setof public.posts
language sql
stable
security invoker
set search_path = public
as $$
  select p.*
  from public.posts p
  where p.created_at >= p_since
    and p.is_hidden is not true
    and not (p.id = any (coalesce(p_exclude, '{}')))
    and not (p.author_id = any (coalesce(p_blocked, '{}')))
    and (
      ((p_team_slug is null or p.is_daily) and p.board_type in ('team', 'player', 'free', 'poll'))
      or (
        p_team_slug is not null
        and p.team_tags = jsonb_build_array(p_team_slug)
        and not exists (
          select 1
          from jsonb_array_elements_text(coalesce(p.player_tags, '[]'::jsonb)) as t(tag)
          where split_part(t.tag, ':', 1) = any (coalesce(p_other_kbo_ids, '{}'))
        )
      )
    )
  order by p.popularity desc, p.id desc
  limit least(greatest(coalesce(p_limit, 0), 0), 100);
$$;

grant execute on function public.home_popular_posts(timestamptz, integer, text, text[], uuid[], bigint[])
  to anon, authenticated;
commit;
