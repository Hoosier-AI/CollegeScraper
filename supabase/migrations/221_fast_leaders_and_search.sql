-- 2026-12-22 speed pass. Every filter on the college leaders (position, class year, conference, name) joined seven
-- tables over the season's ~14,000 players: 0.4-3.2 s. `college_leader_rows` is that view written down, one row per
-- player season; src/ui/queries.ts leaders() reads it through college_v_leader_rows. Refreshed by pg_cron: the latest
-- season every 10 minutes, every season once a night. Only rows that changed are written.
CREATE TABLE IF NOT EXISTS public.college_leader_rows (LIKE public.college_v_player_leaders);
ALTER TABLE public.college_leader_rows SET (fillfactor = 85);
ALTER TABLE public.college_leader_rows ADD PRIMARY KEY (player_season_id);
CREATE INDEX IF NOT EXISTS college_leader_rows_scope_idx ON public.college_leader_rows (season, gender, division);
CREATE INDEX IF NOT EXISTS college_leader_rows_player_idx ON public.college_leader_rows (player_id);
ALTER TABLE public.college_leader_rows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.college_leader_rows FROM anon, authenticated;
GRANT ALL ON public.college_leader_rows TO service_role;

CREATE INDEX IF NOT EXISTS college_players_suppressed_idx ON public.college_players (id) WHERE suppress;

-- A player under a takedown request is out at once, not at the next refresh.
CREATE OR REPLACE VIEW public.college_v_leader_rows WITH (security_invoker = true) AS
  SELECT r.* FROM public.college_leader_rows r
   WHERE NOT EXISTS (SELECT 1 FROM public.college_players p WHERE p.suppress AND p.id = r.player_id);
REVOKE ALL ON public.college_v_leader_rows FROM anon, authenticated;
GRANT SELECT ON public.college_v_leader_rows TO service_role;

-- p_season NULL: the latest season with players. computed_at moves on every aggregate run, so on its own it is not a change.
CREATE OR REPLACE FUNCTION public.college_refresh_leader_rows(p_season integer DEFAULT NULL)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' SET statement_timeout TO '5min'
AS $function$
DECLARE s integer := coalesce(p_season, (SELECT max(season) FROM college_program_seasons ps WHERE EXISTS (SELECT 1 FROM college_player_seasons x WHERE x.program_id = ps.program_id AND x.season = ps.season)));
        cols text; olds text; news text; sets text; n integer;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('college_refresh_leader_rows')) THEN RETURN 0; END IF;
  SELECT string_agg(format('%I', attname), ', ' ORDER BY attnum),
         string_agg(format('t.%I', attname), ', ' ORDER BY attnum) FILTER (WHERE attname <> 'computed_at'),
         string_agg(format('v.%I', attname), ', ' ORDER BY attnum) FILTER (WHERE attname <> 'computed_at'),
         string_agg(format('%I = excluded.%I', attname, attname), ', ' ORDER BY attnum) FILTER (WHERE attname <> 'player_season_id')
    INTO cols, olds, news, sets
    FROM pg_attribute WHERE attrelid = 'public.college_leader_rows'::regclass AND attnum > 0 AND NOT attisdropped;
  EXECUTE format('INSERT INTO college_leader_rows (%s) SELECT %s FROM college_v_player_leaders v LEFT JOIN college_leader_rows t ON t.player_season_id = v.player_season_id
                   WHERE v.season = $1 AND (t.player_season_id IS NULL OR ROW(%s) IS DISTINCT FROM ROW(%s))
                   ON CONFLICT (player_season_id) DO UPDATE SET %s',
                 cols, (SELECT string_agg('v.' || c, ', ') FROM unnest(string_to_array(cols, ', ')) c), olds, news, sets) USING s;
  GET DIAGNOSTICS n = ROW_COUNT;
  DELETE FROM college_leader_rows t WHERE t.season = s
     AND NOT EXISTS (SELECT 1 FROM college_player_season_stats st JOIN college_player_seasons ps ON ps.id = st.player_season_id WHERE st.player_season_id = t.player_season_id AND ps.season = s);
  RETURN n;
END $function$;
REVOKE ALL ON FUNCTION public.college_refresh_leader_rows(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.college_refresh_leader_rows(integer) TO service_role;

SELECT public.college_refresh_leader_rows(s) FROM (SELECT DISTINCT season AS s FROM public.college_program_seasons ORDER BY 1) x;

-- Team search cleaned the search text again for every school row (0.5 s, 3.8 s on a busy day): once now.
CREATE OR REPLACE FUNCTION public.college_search_programs(q text, p_gender text DEFAULT NULL::text, p_limit integer DEFAULT 20)
 RETURNS TABLE(program_id uuid, name text, gender text, school_seo text, logo_svg_url text, athletics_host text, similarity real)
 LANGUAGE sql STABLE SET search_path TO 'public'
AS $function$
  WITH k AS MATERIALIZED (SELECT public.college_search_key(q) AS k)
  SELECT p.id, p.name, p.gender, s.seo, s.logo_svg_url, s.athletics_host,
         (CASE WHEN lower(s.name) = k.k OR lower(regexp_replace(p.name, '\.', '', 'g')) = k.k OR upper(k.k) = ANY (s.aliases) THEN 1
               ELSE greatest(similarity(p.name, k.k), similarity(s.name, k.k), similarity(coalesce(s.long_name, ''), k.k)) END)::real AS sim
    FROM k, college_programs p JOIN college_schools s ON s.seo = p.school_seo
   WHERE (p_gender IS NULL OR p.gender = p_gender)
     AND (p.name ILIKE '%' || k.k || '%' OR s.name ILIKE '%' || k.k || '%' OR s.long_name ILIKE '%' || k.k || '%'
          OR upper(k.k) = ANY (s.aliases) OR p.name % k.k OR s.name % k.k OR s.long_name % k.k)
   ORDER BY sim DESC, length(s.name), p.name
   LIMIT least(greatest(p_limit, 1), 50);
$function$;

-- Pro search: a player whose name contains the words always ranks above one that is only similar, so when there are
-- enough of those the wide similarity scan over 675,000 names is skipped. Same results in the same order.
CREATE OR REPLACE FUNCTION public.pro_search(p_q text, p_limit integer DEFAULT 8, p_scope text DEFAULT NULL::text)
 RETURNS TABLE(kind text, id bigint, name text, slug text, sub text, logo text, score real)
 LANGUAGE plpgsql STABLE SET search_path TO 'public'
AS $function$
DECLARE t text := public.pro_fold(trim(p_q)); us integer[]; direct integer[]; pool integer[];
BEGIN
  us := ARRAY(SELECT DISTINCT lt.team_id FROM pro_league_teams lt JOIN pro_leagues l ON l.id = lt.league_id AND lt.season = l.current_season
               WHERE l.enabled AND pro_us_league(l.id, l.country));
  IF length(t) >= 3 THEN
    direct := ARRAY(SELECT p.id FROM pro_players p WHERE NOT p.noindex AND pro_fold(p.display_name) LIKE '%' || t || '%'
                     AND (pro_fold(p.display_name) % t OR pro_fold(p.display_name) LIKE t || '%'));
  END IF;
  IF coalesce(cardinality(direct), 0) >= p_limit THEN pool := direct;
  ELSE pool := ARRAY(SELECT p.id FROM pro_players p WHERE NOT p.noindex AND (pro_fold(p.display_name) % t OR pro_fold(p.display_name) LIKE t || '%'));
  END IF;
  RETURN QUERY
  (SELECT 'league'::text, l.id::bigint, l.name, l.slug, l.country, l.logo, similarity(pro_fold(l.name), t)
     FROM pro_leagues l WHERE l.enabled AND (p_scope IS NULL OR l.scope = p_scope) AND (pro_fold(l.name) % t OR pro_fold(l.name) LIKE '%' || t || '%')
     ORDER BY pro_fold(l.name) = t DESC, pro_us_league(l.id, l.country) DESC, l.priority, similarity(pro_fold(l.name), t) DESC LIMIT p_limit)
  UNION ALL
  (SELECT 'team', x.id::bigint, x.display_name, x.slug, x.country, x.logo, similarity(x.f, t)
     FROM (SELECT tm.*, pro_fold(tm.display_name) AS f FROM pro_teams tm WHERE (p_scope IS NULL OR tm.intl = (p_scope = 'intl'))
             AND (pro_fold(tm.display_name) % t OR pro_fold(tm.display_name) LIKE t || '%' OR pro_fold(tm.display_name) LIKE '% ' || t || '%') OFFSET 0) x
     ORDER BY x.f = t DESC, x.f LIKE '%' || t || '%' DESC, x.id = ANY (us) DESC,
       EXISTS (SELECT 1 FROM pro_league_teams lt WHERE lt.team_id = x.id) DESC, similarity(x.f, t) DESC LIMIT p_limit)
  UNION ALL
  (SELECT 'player', x.id::bigint, x.display_name, x.slug, x.nationality, x.photo, similarity(x.f, t)
     FROM (SELECT p.*, pro_fold(p.display_name) AS f FROM pro_players p WHERE p.id = ANY (pool) OFFSET 0) x
     ORDER BY x.f = t DESC, x.f LIKE '%' || t || '%' DESC, (x.minutes_recent > 0) DESC,
       (x.american OR coalesce(x.current_team_id = ANY (us), false)) DESC, similarity(x.f, t) DESC, x.minutes_recent DESC, x.id LIMIT p_limit);
END $function$;

SELECT cron.schedule('college-leader-rows', '*/10 * * * *', 'SELECT public.college_refresh_leader_rows()');
SELECT cron.schedule('college-leader-rows-all', '20 9 * * *', 'SELECT public.college_refresh_leader_rows(s) FROM (SELECT DISTINCT season AS s FROM public.college_program_seasons) x');
