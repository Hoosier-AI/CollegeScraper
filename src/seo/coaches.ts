// The coach pages' server-rendered text (/coaches/:id, /pro/coaches/:id): what the seasons and results we hold say
// about the job, and the rule for which pages are full enough for search. Until 2026-12-24 they were a name and a
// short table (about 35 words). Counts only: nothing here is an opinion about a coach.
import type { Db } from '../db/client.js';
import { selectAll, selectIn } from '../db/client.js';
import type * as q from '../ui/queries.js';
import type * as pro from '../pro/queries.js';
import { FIXTURE_SELECT, toMatchRow, type ProMatchRow } from '../pro/queries.js';
import { a, n, table, tr } from './body.js';
import { divisionLabel, esc, genderLower, longDate, matchPath, rec, teamPath } from './util.js';
import { proPaths, proScoreLine } from './pro/pages.js';

type College = NonNullable<Awaited<ReturnType<typeof q.coach>>>;
type Pro = NonNullable<Awaited<ReturnType<typeof pro.proCoach>>>;

/** Matches as head coach a college page needs before it goes to search: less than that is a name and a title. */
export const MIN_COACH_GAMES = 5;
/** Clubs plus trophies a pro page needs. */
export const MIN_PRO_FACTS = 3;
const RECENT = 10;

const played = (r: { w: number | null; l: number | null; t: number | null } | null | undefined) => (r?.w ?? 0) + (r?.l ?? 0) + (r?.t ?? 0);
/** Shared with the sitemap (extra.ts sitemapCoaches), which passes the same season records. */
export const enoughCoachGames = (records: ({ w: number | null; l: number | null; t: number | null } | null | undefined)[]) =>
  records.reduce((s, r) => s + played(r), 0) >= MIN_COACH_GAMES;
export const enoughProFacts = (clubs: number, trophies: number) => clubs + trophies >= MIN_PRO_FACTS;

export interface CoachGame { season: number; slug: string | null; date: string; venue: 'home' | 'away' | 'neutral'; opponent: string; gf: number; ga: number }
export interface CoachExtras { games: CoachGame[]; places: { program_id: string; season: number; rank: number }[] }

/** Every finished game of the seasons spent as head coach, newest first, and the conference places. */
export async function coachExtras(db: Db, d: College): Promise<CoachExtras> {
  const keys = new Set(d.seasons.filter((s) => s.is_head && s.program).map((s) => `${s.program!.id}|${s.season}`));
  if (!keys.size) return { games: [], places: [] };
  const ids = [...new Set([...keys].map((k) => k.split('|')[0]!))], seasons = [...new Set([...keys].map((k) => Number(k.split('|')[1])))];
  const [rows, standings] = await Promise.all([
    selectAll<any>(db, 'college_games', 'season,slug,game_date,home_program_id,away_program_id,home_name,away_name,home_score,away_score,neutral_site', (qq) =>
      qq.in('season', seasons).eq('status', 'final').or(`home_program_id.in.(${ids.join(',')}),away_program_id.in.(${ids.join(',')})`).order('game_date', { ascending: false })),
    selectAll<any>(db, 'college_standings', 'program_id,season,rank,pod,conf_w,conf_l,conf_t', (qq) => qq.in('program_id', ids).in('season', seasons)),
  ]);
  const mine = rows.filter((g) => g.home_score != null && g.away_score != null)
    .flatMap((g) => [g.home_program_id, g.away_program_id].filter((id) => keys.has(`${id}|${g.season}`)).map((id) => ({ g, home: id === g.home_program_id })));
  const names = new Map((await selectIn<any>(db, 'college_programs', 'id,name', 'id', mine.map(({ g, home }) => (home ? g.away_program_id : g.home_program_id)).filter(Boolean))).map((p) => [p.id, p.name as string]));
  return {
    games: mine.map(({ g, home }) => ({
      season: g.season, slug: g.slug ?? null, date: g.game_date, venue: g.neutral_site ? 'neutral' : home ? 'home' : 'away',
      opponent: names.get(home ? g.away_program_id : g.home_program_id) ?? (home ? g.away_name : g.home_name) ?? 'an opponent',
      gf: Number(home ? g.home_score : g.away_score), ga: Number(home ? g.away_score : g.home_score),
    })),
    // A place means nothing before the first conference game, and a pod's place is not the conference's.
    places: standings.filter((s) => s.rank && !s.pod && keys.has(`${s.program_id}|${s.season}`) && played({ w: s.conf_w, l: s.conf_l, t: s.conf_t })).map((s) => ({ program_id: s.program_id, season: s.season, rank: Number(s.rank) })),
  };
}

const ordinal = (v: number) => `${v}${v % 100 >= 11 && v % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][v % 10] ?? 'th')}`;
const plural = (v: number, one: string, more = `${one}s`) => `${v} ${v === 1 ? one : more}`;
const recordOf = (g: CoachGame[]) => rec(g.filter((x) => x.gf > x.ga).length, g.filter((x) => x.gf < x.ga).length, g.filter((x) => x.gf === x.ga).length);
const share = (r: { w: number | null; l: number | null; t: number | null }) => ((r.w ?? 0) + (r.t ?? 0) / 2) / played(r);
const list = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** Plain sentences from the numbers; each one appears only when the data behind it is there. */
export function coachSummary(d: College, x: CoachExtras, currentSeason: number): string[] {
  const out: string[] = [];
  const latest = d.seasons[0];
  if (latest?.program) {
    const team = `${latest.program.name} ${genderLower(latest.program.gender)} soccer`;
    const where = [latest.division ? `NCAA ${divisionLabel(latest.division)}` : null, latest.conference].filter(Boolean).join(', ');
    const role = latest.is_head ? 'head coach' : latest.title ?? 'on the staff';
    out.push(`${d.coach.name}: ${role}, ${team}${where ? ` (${where})` : ''}, ${latest.season === currentSeason ? `${latest.season} season` : `last listed in ${latest.season}`}.`);
  }
  const heads = d.seasons.filter((s) => s.is_head && played(s.record));
  if (d.head_record && heads.length) {
    const years = heads.map((s) => s.season), span = [Math.min(...years), Math.max(...years)];
    const teams = [...new Set(heads.flatMap((s) => (s.program ? [s.program.name] : [])))];
    out.push(`Record as head coach on Plaibook Live: ${rec(d.head_record.w, d.head_record.l, d.head_record.t)} over ${plural(new Set(years).size, 'season')} (${span[0] === span[1] ? span[0] : `${span[0]} to ${span[1]}`})${teams.length > 1 ? ` with ${list(teams)}` : ''}, winning ${((100 * d.head_record.w) / played(d.head_record)).toFixed(1)}% of games.`);
    const conf = heads.reduce((s, h) => ({ w: s.w + (h.record!.conf_w ?? 0), l: s.l + (h.record!.conf_l ?? 0), t: s.t + (h.record!.conf_t ?? 0) }), { w: 0, l: 0, t: 0 });
    if (played(conf)) out.push(`In conference games: ${rec(conf.w, conf.l, conf.t)}.`);
  }
  if (x.games.length >= MIN_COACH_GAMES) {
    const gf = x.games.reduce((s, g) => s + g.gf, 0), ga = x.games.reduce((s, g) => s + g.ga, 0), at = (v: CoachGame['venue']) => x.games.filter((g) => g.venue === v);
    const places = (['home', 'away', 'neutral'] as const).filter((v) => at(v).length).map((v) => `${recordOf(at(v))} ${v === 'home' ? 'at home' : v === 'away' ? 'away' : 'at neutral sites'}`);
    out.push(`Across the ${plural(x.games.length, 'result')} we hold from those seasons: ${list(places)}; ${plural(gf, 'goal')} scored and ${ga} conceded (${(gf / x.games.length).toFixed(2)} and ${(ga / x.games.length).toFixed(2)} a game), with ${plural(x.games.filter((g) => g.ga === 0).length, 'shutout')}.`);
    const win = x.games.filter((g) => g.gf > g.ga).sort((p, r) => r.gf - r.ga - (p.gf - p.ga) || r.gf - p.gf)[0];
    if (win) out.push(`Biggest win: ${win.gf}-${win.ga} against ${win.opponent} on ${longDate(win.date)}.`);
  }
  if (heads.length > 1) {
    const best = [...heads].sort((p, r) => share(r.record!) - share(p.record!))[0]!;
    out.push(`Best season by results: ${best.season}, ${rec(best.record!.w, best.record!.l, best.record!.t)}${best.program ? ` with ${best.program.name}` : ''}.`);
  }
  return out;
}

export function coachSections(d: College, x: CoachExtras, currentSeason: number): string {
  const place = new Map(x.places.map((p) => [`${p.program_id}|${p.season}`, p.rank]));
  const goals = (s: College['seasons'][number]) => { const g = s.is_head && new Set(d.seasons.filter((y) => y.is_head && y.season === s.season).map((y) => y.program?.id)).size === 1 ? x.games.filter((y) => y.season === s.season) : []; return g.length ? `${g.reduce((t, y) => t + y.gf, 0)}-${g.reduce((t, y) => t + y.ga, 0)}` : ''; };
  const rows = d.seasons.map((s) => {
    const r = s.record, rank = s.program ? place.get(`${s.program.id}|${s.season}`) : undefined;
    return tr([n(s.season), s.program?.seo ? a(teamPath({ school_seo: s.program.seo, gender: s.program.gender }, s.season, currentSeason), s.program.name) : esc(s.program?.name ?? ''), esc(s.title ?? ''),
      played(r) ? esc(rec(r!.w, r!.l, r!.t)) : '', r && played({ w: r.conf_w, l: r.conf_l, t: r.conf_t }) ? esc(rec(r.conf_w, r.conf_l, r.conf_t)) : '', esc([s.conference, rank ? ordinal(rank) : null].filter(Boolean).join(', ')), esc(goals(s))]);
  });
  const recent = x.games.slice(0, RECENT).map((g) => {
    const text = `${g.gf > g.ga ? 'Won' : g.gf < g.ga ? 'Lost' : 'Drew'} ${g.gf}-${g.ga} ${g.venue === 'away' ? 'at' : 'against'} ${g.opponent}`;
    return `<li>${esc(longDate(g.date))}: ${g.slug ? a(matchPath(g.slug), text) : esc(text)}${g.venue === 'neutral' ? ' (neutral site)' : ''}</li>`;
  }).join('');
  const intro = coachSummary(d, x, currentSeason);
  return `${intro.length ? `<p>${intro.map(esc).join(' ')}</p>` : ''}${table('Season by season', ['Season', 'Team', 'Title', 'Record', 'Conference record', 'Conference and place', 'Goals for-against'], rows)}${recent ? `<h2>Latest results as head coach</h2><ul>${recent}</ul>` : ''}`;
}

// ---------- pro ----------
/** The current club's last results. No record "in charge" is worked out: the provider gives many start and end dates
 *  as the first of a month, which would credit a coach with someone else's matches. */
export async function proCoachResults(db: Db, d: Pro): Promise<ProMatchRow[]> {
  const now = d.career.find((c) => c.current && c.team.id);
  if (!now) return [];
  let query = db.from('pro_fixtures').select(FIXTURE_SELECT).eq('status', 'final').or(`home_team_id.eq.${now.team.id},away_team_id.eq.${now.team.id}`);
  if (now.start) query = query.gte('kickoff', now.start);
  const { data, error } = await query.order('kickoff', { ascending: false }).limit(5);
  if (error) throw new Error(error.message);
  return ((data ?? []) as any[]).map(toMatchRow);
}

export const proCoachClubs = (d: Pick<Pro, 'career'>) => new Set(d.career.map((c) => c.team.id ?? c.team.name)).size;

export function proCoachSummary(d: Pro): string[] {
  const out: string[] = [];
  const now = d.career.find((c) => c.current), clubs = proCoachClubs(d), starts = d.career.flatMap((c) => (c.start ? [c.start.slice(0, 4)] : [])).sort();
  if (now) out.push(`${d.coach.name} is listed as coach of ${now.team.name}${now.start ? ` since ${now.start.slice(0, 4)}` : ''}.`);
  if (d.coach.nationality) out.push(`Nationality: ${d.coach.nationality}.`);
  if (clubs) out.push(`We list ${plural(d.career.length, 'coaching spell')} at ${plural(clubs, 'team')}${starts.length ? `, the first dated one starting in ${starts[0]}` : ''}.`);
  if (d.trophies.length) {
    const by = new Map<string, number>();
    for (const t of d.trophies) by.set(t.league, (by.get(t.league) ?? 0) + 1);
    out.push(`${plural(d.trophies.length, 'trophy', 'trophies')} as coach: ${list([...by].sort((p, r) => r[1] - p[1]).slice(0, 5).map(([l, c]) => (c > 1 ? `${l} (${c})` : l)))}${by.size > 5 ? ' among them' : ''}${d.runners_up ? `. Runner-up finishes: ${d.runners_up}` : ''}.`);
  }
  return out;
}

export function proCoachResultsBody(d: Pro, results: ProMatchRow[]): string {
  const now = d.career.find((c) => c.current);
  return now && results.length ? `<h2>Latest ${esc(now.team.name)} results</h2><ul>${results.map((m) => `<li>${esc(longDate(m.kickoff.slice(0, 10)))}: ${a(proPaths.match(m.slug, m.league.scope), proScoreLine(m))} (${esc(m.league.name)})</li>`).join('')}</ul>` : '';
}
