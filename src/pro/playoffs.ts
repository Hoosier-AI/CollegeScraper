// The US pro playoffs page (/pro/playoffs, /api/pro/playoffs; also /v1/site for Plaibook and the hub's post bots):
// the calendar (is it on, which round), the seeded bracket, the games of the last and next ten days with their series
// state, and each team's chances from pro-playoff-sims. Out of season: last season's final.
import type { Db } from '../db/client.js';
import { selectAll } from '../db/client.js';
import { memo, memoKey } from './memo.js';
import { roundRank, type CupFixture } from './bracket.js';
import { seasonKnockout } from './bracketData.js';
import { etDay, proPlayoffCalendar } from './playoffCalendar.js';
import { formatOf, oddsLabels, roundKey, type PlayoffFormat, type PlayoffGame, type PlayoffOdds, type PlayoffTeam, type ProPlayoffs } from './playoffFormats.js';

const DAY = 86400_000;

/** Who won one game: the score, its shootout, then the source's own mark. */
function gameWinner(f: CupFixture): 'home' | 'away' | null {
  if (f.status !== 'final' || f.home.score == null || f.away.score == null) return null;
  if (f.home.score !== f.away.score) return f.home.score > f.away.score ? 'home' : 'away';
  const [ph, pa] = f.pen;
  if (ph != null && pa != null && ph !== pa) return ph > pa ? 'home' : 'away';
  return f.winner === 'home' || f.winner === 'away' ? f.winner : null;
}

/** Every playoff game of the season as a PlayoffGame: round names, series state, who went through. */
export function playoffGames(format: PlayoffFormat, fixtures: CupFixture[], seeds: Map<number, { seed: number; group: string }> | null): PlayoffGame[] {
  const rows = fixtures.filter((x) => x.status !== 'cancelled' && roundRank(x.round).stage === 'knockout' && format.labels[roundRank(x.round).size!])
    .sort((a, b) => a.kickoff.localeCompare(b.kickoff) || a.id - b.id);
  const team = (s: CupFixture['home']): PlayoffTeam => {
    const sd = s.id != null ? seeds?.get(s.id) : undefined;
    return { id: s.id ?? 0, name: s.name, slug: s.slug ?? null, logo: s.logo, seed: sd?.seed ?? null, conference: format.conferences ? sd?.group || null : null };
  };
  // Ties: one round, the same two teams.
  const ties = new Map<string, CupFixture[]>();
  for (const f of rows) {
    const k = `${roundRank(f.round).size}:${f.home.id != null && f.away.id != null ? [f.home.id, f.away.id].sort((a, b) => a - b).join('-') : `f${f.id}`}`;
    ties.set(k, [...(ties.get(k) ?? []), f]);
  }
  const out: PlayoffGame[] = [];
  for (const legs of ties.values()) {
    const size = roundRank(legs[0]!.round).size!;
    const best = format.bestOf[size] ?? null;
    const need = best ? Math.floor(best / 2) + 1 : 1;
    const wins = new Map<number, number>();
    let over = false;
    legs.forEach((f, i) => {
      // A series already won: a third game the source still lists is never played.
      if (over && f.status !== 'final' && f.status !== 'live') return;
      const home = team(f.home), away = team(f.away);
      const before: [number, number] | null = best ? [wins.get(home.id) ?? 0, wins.get(away.id) ?? 0] : null;
      const w = gameWinner(f);
      let advanced: number | null = null;
      if (w && !over) {
        const id = w === 'home' ? home.id : away.id;
        wins.set(id, (wins.get(id) ?? 0) + 1);
        if ((wins.get(id) ?? 0) >= need) { advanced = id; over = true; }
      }
      const conference = home.conference && home.conference === away.conference ? home.conference : null;
      const label = format.labels[size]!;
      out.push({
        id: f.id, slug: f.slug, kickoff: f.kickoff, status: f.status, round: label, round_key: roundKey(label), conference,
        game_no: best ? i + 1 : null, best_of: best, series_before: before,
        home: { ...home, score: f.home.score }, away: { ...away, score: f.away.score },
        pens: f.pen[0] != null && f.pen[1] != null ? [f.pen[0], f.pen[1]] : null,
        overtime: f.status_short === 'AET' || f.status_short === 'PEN',
        winner: w, advanced,
      });
    });
  }
  return out.sort((a, b) => a.kickoff.localeCompare(b.kickoff) || a.id - b.id);
}

async function oddsFor(db: Db, format: PlayoffFormat, season: number, teams: Map<number, PlayoffTeam>): Promise<{ odds: PlayoffOdds[] | null; updated: string | null }> {
  const rows = await selectAll<{ team_id: number; conference: string | null; seed: number | null; alive: boolean; rounds: number[]; updated_at: string }>(db, 'pro_playoff_odds', 'team_id,conference,seed,alive,rounds,updated_at',
    (q) => q.eq('league_id', format.league).eq('season', season)).catch(() => []);
  if (!rows.length) return { odds: null, updated: null };
  const odds = rows.map((r) => ({
    team: teams.get(r.team_id) ?? { id: r.team_id, name: null, slug: null, logo: null, seed: r.seed, conference: r.conference },
    alive: r.alive, rounds: (r.rounds ?? []).map(Number),
  })).sort((a, b) => (b.rounds[b.rounds.length - 1] ?? 0) - (a.rounds[a.rounds.length - 1] ?? 0) || (a.team.seed ?? 99) - (b.team.seed ?? 99));
  return { odds, updated: rows.reduce((m, r) => (r.updated_at > m ? r.updated_at : m), '') || null };
}

async function build(db: Db, format: PlayoffFormat, season: number | null): Promise<ProPlayoffs | null> {
  const { data: l } = await db.from('pro_leagues').select('id,slug,name,logo,current_season').eq('id', format.league).maybeSingle();
  const lg = l as { id: number; slug: string; name: string | null; logo: string | null; current_season: number | null } | null;
  if (!lg) return null;
  const s = season ?? lg.current_season;
  if (s == null) return null;
  const { fixtures, knockout, seeds } = await seasonKnockout(db, format.league, s, format);
  const calendar = proPlayoffCalendar({ format, season: s, current: s === lg.current_season, fixtures, knockout });
  const games = playoffGames(format, fixtures, seeds);
  const now = Date.now();
  const teams = new Map<number, PlayoffTeam>();
  for (const g of games) for (const t of [g.home, g.away]) if (t.id) teams.set(t.id, { id: t.id, name: t.name, slug: t.slug, logo: t.logo, seed: t.seed, conference: t.conference });
  const recent = games.filter((g) => (g.status === 'final' || g.status === 'live') && Date.parse(g.kickoff) > now - 10 * DAY).reverse();
  const upcoming = games.filter((g) => g.status === 'scheduled' && Date.parse(g.kickoff) > now - 2 * DAY && Date.parse(g.kickoff) < now + 10 * DAY);
  const { odds, updated } = await oddsFor(db, format, s, teams);
  // Out of season: the last final played (this season's once it is over, else last season's).
  let last: ProPlayoffs['last'] = null;
  if (!calendar.promote) {
    const pick = async (yr: number) => {
      const fx = yr === s ? { fixtures, seeds } : await seasonKnockout(db, format.league, yr, format);
      const fin = playoffGames(format, fx.fixtures, fx.seeds).filter((g) => g.round_key === roundKey(format.labels[2]!) && g.status === 'final').pop();
      if (!fin) return null;
      const champ = fin.advanced === fin.home.id ? fin.home : fin.advanced === fin.away.id ? fin.away : null;
      return { season: yr, champion: champ ? { id: champ.id, name: champ.name, slug: champ.slug, logo: champ.logo, seed: champ.seed, conference: champ.conference } : null, final: fin };
    };
    last = (calendar.phase === 'done' ? await pick(s) : null) ?? await pick(s - 1);
  }
  return {
    key: format.key, title: format.title, short: format.short,
    league: { id: lg.id, slug: lg.slug, name: lg.name, logo: lg.logo }, season: s, calendar,
    bracket: knockout.bracket, halves: knockout.halves, preliminary: knockout.preliminary,
    recent, upcoming, odds, odds_labels: oddsLabels(format), odds_updated_at: updated, last,
  };
}

/** The playoffs page for one competition ('mls', 'nwsl'), cached two minutes. */
export function proPlayoffs(db: Db, key: string, season?: number | null): Promise<ProPlayoffs | null> {
  const f = formatOf(key);
  if (!f) return Promise.resolve(null);
  return memo(memoKey('pro-playoffs', [f.key, season ?? null]), () => build(db, f, season ?? null), { fresh: 120_000 });
}

/** Just the calendars (for /api/meta: the menu and Home), cached five minutes. */
export function proPlayoffCalendars(db: Db): Promise<Record<string, ProPlayoffs['calendar'] | null>> {
  return memo('pro-playoff-calendars', async () => {
    const out: Record<string, ProPlayoffs['calendar'] | null> = {};
    for (const key of ['mls', 'nwsl']) {
      try { out[key] = (await proPlayoffs(db, key))?.calendar ?? null; } catch { out[key] = null; }
    }
    return out;
  }, { fresh: 300_000 });
}

export { etDay };
