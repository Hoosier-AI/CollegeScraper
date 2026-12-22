// Reads for the International section (/intl): national-team football. Matches, tournaments, nations and players come
// from the same pro_* tables as Pro (one crawl, one live job), filtered to scope 'intl' (migration 164); a tournament,
// nation, player or match page is the Pro page's model. Only the lists that differ live here.
import type { Db } from '../db/client.js';
import { kvGet, selectAll } from '../db/client.js';
import { memo } from './memo.js';
import { DRAW_MODEL_KEY, expected as eloExpected, HOME_EDGE, predict, type DrawModel } from '../sources/intl/elo.js';
import type { LeagueLevel } from '../sources/apiFootball/leagues.js';
import { easternDayRange, FIXTURE_SELECT, matchesByDate, toMatchRow, type ProMatchRow } from './queries.js';
import { sourcesOff } from './sources.js';

const LEAGUE_COLS = 'id,name,slug,logo,country,country_flag,gender,type,scope,level,confederation,priority,current_season';

/** Confederations in the order the section lists them: the world first, the US's own next. */
export const CONFEDERATIONS = ['FIFA', 'CONCACAF', 'UEFA', 'CONMEBOL', 'CAF', 'AFC', 'OFC', 'Other'] as const;
const confRank = (c: string | null | undefined) => { const i = CONFEDERATIONS.indexOf((c ?? 'Other') as (typeof CONFEDERATIONS)[number]); return i < 0 ? CONFEDERATIONS.length : i; };

export interface IntlTournament {
  id: number; name: string; slug: string; logo: string | null; gender: 'm' | 'w'; type: 'league' | 'cup'; level: LeagueLevel; confederation: string;
  priority: number; current_season: number | null; starts_on: string | null; ends_on: string | null;
  /** Playing now (between its current season's first and last day), coming up, or between editions. */
  state: 'live' | 'upcoming' | 'off';
}

/** Every international competition we follow, with its current edition's dates. */
export async function tournaments(db: Db): Promise<IntlTournament[]> {
  const rows = await selectAll<any>(db, 'pro_leagues', LEAGUE_COLS, (q) => q.eq('enabled', true).eq('scope', 'intl').order('priority').order('name'));
  const seasons = rows.length ? await selectAll<{ league_id: number; season: number; starts_on: string | null; ends_on: string | null }>(db, 'pro_seasons', 'league_id,season,starts_on,ends_on', (q) => q.in('league_id', rows.map((r) => r.id))) : [];
  const edition = new Map(seasons.map((s) => [`${s.league_id}-${s.season}`, s]));
  const today = new Date().toISOString().slice(0, 10);
  return rows.map((l): IntlTournament => {
    const e = l.current_season != null ? edition.get(`${l.id}-${l.current_season}`) : undefined;
    const starts = e?.starts_on ?? null, ends = e?.ends_on ?? null;
    const state: IntlTournament['state'] = starts && ends && starts <= today && today <= ends ? 'live' : starts && starts > today ? 'upcoming' : 'off';
    return { id: l.id, name: l.name, slug: l.slug, logo: l.logo ?? null, gender: l.gender ?? 'm', type: l.type, level: (l.level === 'youth' ? 'youth' : 'senior') as LeagueLevel, confederation: l.confederation ?? 'Other',
      priority: l.priority, current_season: l.current_season ?? null, starts_on: starts, ends_on: ends, state };
  }).sort((a, b) => confRank(a.confederation) - confRank(b.confederation) || a.priority - b.priority || a.name.localeCompare(b.name));
}

export interface IntlNation { id: number; name: string; slug: string; logo: string | null; gender: 'm' | 'w'; level: LeagueLevel; confederation: string; competitions: number; country: string | null }

let nationsCache: { at: number; rows: IntlNation[] } | null = null;
/**
 * Every national team that plays a competition we follow: its confederation is the one whose competitions it plays
 * most (a World Cup alone says nothing), youth when it only plays youth competitions. Ten minutes in memory: ~4k
 * membership rows behind it.
 */
export async function nations(db: Db): Promise<IntlNation[]> {
  if (nationsCache && Date.now() - nationsCache.at < 10 * 60_000) return nationsCache.rows;
  const lgs = await selectAll<{ id: number; level: string; confederation: string | null; gender: 'm' | 'w' }>(db, 'pro_leagues', 'id,level,confederation,gender', (q) => q.eq('scope', 'intl').eq('enabled', true));
  const byId = new Map(lgs.map((l) => [l.id, l]));
  const members = lgs.length ? await selectAll<{ league_id: number; team_id: number }>(db, 'pro_league_teams', 'league_id,team_id', (q) => q.in('league_id', lgs.map((l) => l.id))) : [];
  const per = new Map<number, { leagues: Set<number> }>();
  for (const m of members) { const x = per.get(m.team_id) ?? { leagues: new Set<number>() }; x.leagues.add(m.league_id); per.set(m.team_id, x); }
  const ids = [...per.keys()];
  const teams = ids.length ? await selectAll<any>(db, 'pro_teams', 'id,display_name,slug,logo,gender,country,national,intl', (q) => q.in('id', ids)) : [];
  const rows: IntlNation[] = [];
  for (const t of teams) {
    // A club seen in an international competition (a few invitationals mix them in) is not a nation.
    if (!t.intl) continue;
    const ls = [...(per.get(t.id)?.leagues ?? [])].map((id) => byId.get(id)).filter(Boolean) as typeof lgs;
    const votes = new Map<string, number>();
    for (const l of ls) if (l.confederation && l.confederation !== 'FIFA' && l.confederation !== 'Other') votes.set(l.confederation, (votes.get(l.confederation) ?? 0) + 1);
    const confederation = [...votes.entries()].sort((a, b) => b[1] - a[1] || confRank(a[0]) - confRank(b[0]))[0]?.[0] ?? 'Other';
    const level: LeagueLevel = ls.length && ls.every((l) => l.level === 'youth') ? 'youth' : /\bU-?\d{2}\b/i.test(t.display_name) ? 'youth' : 'senior';
    const gender: 'm' | 'w' = t.gender === 'w' || ls.some((l) => l.gender === 'w') ? 'w' : 'm';
    rows.push({ id: t.id, name: t.display_name, slug: t.slug, logo: t.logo ?? null, gender, level, confederation, competitions: ls.length, country: t.country ?? null });
  }
  rows.sort((a, b) => confRank(a.confederation) - confRank(b.confederation) || a.name.localeCompare(b.name));
  nationsCache = { at: Date.now(), rows };
  return rows;
}

/**
 * The section's front door: today's international matches (live first), the next ones when today has none (an
 * international window is a few days every month or two), the last week's results, the tournaments playing now or
 * next, and the counts.
 */
const easternDate = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

/** International competitions we show, of one game or both. */
async function intlLeagueIds(db: Db, gender?: 'm' | 'w'): Promise<number[]> {
  const rows = await selectAll<{ id: number }>(db, 'pro_leagues', 'id', (q) => { const b = q.eq('enabled', true).eq('scope', 'intl'); return gender ? b.eq('gender', gender) : b; });
  return rows.map((l) => l.id).concat([-1]);
}

/**
 * The nearest match day after (or before) a date with international matches of one game, as that day's scoreboard.
 * National teams play in windows a few days long, a month or two apart: an empty day shows the next window (and the
 * last one's results) instead of nothing.
 */
export async function adjacentDay(db: Db, date: string, gender: 'm' | 'w', dir: 'next' | 'prev') {
  const { from, to } = easternDayRange(date);
  const ids = await intlLeagueIds(db, gender);
  const { data } = dir === 'next'
    ? await db.from('pro_fixtures').select('kickoff').in('league_id', ids).in('status', ['scheduled', 'live', 'final']).gte('kickoff', to).order('kickoff').limit(1)
    : await db.from('pro_fixtures').select('kickoff').in('league_id', ids).eq('status', 'final').lt('kickoff', from).order('kickoff', { ascending: false }).limit(1);
  const kickoff = (data?.[0] as { kickoff?: string } | undefined)?.kickoff;
  if (!kickoff) return null;
  const day = easternDate(kickoff);
  const board = await matchesByDate(db, { date: day, scope: 'intl' });
  const groups = board.groups.filter((g) => g.league.gender === gender);
  const total = groups.reduce((n, g) => n + g.matches.length, 0);
  return { date: day, total, live: groups.reduce((n, g) => n + g.matches.filter((m) => m.status === 'live').length, 0), groups };
}

/**
 * The section's front door: today's international matches (live first), the next ones (an international window is a
 * few days every month or two: each game's own, so a busy women's day never crowds out the men's next window), the
 * last ten days' results, the tournaments playing now or next, and the counts.
 */
export async function home(db: Db, date: string) {
  const { from, to } = easternDayRange(date);
  const [men, women, all] = await Promise.all([intlLeagueIds(db, 'm'), intlLeagueIds(db, 'w'), intlLeagueIds(db)]);
  const next = (ids: number[]) => db.from('pro_fixtures').select(FIXTURE_SELECT).in('league_id', ids).eq('status', 'scheduled').gte('kickoff', to).order('kickoff').limit(40);
  const [today, upM, upW, recentRes, ts, ns] = await Promise.all([
    matchesByDate(db, { date, scope: 'intl' }),
    next(men), next(women),
    db.from('pro_fixtures').select(FIXTURE_SELECT).in('league_id', all).eq('status', 'final').lt('kickoff', from).gte('kickoff', new Date(Date.parse(from) - 10 * 86400_000).toISOString()).order('kickoff', { ascending: false }).limit(80),
    tournaments(db),
    nations(db),
  ]);
  const upcoming: ProMatchRow[] = [...((upM.data ?? []) as any[]), ...((upW.data ?? []) as any[])].map(toMatchRow).sort((a, b) => a.kickoff.localeCompare(b.kickoff));
  const recent: ProMatchRow[] = ((recentRes.data ?? []) as any[]).map(toMatchRow);
  return {
    date, matches: today, upcoming, recent,
    tournaments: ts.filter((t) => t.state !== 'off' || t.priority < 100).slice(0, 40),
    counts: { tournaments: ts.length, nations: ns.filter((n) => n.level === 'senior').length, nations_all: ns.length },
  };
}

// ---------- nations' history (open sources, migration 165) ----------
const HISTORY_CREDIT: Record<string, { name: string; url: string; license: string }> = {
  'intl-results': { name: 'international_results (Mart Jürisoo)', url: 'https://github.com/martj42/international_results', license: 'public domain (CC0)' },
  'worldcup-db': { name: 'The Fjelstul World Cup Database (Joshua C. Fjelstul, Ph.D.)', url: 'https://github.com/jfjelstul/worldcup', license: 'CC BY-SA 4.0' },
  'openfootball-wc': { name: 'openfootball', url: 'https://github.com/openfootball/worldcup', license: 'public domain (CC0)' },
  'api-football': { name: 'API-Football', url: 'https://www.api-football.com', license: 'shown on our pages only' },
  wikipedia: { name: 'Wikipedia', url: 'https://en.wikipedia.org', license: 'CC BY-SA 4.0' },
  elo: { name: 'Plaibook Elo, worked out from every result (World Football Elo method)', url: 'https://www.plaibook.live/intl/rankings', license: 'ours' },
};
/** Which source's copy of a match counts when several have it: the World Cup database, then martj42, then the rest. */
export const SOURCE_RANK: Record<string, number> = { 'worldcup-db': 0, 'intl-results': 1, 'openfootball-wc': 2, wikipedia: 3, 'api-football': 4 };

export interface NationRef { key: string; name: string; slug: string | null; logo: string | null; fifa_code: string | null; confederation: string | null }
export interface IntlResult {
  date: string; home: NationRef; away: NationRef; home_score: number | null; away_score: number | null; aet: boolean | null; pen: [number | null, number | null]; shootout_winner: string | null;
  tournament: string; stage: string | null; city: string | null; country: string | null; neutral: boolean | null; source: string; match_slug: string | null;
}

/** The nation behind an International team address: a pro_teams slug (its senior side) or a nation's own key for a
 *  side the provider never had (Yugoslavia, Czechoslovakia). */
export async function nationOf(db: Db, slug: string): Promise<{ key: string; gender: 'm' | 'w'; team_id: number | null } | null> {
  const { data: t } = await db.from('pro_teams').select('id').eq('slug', slug).maybeSingle();
  const id = (t as { id?: number } | null)?.id;
  if (id != null) {
    const { data: n } = await db.from('intl_nations').select('key,team_m,team_w').or(`team_m.eq.${id},team_w.eq.${id}`).limit(1).maybeSingle();
    const x = n as { key: string; team_m: number | null; team_w: number | null } | null;
    return x ? { key: x.key, gender: x.team_w === id ? 'w' : 'm', team_id: id } : null;
  }
  const { data: n } = await db.from('intl_nations').select('key').eq('key', slug).maybeSingle();
  return n ? { key: (n as { key: string }).key, gender: 'm', team_id: null } : null;
}

async function nationRefs(db: Db, keys: string[], gender: 'm' | 'w'): Promise<Map<string, NationRef>> {
  const uniq = [...new Set(keys)];
  const rows = uniq.length ? await selectAll<{ key: string; name: string; fifa_code: string | null; confederation: string | null; team_m: number | null; team_w: number | null }>(db, 'intl_nations', 'key,name,fifa_code,confederation,team_m,team_w', (q) => q.in('key', uniq)) : [];
  const teamIds = rows.map((r) => (gender === 'w' ? r.team_w : r.team_m)).filter((x): x is number => x != null);
  const teams = new Map((teamIds.length ? await selectAll<{ id: number; slug: string; logo: string | null }>(db, 'pro_teams', 'id,slug,logo', (q) => q.in('id', teamIds)) : []).map((t) => [t.id, t]));
  return new Map(rows.map((r) => { const t = teams.get((gender === 'w' ? r.team_w : r.team_m) ?? -1); return [r.key, { key: r.key, name: r.name, slug: t?.slug ?? r.key, logo: t?.logo ?? null, fifa_code: r.fifa_code, confederation: r.confederation }]; }));
}

/** Every result of a nation (or between two), the best source of each match, switched-off sources left out. */
async function results(db: Db, gender: 'm' | 'w', nation: string, opponent?: string) {
  const off = await sourcesOff(db);
  const rows = await selectAll<any>(db, 'intl_src_matches', 'source,date,home,away,home_score,away_score,pen_home,pen_away,aet,shootout_winner,tournament,stage,city,country,neutral,pro_fixture_id',
    (q) => q.eq('gender', gender).eq('level', 'senior').or(opponent ? `and(home.eq.${nation},away.eq.${opponent}),and(home.eq.${opponent},away.eq.${nation})` : `home.eq.${nation},away.eq.${nation}`).order('date'));
  const best = new Map<string, any>();
  for (const r of rows) {
    if (off.has(r.source)) continue;
    const k = `${r.date}|${[r.home, r.away].sort().join('|')}`;
    const cur = best.get(k);
    if (!cur || (SOURCE_RANK[r.source] ?? 9) < (SOURCE_RANK[cur.source] ?? 9)) best.set(k, { ...r, pro_fixture_id: r.pro_fixture_id ?? cur?.pro_fixture_id ?? null });
    else if (!cur.pro_fixture_id && r.pro_fixture_id) cur.pro_fixture_id = r.pro_fixture_id;
  }
  return [...best.values()].sort((a, b) => a.date.localeCompare(b.date));
}

async function toResults(db: Db, rows: any[], gender: 'm' | 'w'): Promise<IntlResult[]> {
  const refs = await nationRefs(db, rows.flatMap((r) => [r.home, r.away]), gender);
  const fxIds = rows.map((r) => r.pro_fixture_id).filter(Boolean);
  const slugs = new Map<number, string>();
  for (let i = 0; i < fxIds.length; i += 300) for (const f of await selectAll<{ id: number; slug: string }>(db, 'pro_fixtures', 'id,slug', (q) => q.in('id', fxIds.slice(i, i + 300)))) slugs.set(Number(f.id), f.slug);
  const ref = (k: string): NationRef => refs.get(k) ?? { key: k, name: k, slug: k, logo: null, fifa_code: null, confederation: null };
  return rows.map((r) => ({ date: r.date, home: ref(r.home), away: ref(r.away), home_score: r.home_score, away_score: r.away_score, aet: r.aet, pen: [r.pen_home, r.pen_away], shootout_winner: r.shootout_winner,
    tournament: r.tournament, stage: r.stage, city: r.city, country: r.country, neutral: r.neutral, source: r.source, match_slug: r.pro_fixture_id ? slugs.get(Number(r.pro_fixture_id)) ?? null : null }));
}

type Tally = { played: number; w: number; d: number; l: number; gf: number; ga: number };
const tallyOf = (rows: any[], nation: string): Tally => {
  const t: Tally = { played: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0 };
  for (const r of rows) {
    if (r.home_score == null || r.away_score == null) continue;
    const us = r.home === nation ? r.home_score : r.away_score, them = r.home === nation ? r.away_score : r.home_score;
    t.played += 1; t.gf += us; t.ga += them;
    if (us > them) t.w += 1; else if (us < them) t.l += 1; else t.d += 1;
  }
  return t;
};

/**
 * A nation's history for its International page: record since its first match, by competition, against each
 * opponent, its biggest wins and defeats, its top scorers (goals in the results' own source), most capped players,
 * World Cup squads, and its Plaibook Elo over time with today's rank. Results come from open sources; every block
 * credits them.
 */
export async function nationHistory(db: Db, key: string, gender: 'm' | 'w') {
  const [nationRow, rows, caps, eloRows, eloNow] = await Promise.all([
    db.from('intl_nations').select('key,name,fifa_code,confederation,first_match,team_m,team_w,fifa').eq('key', key).maybeSingle().then((r) => r.data as any),
    results(db, gender, key),
    selectAll<any>(db, 'intl_caps', 'source,person,player_name,caps,goals,first_year,last_year,pro_player_id', (q) => q.eq('nation', key).eq('gender', gender).order('caps', { ascending: false, nullsFirst: false }).limit(60)),
    selectAll<{ date: string; rating: number }>(db, 'intl_elo', 'date,rating', (q) => q.eq('gender', gender).eq('nation', key).order('date')),
    db.from('intl_elo_current').select('rating,rank,matches,last_match,change_1y,best,best_date,best_rank,best_rank_date').eq('gender', gender).eq('nation', key).maybeSingle().then((r) => r.data as any),
  ]);
  if (!nationRow) return null;
  const record = tallyOf(rows, key);
  const byComp = new Map<string, any[]>();
  for (const r of rows) byComp.set(r.tournament, [...(byComp.get(r.tournament) ?? []), r]);
  const byOpp = new Map<string, any[]>();
  for (const r of rows) { const o = r.home === key ? r.away : r.home; byOpp.set(o, [...(byOpp.get(o) ?? []), r]); }
  const margin = (r: any) => (r.home === key ? 1 : -1) * ((r.home_score ?? 0) - (r.away_score ?? 0));
  const scored = rows.filter((r) => r.home_score != null);
  const biggestWins = [...scored].filter((r) => margin(r) > 0).sort((a, b) => margin(b) - margin(a) || b.date.localeCompare(a.date)).slice(0, 5);
  const worstDefeats = [...scored].filter((r) => margin(r) < 0).sort((a, b) => margin(a) - margin(b) || b.date.localeCompare(a.date)).slice(0, 5);
  // Scorers: the goals of each match's chosen source (two sources' goals for one World Cup match are not added up).
  const chosen = new Map(rows.map((r) => [`${r.date}|${r.home}|${r.away}`, r.source]));
  const goals = await selectAll<{ source: string; date: string; home: string; away: string; scorer: string; own_goal: boolean; penalty: boolean; pro_player_id: number | null }>(db, 'intl_src_goals', 'source,date,home,away,scorer,own_goal,penalty,pro_player_id', (q) => q.eq('gender', gender).eq('team', key));
  const scorers = new Map<string, { name: string; goals: number; penalties: number; first: string; last: string; pro_player_id: number | null }>();
  for (const g of goals) {
    if (g.own_goal || chosen.get(`${g.date}|${g.home}|${g.away}`) !== g.source) continue;
    const s = scorers.get(g.scorer) ?? { name: g.scorer, goals: 0, penalties: 0, first: g.date, last: g.date, pro_player_id: g.pro_player_id };
    s.goals += 1; if (g.penalty) s.penalties += 1; if (g.date < s.first) s.first = g.date; if (g.date > s.last) s.last = g.date;
    scorers.set(g.scorer, s);
  }
  const playerIds = [...new Set([...caps.map((c) => c.pro_player_id), ...[...scorers.values()].map((s) => s.pro_player_id)].filter(Boolean))];
  const people = new Map((playerIds.length ? await selectAll<{ id: number; slug: string; photo: string | null }>(db, 'pro_players', 'id,slug,photo', (q) => q.in('id', playerIds)) : []).map((p) => [p.id, p]));
  const squads = await selectAll<{ year: number; tournament: string; player_name: string; shirt: number | null; position: string | null; pro_player_id: number | null }>(db, 'intl_squads', 'year,tournament,player_name,shirt,position,pro_player_id', (q) => q.eq('nation', key).eq('gender', gender).order('year', { ascending: false }));
  const opponents = [...byOpp.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 20);
  const refs = await nationRefs(db, [key, ...opponents.map(([o]) => o)], gender);
  const wcEditions = [...new Set(squads.map((s) => s.year))];
  // Elo through time, thinned to one point a month (a rating line, not every match).
  const series: { date: string; rating: number }[] = [];
  for (const e of eloRows) { const last = series[series.length - 1]; if (last && last.date.slice(0, 7) === e.date.slice(0, 7)) last.rating = Number(e.rating); else series.push({ date: e.date, rating: Number(e.rating) }); }
  const usedSources = [...new Set([...rows.map((r) => r.source), ...(squads.length ? ['worldcup-db'] : [])])];
  return {
    nation: { ...refs.get(key)!, first_match: nationRow.first_match, fifa: nationRow.fifa }, gender,
    record, first_match: rows[0]?.date ?? null,
    competitions: [...byComp.entries()].map(([name, rs]) => ({ name, ...tallyOf(rs, key), first: rs[0].date, last: rs[rs.length - 1].date })).sort((a, b) => b.played - a.played),
    opponents: opponents.map(([o, rs]) => ({ nation: refs.get(o) ?? { key: o, name: o, slug: o, logo: null, fifa_code: null, confederation: null }, ...tallyOf(rs, key), last: rs[rs.length - 1].date })),
    biggest_wins: await toResults(db, biggestWins, gender), worst_defeats: await toResults(db, worstDefeats, gender),
    recent: await toResults(db, rows.slice(-25).reverse(), gender),
    scorers: [...scorers.values()].sort((a, b) => b.goals - a.goals || a.first.localeCompare(b.first)).slice(0, 25).map((s) => ({ ...s, slug: s.pro_player_id ? people.get(s.pro_player_id)?.slug ?? null : null })),
    caps: caps.filter((c) => c.caps != null).slice(0, 25).map((c) => ({ name: c.player_name, caps: c.caps, goals: c.goals, first_year: c.first_year, last_year: c.last_year, slug: c.pro_player_id ? people.get(c.pro_player_id)?.slug ?? null : null, photo: c.pro_player_id ? people.get(c.pro_player_id)?.photo ?? null : null })),
    world_cups: { editions: wcEditions.length, years: wcEditions.sort((a, b) => b - a) },
    elo: eloNow ? { ...eloNow, series } : null,
    credits: usedSources.map((s) => HISTORY_CREDIT[s]).filter((c): c is (typeof HISTORY_CREDIT)[string] => !!c).concat(eloNow ? [HISTORY_CREDIT.elo!] : []),
  };
}

/** Every result between two nations, oldest first, with the record. */
export async function headToHead(db: Db, a: string, b: string, gender: 'm' | 'w') {
  const rows = await results(db, gender, a, b);
  const refs = await nationRefs(db, [a, b], gender);
  return { a: refs.get(a) ?? null, b: refs.get(b) ?? null, gender, record: tallyOf(rows, a), results: (await toResults(db, rows, gender)).reverse() };
}

/** Plaibook Elo rankings: FIFA nations that played in the last four years. */
export const rankings = (db: Db, gender: 'm' | 'w') => memo(`intl-rankings:${gender}`, () => loadRankings(db, gender), { fresh: 30 * 60_000 });
async function loadRankings(db: Db, gender: 'm' | 'w') {
  const rows = await selectAll<{ nation: string; rating: number; rank: number; matches: number; last_match: string; change_1y: number | null; best: number; best_date: string; best_rank: number | null; best_rank_date: string | null; updated_at: string }>(db, 'intl_elo_current', 'nation,rating,rank,matches,last_match,change_1y,best,best_date,best_rank,best_rank_date,updated_at',
    (q) => q.eq('gender', gender).not('rank', 'is', null).order('rank'));
  const refs = await nationRefs(db, rows.map((r) => r.nation), gender);
  // The last two years, a rating at each month's end (the rankings' sparklines).
  const since = new Date(Date.now() - 730 * 86400_000).toISOString().slice(0, 10);
  const recent = await selectAll<{ nation: string; date: string; rating: number }>(db, 'intl_elo', 'nation,date,rating', (q) => q.eq('gender', gender).gte('date', since).order('date'));
  const ranked = new Set(rows.map((r) => r.nation));
  const trend = new Map<string, { m: string; r: number }[]>();
  for (const e of recent) {
    if (!ranked.has(e.nation)) continue;
    const list = trend.get(e.nation) ?? [], m = String(e.date).slice(0, 7), last = list[list.length - 1];
    if (last && last.m === m) last.r = Math.round(Number(e.rating)); else list.push({ m, r: Math.round(Number(e.rating)) });
    trend.set(e.nation, list);
  }
  const out = rows.map((r) => ({ ...r, rating: Math.round(Number(r.rating)), change_1y: r.change_1y == null ? null : Math.round(Number(r.change_1y)), best: Math.round(Number(r.best)),
    nation: refs.get(r.nation) ?? { key: r.nation, name: r.nation, slug: r.nation, logo: null, fifa_code: null, confederation: null }, trend: trend.get(r.nation) ?? [] }));
  // The year's biggest movers among sides that played this year.
  const withChange = out.filter((r) => r.change_1y != null && r.last_match >= new Date(Date.now() - 365 * 86400_000).toISOString().slice(0, 10));
  const pick = (dir: 1 | -1) => [...withChange].sort((a, b) => dir * (b.change_1y! - a.change_1y!)).slice(0, 5).filter((r) => dir * r.change_1y! > 0)
    .map((r) => ({ nation: r.nation, rank: r.rank, rating: r.rating, change_1y: r.change_1y }));
  return { gender, updated_at: rows[0]?.updated_at ?? null, credit: HISTORY_CREDIT.elo, movers: { up: pick(1), down: pick(-1) }, rows: out };
}

// ---------- Plaibook Elo, explained ----------
type EloRow = { date: string; opponent: string; rating: number; delta: number; tournament: string | null; gf: number | null; ga: number | null; opp_rating: number | null; expected: number | null; k: number | null; goal_factor: number | null; venue: string | null };
const ELO_COLS = 'date,opponent,rating,delta,tournament,gf,ga,opp_rating,expected,k,goal_factor,venue';

/**
 * A nation's every Elo move, with its reasons (the chart's hover): the match, the score, the opponent's rating, the
 * expected result, the weight and the goal factor; its month-end world ranks; its current rating and rank; and the
 * moments to mark: the best rank, the biggest one-match gain and loss, World Cup wins.
 */
export async function eloSeries(db: Db, key: string, gender: 'm' | 'w') {
  const [rows, rankRow, now, nation, finals, links] = await Promise.all([
    selectAll<EloRow>(db, 'intl_elo', ELO_COLS, (q) => q.eq('gender', gender).eq('nation', key).order('date')),
    db.from('intl_elo_ranks').select('ranks').eq('gender', gender).eq('nation', key).maybeSingle().then((r) => ((r.data as { ranks?: { m: string; r: number }[] } | null)?.ranks ?? [])),
    db.from('intl_elo_current').select('rating,rank,best_rank,best_rank_date').eq('gender', gender).eq('nation', key).maybeSingle().then((r) => r.data as any),
    nationRefs(db, [key], gender).then((m) => m.get(key) ?? null),
    // World Cup finals (the World Cup database names the stage).
    selectAll<{ date: string; home: string; away: string; home_score: number | null; away_score: number | null; shootout_winner: string | null }>(db, 'intl_src_matches', 'date,home,away,home_score,away_score,shootout_winner',
      (q) => q.eq('source', 'worldcup-db').eq('gender', gender).eq('stage', 'final').or(`home.eq.${key},away.eq.${key}`)),
    selectAll<{ date: string; home: string; away: string; pro_fixture_id: number | null }>(db, 'intl_src_matches', 'date,home,away,pro_fixture_id',
      (q) => q.eq('gender', gender).or(`home.eq.${key},away.eq.${key}`).not('pro_fixture_id', 'is', null)),
  ]);
  if (!nation) return null;
  const refs = await nationRefs(db, rows.map((r) => r.opponent), gender);
  const fixtureIds = [...new Set(links.map((l) => Number(l.pro_fixture_id)))];
  const slugs = new Map<number, string>();
  for (let i = 0; i < fixtureIds.length; i += 300) for (const f of await selectAll<{ id: number; slug: string }>(db, 'pro_fixtures', 'id,slug', (q) => q.in('id', fixtureIds.slice(i, i + 300)))) slugs.set(Number(f.id), f.slug);
  const slugOf = new Map(links.map((l) => [`${l.date}|${l.home === key ? l.away : l.home}`, slugs.get(Number(l.pro_fixture_id)) ?? null]));
  const opp = (k: string) => { const r = refs.get(k); return { key: k, name: r?.name ?? k, slug: r?.slug ?? k, logo: r?.logo ?? null }; };
  const points = rows.map((r) => ({
    date: String(r.date).slice(0, 10), rating: Math.round(Number(r.rating) * 10) / 10, delta: Math.round(Number(r.delta) * 10) / 10, opponent: opp(r.opponent), tournament: r.tournament,
    gf: r.gf, ga: r.ga, opp_rating: r.opp_rating == null ? null : Math.round(Number(r.opp_rating)), expected: r.expected == null ? null : Number(r.expected), k: r.k, goal_factor: r.goal_factor == null ? null : Number(r.goal_factor), venue: r.venue,
    match_slug: slugOf.get(`${String(r.date).slice(0, 10)}|${r.opponent}`) ?? null,
  }));
  const titles = finals.filter((f) => f.home_score != null && (f.shootout_winner ? f.shootout_winner === key : (f.home === key ? f.home_score! > f.away_score! : f.away_score! > f.home_score!)))
    .map((f) => ({ date: String(f.date).slice(0, 10), title: gender === 'w' ? "Women's World Cup" : 'World Cup' }));
  const gain = points.reduce<typeof points[number] | null>((b, p) => (!b || p.delta > b.delta ? p : b), null);
  const loss = points.reduce<typeof points[number] | null>((b, p) => (!b || p.delta < b.delta ? p : b), null);
  return {
    nation, gender, current: now ? { rating: Math.round(Number(now.rating)), rank: now.rank ?? null } : null,
    points, ranks: rankRow,
    moments: { best_rank: now?.best_rank ? { rank: now.best_rank as number, month: String(now.best_rank_date).slice(0, 7) } : null, biggest_gain: gain && gain.delta > 0 ? gain.date : null, biggest_loss: loss && loss.delta < 0 ? loss.date : null, titles },
  };
}

const sideOf = async (db: Db, teamId: number) => {
  const { data } = await db.from('intl_nations').select('key,team_m,team_w').or(`team_m.eq.${teamId},team_w.eq.${teamId}`).limit(1).maybeSingle();
  const n = data as { key: string; team_w: number | null } | null;
  return n ? { key: n.key, gender: (n.team_w === teamId ? 'w' : 'm') as 'm' | 'w' } : null;
};

/**
 * Plaibook Elo on an international match page. Before kickoff: both ratings and the chances of each result (the
 * expected score split by how often such matches are drawn). Played: each side's rating before and after, with the
 * same reasons as the chart. The home side gets the 100-point edge except at a finals tournament (neutral ground).
 */
export async function matchElo(db: Db, slug: string) {
  const { data: f } = await db.from('pro_fixtures').select('id,kickoff,status,home_team_id,away_team_id,league:pro_leagues!pro_fixtures_league_id_fkey(name,type)').eq('slug', slug).maybeSingle();
  const fx = f as any;
  if (!fx) return null;
  const [h, a] = await Promise.all([sideOf(db, fx.home_team_id), sideOf(db, fx.away_team_id)]);
  if (!h || !a || h.gender !== a.gender) return null;
  const gender = h.gender;
  const [cur, model, refs] = await Promise.all([
    selectAll<{ nation: string; rating: number; rank: number | null }>(db, 'intl_elo_current', 'nation,rating,rank', (q) => q.eq('gender', gender).in('nation', [h.key, a.key])),
    kvGet<DrawModel>(db, DRAW_MODEL_KEY(gender)).catch(() => null),
    nationRefs(db, [h.key, a.key], gender),
  ]);
  const curOf = (k: string) => cur.find((c) => c.nation === k) ?? null;
  // The match itself, once played: each side's move on that day (a day either side: kickoff is UTC).
  const day = String(fx.kickoff).slice(0, 10);
  const shift = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
  const moves = fx.status === 'final' ? await selectAll<EloRow & { nation: string }>(db, 'intl_elo', `nation,${ELO_COLS}`, (q) => q.eq('gender', gender).in('nation', [h.key, a.key]).gte('date', shift(day, -1)).lte('date', shift(day, 1))) : [];
  const moveOf = (k: string, other: string) => moves.find((m) => m.nation === k && m.opponent === other) ?? null;
  const mh = moveOf(h.key, a.key), ma = moveOf(a.key, h.key);
  const league = fx.league ?? {};
  const neutral = mh?.venue ? mh.venue === 'neutral' : !/qualif|friendl|nations league/i.test(String(league.name ?? '')) && league.type === 'cup';
  const before = (m: EloRow | null, k: string) => (m ? Math.round(Number(m.rating) - Number(m.delta)) : curOf(k) ? Math.round(Number(curOf(k)!.rating)) : null);
  const rh = before(mh, h.key), ra = before(ma, a.key);
  const we = mh?.expected != null ? Number(mh.expected) : rh != null && ra != null ? eloExpected(rh + (neutral ? 0 : HOME_EDGE) - ra) : null;
  const side = (k: string, r: number | null, m: EloRow | null) => ({ nation: refs.get(k) ?? null, rating_before: r, rank: curOf(k)?.rank ?? null,
    move: m ? { rating_after: Math.round(Number(m.rating)), delta: Math.round(Number(m.delta) * 10) / 10, gf: m.gf, ga: m.ga, expected: m.expected == null ? null : Number(m.expected), k: m.k, goal_factor: m.goal_factor == null ? null : Number(m.goal_factor), venue: m.venue, opp_rating: m.opp_rating == null ? null : Math.round(Number(m.opp_rating)) } : null });
  return {
    gender, neutral, played: !!(mh && ma),
    home: side(h.key, rh, mh), away: side(a.key, ra, ma),
    prediction: we == null ? null : { home_expected: Math.round(we * 1000) / 1000, ...(() => { const p = predict(we, model ?? []); return { home: Math.round(p.win * 1000) / 1000, draw: Math.round(p.draw * 1000) / 1000, away: Math.round(p.loss * 1000) / 1000 }; })() },
  };
}

/** A player's international career for the International player page: caps by nation (Wikipedia careers) and the
 *  World Cup squads he was named in (Fjelstul). His match lines and season rows come from the Pro player model. */
export async function playerInternational(db: Db, playerId: number) {
  const [caps, squads] = await Promise.all([
    selectAll<{ nation: string; gender: 'm' | 'w'; caps: number | null; goals: number | null; first_year: number | null; last_year: number | null; source: string }>(db, 'intl_caps', 'nation,gender,caps,goals,first_year,last_year,source', (q) => q.eq('pro_player_id', playerId)),
    selectAll<{ nation: string; gender: 'm' | 'w'; year: number; shirt: number | null; position: string | null; tournament: string }>(db, 'intl_squads', 'nation,gender,year,shirt,position,tournament', (q) => q.eq('pro_player_id', playerId).order('year')),
  ]);
  const gender = caps[0]?.gender ?? squads[0]?.gender ?? 'm';
  const refs = await nationRefs(db, [...caps.map((c) => c.nation), ...squads.map((s) => s.nation)], gender);
  return {
    caps: caps.map((c) => ({ ...c, nation: refs.get(c.nation) ?? null })).sort((a, b) => (b.caps ?? 0) - (a.caps ?? 0)),
    world_cups: squads.map((s) => ({ ...s, nation: refs.get(s.nation) ?? null })),
    credits: [...(caps.length ? [HISTORY_CREDIT.wikipedia!] : []), ...(squads.length ? [HISTORY_CREDIT['worldcup-db']!] : [])],
  };
}
