// pro-playoff-sims: each US pro playoff that is on (src/pro/playoffCalendar.ts) played out thousands of times from
// where it stands (src/pro/playoffSim.ts) with Plaibook Elo, written to pro_playoff_odds (migration 216): every team's
// chance of reaching each round and of the title. Pure computation from games and ratings we hold: no requests.
import { registerJob, type JobContext } from './runner.js';
import { kvGet, selectIn, upsertChunked } from '../db/client.js';
import { PRO_DRAW_KEY, type DrawModel } from '../sources/intl/elo.js';
import { PLAYOFF_FORMATS, oddsLabels, formatOf, type PlayoffFormat } from '../pro/playoffFormats.js';
import { seasonKnockout } from '../pro/bracketData.js';
import { proPlayoffCalendar } from '../pro/playoffCalendar.js';
import { simulatePlayoffs } from '../pro/playoffSim.js';
import { forgetMemo } from '../pro/memo.js';

const DEFAULT_DRAW: DrawModel = [0.27, 0.26, 0.24, 0.22, 0.2, 0.17, 0.14, 0.11, 0.08, 0.05];

/** One competition's run: null when its playoffs are not on (or have no bracket yet). */
export async function simulateFormat(ctx: JobContext, f: PlayoffFormat, sims: number, force = false): Promise<number | null> {
  const { data: l } = await ctx.db.from('pro_leagues').select('current_season').eq('id', f.league).maybeSingle();
  const season = (l as { current_season: number | null } | null)?.current_season;
  if (season == null) return null;
  const { fixtures, knockout, seeds } = await seasonKnockout(ctx.db, f.league, season, f);
  const cal = proPlayoffCalendar({ format: f, season, current: true, fixtures, knockout });
  if ((!cal.promote && !force) || !knockout.bracket) { ctx.note(`${f.key}`, `not on (${cal.phase})`); return null; }
  const b = knockout.bracket;
  const ids = [...new Set(b.rounds[0]!.games.flatMap((g) => [g?.home?.id, g?.away?.id]).filter(Boolean))] as string[];
  const [elo, model] = await Promise.all([
    selectIn<{ team_id: number; rating: number }>(ctx.db, 'pro_elo', 'team_id,rating', 'team_id', ids.map(Number)),
    kvGet<DrawModel>(ctx.db, PRO_DRAW_KEY(f.gender)),
  ]);
  const ratings = new Map(elo.map((r) => [String(r.team_id), Number(r.rating)]));
  // Best of, per bracket round (the first round is the bracket's size).
  const bestOf = b.rounds.map((_, i) => f.bestOf[f.bracketSize / 2 ** i] ?? null);
  const res = simulatePlayoffs(b, ratings, { bestOf, sims, model: model ?? DEFAULT_DRAW });
  const at = new Date().toISOString();
  const labels = oddsLabels(f);
  const rows = [...res.reach.entries()].map(([id, reach]) => ({
    league_id: f.league, season, team_id: Number(id),
    conference: f.conferences ? seeds?.get(Number(id))?.group ?? null : null,
    seed: seeds?.get(Number(id))?.seed ?? null,
    alive: res.alive.get(id) ?? true,
    rounds: reach.map((x) => Math.round(x * 10000) / 10000), labels, sims: res.sims, updated_at: at,
  }));
  await upsertChunked(ctx.db, 'pro_playoff_odds', rows, { onConflict: 'league_id,season,team_id' });
  // Teams no longer in the bracket's first round (a stale row from a wrong read) go.
  await ctx.db.from('pro_playoff_odds').delete().eq('league_id', f.league).eq('season', season).lt('updated_at', at);
  ctx.inc(`${f.key}_teams`, rows.length);
  const top = [...rows].sort((a, b) => b.rounds[b.rounds.length - 1]! - a.rounds[a.rounds.length - 1]!)[0];
  if (top) ctx.note(`${f.key}_favourite`, `${top.team_id} ${Math.round(top.rounds[top.rounds.length - 1]! * 100)}%`);
  return rows.length;
}

/** params: { league?: 'mls' | 'nwsl', sims?: number, force?: boolean (run even when the playoffs are not on) } */
export async function proPlayoffSims(ctx: JobContext): Promise<void> {
  const sims = Math.min(100_000, Math.max(500, Number(ctx.params.sims) || 20_000));
  const only = formatOf(ctx.params.league as string | undefined);
  for (const f of only ? [only] : Object.values(PLAYOFF_FORMATS)) await simulateFormat(ctx, f, sims, ctx.params.force === true);
  forgetMemo('pro-playoffs');
}

registerJob('pro-playoff-sims', proPlayoffSims);
