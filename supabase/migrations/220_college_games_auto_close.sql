-- Past games still "scheduled" or "postponed" with no result from any source (542 in 2026 by 2026-12-21) are settled by
-- the close-stale-games job. One nothing settles is auto-closed rather than deleted: status 'cancelled' with
-- closed_reason "no result found, auto-closed <date>". The row stays, so the schedule sync does not insert the fixture
-- again, but it is off every schedule (the view below leaves it out), out of records (finals only) and out of the
-- sitemaps (finals and live games only).
ALTER TABLE college_games
  ADD COLUMN IF NOT EXISTS closed_reason text,
  ADD COLUMN IF NOT EXISTS closed_at timestamptz;

-- A result that turns up later re-opens the game; a schedule sync that still lists it as upcoming does not.
CREATE OR REPLACE FUNCTION college_games_auto_close_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.closed_reason IS NOT NULL AND (NEW.status IN ('final', 'live') OR NEW.home_score IS NOT NULL OR NEW.away_score IS NOT NULL) THEN
    NEW.closed_reason := NULL;
    NEW.closed_at := NULL;
  ELSIF OLD.closed_reason IS NOT NULL AND NEW.closed_reason IS NOT NULL AND OLD.status = 'cancelled' AND NEW.status IN ('scheduled', 'postponed') THEN
    NEW.status := 'cancelled';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS college_games_auto_close_guard ON college_games;
CREATE TRIGGER college_games_auto_close_guard BEFORE UPDATE ON college_games
  FOR EACH ROW EXECUTE FUNCTION college_games_auto_close_guard();

-- Schedules, match days, tournaments and referees read this view: auto-closed games are left out.
CREATE OR REPLACE VIEW college_v_schedule WITH (security_invoker = true) AS
 SELECT g.id,
    g.season,
    g.game_date,
    g.gender,
    g.division,
    g.status,
    g.home_program_id,
    COALESCE(hp.name, g.home_name) AS home_name,
    hs.seo AS home_seo,
    hs.logo_svg_url AS home_logo,
    g.away_program_id,
    COALESCE(ap.name, g.away_name) AS away_name,
    aws.seo AS away_seo,
    aws.logo_svg_url AS away_logo,
    g.home_score,
    g.away_score,
    g.overtime,
    g.shootout,
    g.neutral_site,
    g.conference_game,
    g.postseason,
    g.tournament,
    g.attendance,
    g.venue_name,
    g.venue_city,
    g.source_of_truth,
    g.ncaa_contest_id,
    g.forfeit,
    g.start_epoch,
    g.live_period,
    g.live_clock,
    g.live_updated_at,
    hp.short_name AS home_short_name,
    ap.short_name AS away_short_name,
    hps.conference_id AS home_conference_id,
    hc.name AS home_conference_name,
    hc.short_name AS home_conference_short,
    hps.division AS home_division,
    aps.conference_id AS away_conference_id,
    ac.name AS away_conference_name,
    ac.short_name AS away_conference_short,
    aps.division AS away_division,
    g.weather,
    g.weather_at,
    g.broadcast,
    g.watch_url,
    g.tournament_round,
    g.round_number,
    g.home_seed,
    g.away_seed,
    g.bracket_slot,
    g.shootout_winner,
    g.tournament_conference_id
   FROM college_games g
     LEFT JOIN college_programs hp ON hp.id = g.home_program_id
     LEFT JOIN college_schools hs ON hs.seo = hp.school_seo
     LEFT JOIN college_programs ap ON ap.id = g.away_program_id
     LEFT JOIN college_schools aws ON aws.seo = ap.school_seo
     LEFT JOIN college_program_seasons hps ON hps.program_id = g.home_program_id AND hps.season = g.season
     LEFT JOIN college_conferences hc ON hc.id = hps.conference_id
     LEFT JOIN college_program_seasons aps ON aps.program_id = g.away_program_id AND aps.season = g.season
     LEFT JOIN college_conferences ac ON ac.id = aps.conference_id
  WHERE g.closed_reason IS NULL;
