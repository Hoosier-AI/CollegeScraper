-- US pro playoffs (2026-12): each team's chances of reaching each round and of winning it all, from the
-- pro-playoff-sims job (src/jobs/proPlayoffSims.ts: Monte Carlo over the real bracket with Plaibook Elo). One row per
-- team of the bracket's first round, replaced on every run while the playoffs are on. Read by /api/pro/playoffs.
--   rounds  chances (0..1) of reaching each label in `labels`, the last being the title
--   alive   still in it after the games played
CREATE TABLE IF NOT EXISTS public.pro_playoff_odds (
  league_id integer NOT NULL,
  season integer NOT NULL,
  team_id integer NOT NULL,
  conference text,
  seed smallint,
  alive boolean NOT NULL DEFAULT true,
  rounds jsonb NOT NULL DEFAULT '[]'::jsonb,
  labels jsonb NOT NULL DEFAULT '[]'::jsonb,
  sims integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (league_id, season, team_id)
);
ALTER TABLE public.pro_playoff_odds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pro_playoff_odds FROM anon, authenticated;
