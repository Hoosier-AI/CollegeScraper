// The knockout stage of one competition season (src/pro/bracket.ts) read from the database: every fixture of the
// season, not the latest 30 the competition page carries. Pro cups and international tournaments share pro_fixtures,
// so one read serves both; the match links follow the competition's scope.
import type { Db } from '../db/client.js';
import { selectAll } from '../db/client.js';
import { cupKnockout, roundRank, type CupFixture, type CupKnockout, type KnockoutOptions } from './bracket.js';
import { formatForLeague, type PlayoffFormat } from './playoffFormats.js';

// The columns the bracket needs (a subset of FIXTURE_SELECT in queries.ts: no league, venue or half-time columns).
const TEAM = 'id,display_name,slug,logo';
const BRACKET_SELECT = `id,slug,kickoff,status,status_short,round,home_goals,away_goals,et_home,et_away,pen_home,pen_away,winner,
home:pro_teams!pro_fixtures_home_team_id_fkey(${TEAM}),
away:pro_teams!pro_fixtures_away_team_id_fkey(${TEAM})`;

export interface LeagueBracket extends CupKnockout { season: number; has_groups: boolean }

export const toFixture = (r: any): CupFixture => ({
  id: Number(r.id), slug: r.slug, kickoff: r.kickoff, status: r.status, status_short: r.status_short ?? null, round: r.round ?? null,
  home: { id: r.home?.id ?? null, name: r.home?.display_name ?? null, logo: r.home?.logo ?? null, score: r.home_goals ?? null, slug: r.home?.slug ?? null },
  away: { id: r.away?.id ?? null, name: r.away?.display_name ?? null, logo: r.away?.logo ?? null, score: r.away_goals ?? null, slug: r.away?.slug ?? null },
  et: [r.et_home ?? null, r.et_away ?? null], pen: [r.pen_home ?? null, r.pen_away ?? null], winner: r.winner ?? null,
});

/** A season's fixtures and tables, and its knockout stage drawn with the competition's playoff format (round names,
 *  series, seeds from the tables) where it has one. Shared by the bracket route and the playoffs page. */
export async function seasonKnockout(db: Db, league: number, season: number, format: PlayoffFormat | null = formatForLeague(league), scope: string | null = null) {
  const [rows, tables] = await Promise.all([
    selectAll<any>(db, 'pro_fixtures', BRACKET_SELECT, (q) => q.eq('league_id', league).eq('season', season)),
    selectAll<{ group_name: string | null; rank: number | null; team_id: number }>(db, 'pro_standings', 'group_name,rank,team_id', (q) => q.eq('league_id', league).eq('season', season)),
  ]);
  const fixtures = rows.map(toFixture);
  const opts: KnockoutOptions = {};
  if (format) {
    opts.labels = format.labels; opts.bestOf = format.bestOf;
    const seeds = new Map<number, { seed: number; group: string }>();
    for (const t of tables) if (t.rank != null) seeds.set(t.team_id, { seed: t.rank, group: format.conferences ? t.group_name ?? '' : '' });
    // Seeds only where each team sits in one table (a league that also keeps an overall table would muddle them).
    if (seeds.size === new Set(tables.map((t) => t.team_id)).size) opts.seeds = seeds;
  }
  const knockout = cupKnockout(fixtures, (m) => `${scope === 'intl' ? '/intl' : '/pro'}/matches/${m}`, opts);
  return { fixtures, tables, knockout, seeds: opts.seeds ?? null };
}

/** The season's knockout stage, or null: no such competition, no season, or no knockout round among its fixtures. */
export async function leagueBracket(db: Db, slug: string, season?: number | null): Promise<LeagueBracket | null> {
  const { data: l, error } = await db.from('pro_leagues').select('id,type,scope,current_season').eq('slug', slug).maybeSingle();
  if (error) throw new Error(error.message);
  const lg = l as { id: number; type: string | null; scope: string | null; current_season: number | null } | null;
  const s = season ?? lg?.current_season ?? null;
  if (!lg || s == null) return null;
  const { fixtures, tables, knockout: k } = await seasonKnockout(db, lg.id, s, formatForLeague(lg.id), lg.scope);
  if (!k.bracket && !k.third_place && !k.preliminary.length) return null;
  // A league's numbered rounds are matchdays, not ties: outside a cup only a real bracket counts.
  if (!k.bracket && lg.type !== 'cup') return null;
  // Groups: a group round among the fixtures, or more than one table for the season.
  const has_groups = fixtures.some((f) => roundRank(f.round).stage === 'group') || new Set(tables.map((g) => g.group_name ?? '')).size > 1;
  return { season: s, ...k, has_groups };
}
