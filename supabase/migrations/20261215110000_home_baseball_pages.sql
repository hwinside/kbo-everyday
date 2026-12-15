-- Opt-in only. Keep mixed feeds unchanged for old clients. Daily posts cannot carry a team tag.
begin;
create function public.home_baseball_latest_posts(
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
    (select t.* from public.home_team_latest_posts(p_team_slug,p_limit,p_other_kbo_ids,p_blocked,p_before_created_at,p_before_id) t
      where p_team_slug is not null and not t.is_daily)
    union all
    (select p.* from public.posts p
      where p.is_hidden is not true and p.board_type in ('team','player','free','poll')
        and p_team_slug is null and not p.is_daily
        and not (p.author_id = any(coalesce(p_blocked,'{}')))
        and ((p_before_created_at is null and p_before_id is null) or (p.created_at,p.id)<(p_before_created_at,p_before_id))
      order by p.created_at desc,p.id desc limit least(greatest(coalesce(p_limit,0),0),100))
  ) mixed order by mixed.created_at desc,mixed.id desc
  limit least(greatest(coalesce(p_limit,0),0),100);
$$;
revoke all on function public.home_baseball_latest_posts(text,integer,text[],uuid[],timestamptz,bigint) from public;
grant execute on function public.home_baseball_latest_posts(text,integer,text[],uuid[],timestamptz,bigint) to anon,authenticated;

create function public.home_baseball_popular_posts(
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
set search_path = pg_catalog, public, pg_temp
as $$
  select p.*
  from public.posts p
  where not p.is_daily
    and p.created_at >= p_since
    and p.is_hidden is not true
    and not (p.id = any (coalesce(p_exclude, '{}')))
    and not (p.author_id = any (coalesce(p_blocked, '{}')))
    and (
      (p_team_slug is null and p.board_type in ('team', 'player', 'free', 'poll'))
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

revoke all on function public.home_baseball_popular_posts(timestamptz, integer, text, text[], uuid[], bigint[]) from public;
grant execute on function public.home_baseball_popular_posts(timestamptz, integer, text, text[], uuid[], bigint[])
  to anon, authenticated;
commit;