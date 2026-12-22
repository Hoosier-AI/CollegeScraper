-- Two letters start up to 10,000 names, and reading them all took 5 s from a cold disk. The 200 best known of them
-- (Americans first, then minutes played) come straight from this index and are ranked as before.
-- CONCURRENTLY: run the index on its own, outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS pro_players_two_letters_idx ON public.pro_players
  (left(public.pro_fold(display_name), 2), american DESC, minutes_recent DESC) WHERE NOT noindex AND minutes_recent > 0;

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
  IF length(t) < 3 THEN
    pool := ARRAY(SELECT p.id FROM pro_players p WHERE NOT p.noindex AND p.minutes_recent > 0 AND left(pro_fold(p.display_name), 2) = t
                   ORDER BY p.american DESC, p.minutes_recent DESC LIMIT 200);
  ELSIF coalesce(cardinality(direct), 0) >= p_limit THEN pool := direct;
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
