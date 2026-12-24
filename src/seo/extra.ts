// The pages added on 2026-10-14 (Conferences, Leaders, Players, Transfers and coaches for college; clubs, club
// rankings and coaches for Pro), server-rendered for search engines and no-JavaScript readers like the older ones:
// a title, a canonical, breadcrumbs and an escaped summary with real names, numbers and links. Data from the same
// queries the app uses.
import { isHeadRow } from '../normalize/coachTitle.js';
import { proPlayoffs } from '../pro/playoffs.js';
import type { Db } from '../db/client.js';
import { selectAll, selectIn } from '../db/client.js';
import type { SitemapEntry } from './types.js';
import * as q from '../ui/queries.js';
import * as pro from '../pro/queries.js';
import { memo, memoKey } from '../pro/memo.js';
import { LEADERS_STALE_MS } from '../ui/leadersWarm.js';
import { collegeElo, proElo } from '../ui/elo.js';
import { rpiTable } from '../ui/rpi.js';
import { abs, breadcrumbs, NOINDEX, ogImage, SUFFIX, type HeadContext, type HeadMeta } from './head.js';
import { a, n, table, tr, wrapBody } from './body.js';
import { clip, conferencePath, divisionLabel, esc, playerPath, SITE_NAME, teamPath } from './util.js';
import { formatStat, LEADER_LINK_SCOPES, LEADER_LINK_STATS, leaderLinkPath, seoStat } from './statNames.js';
import { proPaths } from './pro/pages.js';
import { firstSitemapSeason, SITEMAP_LEAGUE_IDS } from './pro/scope.js';
import { collegeTeamOfWeek } from '../college/teamOfWeek.js';
import { collegeReferee, collegeRefereeList, proReferee, proRefereeList } from '../referees.js';
import { coachExtras, coachSections, enoughCoachGames, enoughProFacts, proCoachClubs, proCoachResults, proCoachResultsBody, proCoachSummary } from './coaches.js';
import { conferenceTournaments, ncaaBracketFor } from '../college/tournaments.js';
import { collegeCalendars, type CollegeCalendar } from '../college/calendar.js';
import type { BracketTeam } from '../college/bracket.js';

const G = { m: "Men's", w: "Women's" } as const;
const month = (d: string | null) => (d ? new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : null);
const many = (v: number | null | undefined, one: string) => `${v ?? 0} ${(v ?? 0) === 1 ? one : `${one}s`}`;
const page = (ctx: HeadContext, path: string, title: string, description: string, crumbs: { name: string; path: string }[]): HeadMeta => ({
  title, description: clip(description), canonical: abs(ctx, path), robots: null, ogType: 'website', image: ogImage(ctx), jsonLd: [breadcrumbs(ctx, crumbs)],
});
const withRobots = (indexable: boolean, h: HeadMeta): HeadMeta => (indexable ? h : { ...h, robots: NOINDEX });
const college = [{ name: SITE_NAME, path: '/' }];
const proHome = [{ name: SITE_NAME, path: '/' }, { name: 'Pro', path: '/pro/matches' }];

/** Player slugs for links (the leaders view carries ids). */
async function slugs(db: Db, ids: string[]): Promise<Map<string, string>> {
  return new Map((ids.length ? await selectIn<any>(db, 'college_players', 'id,slug', 'id', [...new Set(ids)]) : []).filter((p) => p.slug).map((p) => [p.id, p.slug]));
}

export function makeExtraSeo(db: Db) {
  return {
    async conferences(season: number) {
      const cs = await q.conferences(db, { season });
      return { season, conferences: cs };
    },
    /** /leaders: goals, assists and points for men and women, or the list the query asks for (leadersQuery). */
    /** Each list sorts every player of the season (about a second), so they are read together and kept: an answer up to
     *  LEADERS_STALE_MS old is served at once while a new one loads (2026-12-22: read one by one, the page took 7 s). */
    leaders(season: number, query: LeadersQuery = DEFAULT_LEADERS) {
      return memo(memoKey('seo:leaders', [season, leadersQueryString(query)]), async () => {
        const genders = query.gender ? [query.gender] : (['m', 'w'] as const);
        const stats = query.stat ? [query.stat] : query.kind === 'team' ? ['w'] : ['goals', 'assists', 'points'];
        const limit = genders.length * stats.length === 1 ? 50 : 25;
        const lists = await Promise.all(genders.flatMap((gender) => stats.map(async (stat) => {
          const r = await q.leaders(db, { season, gender, stat, kind: query.kind, division: query.division ?? undefined, limit }, true);
          return { gender, stat: r.stat, rows: r.rows as any[], min_sample: (r as { min_sample?: string | null }).min_sample ?? null };
        })));
        const sl = query.kind === 'team' ? new Map<string, string>() : await slugs(db, lists.flatMap((l) => l.rows.map((r) => r.player_id)));
        return { season, query, lists, slugs: sl };
      }, { stale: LEADERS_STALE_MS });
    },
    players(season: number) {
      return memo(memoKey('seo:players', season), async () => {
        const lists: { gender: 'm' | 'w'; rows: any[] }[] = await Promise.all((['m', 'w'] as const).map(async (gender) => ({ gender, rows: (await q.leaders(db, { season, gender, stat: 'minutes', limit: 100 }, true)).rows as any[] })));
        return { season, lists, slugs: await slugs(db, lists.flatMap((l) => l.rows.map((r) => r.player_id))) };
      }, { stale: LEADERS_STALE_MS });
    },
    transfers(season: number) {
      return memo(memoKey('seo:transfers', season), async () => {
        const lists: { gender: 'm' | 'w'; rows: any[] }[] = await Promise.all((['m', 'w'] as const).map(async (gender) => ({ gender, rows: (await q.transfersFeed(db, { season, gender, limit: 100 })).rows as any[] })));
        return { season, lists };
      }, { stale: LEADERS_STALE_MS });
    },
    async coach(id: string) {
      const d = await q.coach(db, id);
      return d ? { ...d, extras: await coachExtras(db, d) } : null;
    },
    async proTeams() {
      const [m, w] = await Promise.all([pro.teamsList(db, { gender: 'm', scope: 'us' }), pro.teamsList(db, { gender: 'w', scope: 'us' })]);
      return { m, w };
    },
    async proRankings() {
      const [us, world, women] = await Promise.all([proElo(db, { gender: 'm', country: 'USA', limit: 50 }), proElo(db, { gender: 'm', limit: 50 }), proElo(db, { gender: 'w', country: 'USA', limit: 30 })]);
      return { us, world, women };
    },
    async proCoach(id: number) {
      const d = await pro.proCoach(db, id);
      return d ? { ...d, results: await proCoachResults(db, d) } : null;
    },
    /** The /rankings page's live RPI and Plaibook Elo (Division I, top 25 each, men's and women's). */
    collegeRatings() {
      return memo('seo:college-ratings', () => Promise.all((['m', 'w'] as const).map(async (gender) => {
        const [r, e] = await Promise.all([rpiTable(db, { gender, division: 'd1', limit: 25 }), collegeElo(db, { gender, division: 'd1', limit: 25 })]);
        return { gender, rpi: r.rows as any[], elo: e.rows as any[] };
      })), { stale: LEADERS_STALE_MS });
    },
    /** Referees (migration 187): the busiest this season, and one referee's page. */
    async proReferees() {
      const base = { league: null, season: null, current: true, q: null, min: 5, sort: 'matches', limit: 100, offset: 0 };
      const [m, w] = await Promise.all([proRefereeList(db, { ...base, gender: 'm' }), proRefereeList(db, { ...base, gender: 'w', limit: 40 })]);
      return { m, w };
    },
    proReferee: (slug: string) => proReferee(db, slug),
    async collegeReferees(season: number) {
      const base = { season, division: null, q: null, min: 5, sort: 'games', limit: 100, offset: 0 };
      const [m, w] = await Promise.all([collegeRefereeList(db, { ...base, gender: 'm' }), collegeRefereeList(db, { ...base, gender: 'w' })]);
      return { season, m, w };
    },
    collegeReferee: (slug: string) => collegeReferee(db, slug),
    /** The last finished week's Team of the Week, Division I men's and women's. */
    async tournament(season: number) {
      const [nm, nw, cm, cw, calendar] = await Promise.all([ncaaBracketFor(db, season, 'm'), ncaaBracketFor(db, season, 'w'), conferenceTournaments(db, season, 'm'), conferenceTournaments(db, season, 'w'), collegeCalendars(db, season)]);
      return { season, ncaa: { m: nm, w: nw }, conferences: { m: cm.tournaments, w: cw.tournaments }, calendar };
    },
    /** The US playoffs page (/pro/playoffs?league=). */
    proPlayoffs: (league: string) => proPlayoffs(db, league),
    async collegeTotw(season: number) {
      const [m, w] = await Promise.all((['m', 'w'] as const).map((gender) => collegeTeamOfWeek(db, { season, gender, division: 'd1', week: null, conference: null })));
      return { season, m: m!, w: w! };
    },
    /** The coaches and referees sitemap, the same rules as the pages' robots tags (2026-12-14): college head coaches
     *  of the last two seasons with enough games in charge; pro coaches at a club in the sitemap scope
     *  (src/seo/pro/scope.ts) with enough clubs and trophies (both limits in src/seo/coaches.ts); pro referees with 10+ matches who work mostly in a scoped league; college referees with 5+. */
    async sitemapCoaches(): Promise<SitemapEntry[]> {
      const season = Math.max(...(await selectAll<any>(db, 'college_coach_seasons', 'season', (qq) => qq.order('season', { ascending: false }).limit(1))).map((r) => r.season), 0);
      const scopeTeams = [...new Set((await selectAll<any>(db, 'pro_league_teams', 'team_id', (qq) => qq.in('league_id', SITEMAP_LEAGUE_IDS).gte('season', firstSitemapSeason()).order('team_id'))).map((r) => r.team_id as number))];
      const [c, p] = await Promise.all([
        selectAll<any>(db, 'college_coach_seasons', 'coach_id,title,is_head', (qq) => qq.gte('season', season - 1).eq('is_head', true).order('coach_id')).then((rows) => rows.filter(isHeadRow)),
        selectIn<any>(db, 'pro_coaches', 'id', 'team_id', scopeTeams, (qq) => qq.order('id')),
      ]);
      const proIds = [...new Set(p.map((r) => r.id as number))];
      const [career, trophies] = await Promise.all([
        selectIn<any>(db, 'pro_coach_career', 'coach_id,team_id,team_name', 'coach_id', proIds),
        selectIn<any>(db, 'pro_trophies', 'subject_id,place', 'subject_id', proIds, (qq) => qq.eq('subject', 'coach')),
      ]);
      const clubs = new Map<number, Set<string>>();
      for (const r of career) { const k = clubs.get(r.coach_id) ?? new Set<string>(); k.add(String(r.team_id ?? r.team_name)); clubs.set(r.coach_id, k); }
      const won = new Map<number, number>();
      for (const t of trophies) if (/^winner$/i.test(t.place ?? '')) won.set(t.subject_id, (won.get(t.subject_id) ?? 0) + 1);
      const pro = proIds.filter((id) => enoughProFacts(clubs.get(id)?.size ?? 0, won.get(id) ?? 0)).sort((a, b) => a - b);
      const [pr, cr] = await Promise.all([
        selectAll<any>(db, 'pro_referees', 'slug', (qq) => qq.gte('matches', 10).in('main_league', SITEMAP_LEAGUE_IDS).order('slug')).catch(() => []),
        selectAll<any>(db, 'college_referees', 'slug', (qq) => qq.gte('games', 5).order('slug')).catch(() => []),
      ]);
      const heads = (await selectIn<any>(db, 'college_coach_seasons', 'coach_id,program_id,season,title,is_head', 'coach_id', [...new Set(c.map((r) => r.coach_id as string))], (qq) => qq.eq('is_head', true))).filter(isHeadRow);
      const stats = new Map((await selectIn<any>(db, 'college_team_season_stats', 'program_id,season,w,l,t', 'program_id', [...new Set(heads.map((h) => h.program_id as string))])).map((t) => [`${t.program_id}|${t.season}`, t]));
      const records = new Map<string, any[]>();
      for (const h of heads) records.set(h.coach_id, [...(records.get(h.coach_id) ?? []), stats.get(`${h.program_id}|${h.season}`)]);
      return [...[...records].filter(([, rs]) => enoughCoachGames(rs)).map(([id]) => id).sort().map((id) => ({ path: `/coaches/${id}` })), ...pro.map((id) => ({ path: `/pro/coaches/${id}` })),
        ...pr.map((r) => ({ path: `/pro/referees/${r.slug}` })), ...cr.map((r) => ({ path: `/referees/${r.slug}` }))];
    },
  };
}
export type ExtraSeo = ReturnType<typeof makeExtraSeo>;
type P<K extends keyof ExtraSeo> = NonNullable<Awaited<ReturnType<ExtraSeo[K]>>>;

// ---------- college ----------
export function conferencesHead(d: P<'conferences'>, ctx: HeadContext) {
  return page(ctx, '/conferences', `College Soccer Conferences and Standings ${d.season}${SUFFIX}`, `All ${d.conferences.length} NCAA soccer conferences for ${d.season}, Division I to III, men's and women's: members, table leaders and full standings.`, [...college, { name: 'Conferences', path: '/conferences' }]);
}
export function conferencesBody(d: P<'conferences'>, ctx: HeadContext) {
  const parts: string[] = [];
  for (const div of ['d1', 'd2', 'd3']) {
    const list = d.conferences.filter((c) => c.division === div);
    if (!list.length) continue;
    parts.push(`<h2>Division ${div === 'd1' ? 'I' : div === 'd2' ? 'II' : 'III'}</h2><ul>${list.map((c) => {
      const top = (['m', 'w'] as const).map((g) => (c.table[g]?.top?.[0] ? `${G[g]} leader ${esc(c.table[g]!.top[0].name)}` : null)).filter(Boolean).join('; ');
      const members = (['m', 'w'] as const).filter((g) => c.members[g]).map((g) => `${c.members[g]} ${G[g].toLowerCase()}`).join(', ');
      return `<li>${c.ncaa_seo ? a(conferencePath(c.ncaa_seo, d.season, ctx.currentSeason), c.name) : esc(c.name)}: ${esc(members)} teams${top ? `. ${top}` : ''}</li>`;
    }).join('')}</ul>`);
  }
  return wrapBody('conference', [...college, { name: 'Conferences', path: '/conferences' }], `<h1>College Soccer Conferences ${esc(d.season)}</h1><p>Every NCAA soccer conference, with its members and who leads the table. Open one for its standings, matches, players and teams.</p>${parts.join('')}`);
}

// ---------- leaders ----------
/** The /leaders filters the server render follows (2026-12-21: crawlers and AI readers get the list a link asks for,
 *  not always the default). The same parameters as the app (ui/src/pages/rankings/LeadersView.tsx): kind (player or
 *  team), stat, per90=1, division (d1/d2/d3) and gender (m/w). Anything unknown is the default. */
export interface LeadersQuery { kind: 'player' | 'team'; stat: string | null; division: 'd1' | 'd2' | 'd3' | null; gender: 'm' | 'w' | null }
export const DEFAULT_LEADERS: LeadersQuery = { kind: 'player', stat: null, division: null, gender: null };
const PER90: Record<string, string> = { goals: 'goals_p90', assists: 'assists_p90', points: 'points_p90', shots: 'shots_p90', sog: 'sog_p90', saves: 'saves_p90' };
const KEEPER_STATS = new Set(['gaa', 'save_pct', 'saves', 'saves_p90', 'ga', 'shutouts', 'clean_sheets', 'gk_minutes', 'pct_gaa', 'pct_save_pct']);

export function leadersQuery(raw: unknown): LeadersQuery {
  const get = (k: string) => { const v = (raw as Record<string, unknown> | null | undefined)?.[k]; return typeof v === 'string' ? v : null; };
  const kind = get('kind') === 'team' ? 'team' : 'player';
  const allow = kind === 'team' ? q.TEAM_STATS : q.PLAYER_STATS;
  const asked = get('stat');
  let stat = asked && allow.includes(asked) ? asked : null;
  // Per 90 reads the per-90 version of the stat (goals when none is named), as the app does.
  if (kind === 'player' && get('per90') === '1' && PER90[stat ?? 'goals']) stat = PER90[stat ?? 'goals']!;
  const div = get('division'), g = get('gender');
  return { kind, stat, division: div === 'd1' || div === 'd2' || div === 'd3' ? div : null, gender: g === 'm' || g === 'w' ? g : null };
}
const isDefaultLeaders = (lq: LeadersQuery) => lq.kind === 'player' && !lq.stat && !lq.division && !lq.gender;
/** The query's canonical form (fixed order, defaults left out): the cache key and the canonical link. */
export function leadersQueryString(lq: LeadersQuery, season?: number, currentSeason?: number): string {
  const p = new URLSearchParams();
  if (lq.kind === 'team') p.set('kind', 'team');
  if (lq.stat) p.set('stat', lq.stat);
  if (lq.division) p.set('division', lq.division);
  if (lq.gender) p.set('gender', lq.gender);
  if (season && currentSeason && season !== currentSeason) p.set('season', String(season));
  return p.toString();
}
/** "Women's Division I", "Division II", "Men's" or "" for the scope of a leaders list. */
const leadersScope = (lq: LeadersQuery) => [lq.gender ? G[lq.gender] : null, lq.division ? divisionLabel(lq.division) : null].filter(Boolean).join(' ');
const leaderName = (r: any, kind: 'player' | 'team') => (kind === 'team' ? r.program_name : r.display_name) as string;
/** "Goals against average" as a heading: "Goals Against Average" (small words stay lower case). */
const titleCase = (s: string) => s.split(' ').map((w, i) => (i > 0 && /^(per|of|in|by|vs|and|for|at|the)$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');

export function leadersHead(d: P<'leaders'>, ctx: HeadContext) {
  const lq = d.query ?? DEFAULT_LEADERS;
  const crumbs = [...college, { name: 'Leaders', path: '/leaders' }];
  if (isDefaultLeaders(lq)) {
    const top = d.lists.find((l) => l.gender === 'm' && l.stat === 'goals')?.rows[0];
    return page(ctx, '/leaders', `College Soccer Stat Leaders ${d.season}: Goals, Assists, Points${SUFFIX}`, `NCAA soccer leaders for ${d.season}, men's and women's, every division${top ? `. ${top.display_name} of ${top.program_name} leads the men in goals with ${top.goals}` : ''}.`, crumbs);
  }
  const qs = leadersQueryString(lq, d.season, ctx.currentSeason);
  const path = `/leaders${qs ? `?${qs}` : ''}`;
  const scope = leadersScope(lq);
  const team = lq.kind === 'team' ? 'Team ' : '';
  const first = d.lists[0];
  const def = first ? seoStat(lq.kind, first.stat) : null;
  const what = lq.stat && def ? titleCase(def.label) : lq.kind === 'team' ? 'Wins' : 'Goals, Assists, Points';
  const title = lq.stat
    ? `${scope ? `${scope} ` : ''}College Soccer ${team}${what} Leaders ${d.season}${SUFFIX}`
    : `${scope ? `${scope} ` : ''}College Soccer ${team}Stat Leaders ${d.season}: ${what}${SUFFIX}`;
  const top = first?.rows[0];
  const lead = top && def && first ? `. ${leaderName(top, lq.kind)}${lq.kind === 'player' && top.program_name ? ` of ${top.program_name}` : ''} leads${lq.gender ? '' : ` the ${first.gender === 'w' ? 'women' : 'men'}`} with ${formatStat(def, top[first.stat])}${lq.stat ? '' : ` ${def.label.toLowerCase()}`}` : '';
  const description = `NCAA ${scope ? `${scope.replace("Men's", "men's").replace("Women's", "women's")} ` : ''}soccer ${lq.kind === 'team' ? 'team ' : ''}leaders in ${what.toLowerCase()} for ${d.season}${lq.gender ? '' : ", men's and women's"}${lq.division ? '' : ', every division'}${lead}.`;
  return page(ctx, path, title, description, crumbs);
}
/** Links to every list in LEADER_LINK_STATS x LEADER_LINK_SCOPES, one line per gender and division. */
function leaderLinks(): string {
  const lines = LEADER_LINK_SCOPES.map((s) => `<li>${esc(`${G[s.gender]} ${divisionLabel(s.division)}`)}: ${LEADER_LINK_STATS.map((st) => a(leaderLinkPath(st, s.division, s.gender), seoStat('player', st).label)).join(' · ')}</li>`);
  return `<h2>More leader lists</h2><ul>${lines.join('')}</ul>`;
}
export function leadersBody(d: P<'leaders'>, ctx: HeadContext) {
  const lq = d.query ?? DEFAULT_LEADERS;
  const crumbs = [...college, { name: 'Leaders', path: '/leaders' }];
  const list = (l: P<'leaders'>['lists'][number]) => {
    const def = seoStat(lq.kind, l.stat);
    const keeper = lq.kind === 'player' && KEEPER_STATS.has(l.stat) && l.stat !== 'gk_minutes';
    const heading = `${lq.division ? `${G[l.gender]} ${divisionLabel(lq.division)}` : G[l.gender]} ${lq.kind === 'team' ? 'team ' : ''}${def.label.toLowerCase()}`;
    const cols = lq.kind === 'team' ? ['#', 'Team', def.label, 'Games'] : ['#', 'Player', 'Team', def.label, 'Games', ...(keeper ? ['Minutes in goal'] : [])];
    const team = (r: any) => (r.school_seo ? a(teamPath({ school_seo: r.school_seo, gender: r.gender }, d.season, ctx.currentSeason), r.program_name) : esc(r.program_name));
    const rows = l.rows.map((r, i) => tr(lq.kind === 'team'
      ? [n(i + 1), team(r), esc(formatStat(def, r[l.stat])), n(r.gp)]
      : [n(i + 1), d.slugs.get(r.player_id) ? a(playerPath(d.slugs.get(r.player_id)!), r.display_name) : esc(r.display_name), team(r), esc(formatStat(def, r[l.stat])), n(r.gp), ...(keeper ? [n(r.gk_minutes)] : [])]));
    return `<h2>${esc(heading.charAt(0).toUpperCase() + heading.slice(1))}</h2>${l.min_sample ? `<p>${esc(`Players with ${l.min_sample}.`)}</p>` : ''}${table(`${heading} leaders ${d.season}`, cols, rows)}`;
  };
  if (isDefaultLeaders(lq)) {
    return wrapBody('rankings', crumbs, `<h1>College Soccer Leaders ${esc(d.season)}</h1><p>Goals, assists and points across every NCAA division, men's and women's. Every other stat, per 90 and by position or class, is on the page.</p>${d.lists.map(list).join('')}${leaderLinks()}`);
  }
  const scope = leadersScope(lq);
  const what = lq.stat ? titleCase(seoStat(lq.kind, lq.stat).label) : lq.kind === 'team' ? 'Wins' : 'Goals, Assists and Points';
  const h1 = `${scope ? `${scope} ` : 'College Soccer '}${lq.kind === 'team' ? 'Team ' : ''}${what} Leaders ${d.season}`;
  const intro = `<p>${esc(`NCAA soccer${lq.division ? `, ${divisionLabel(lq.division)}` : ', every division'}${lq.gender ? `, ${G[lq.gender].toLowerCase()}` : ", men's and women's"}.`)} ${a('/leaders', 'All leaders')}.</p>`;
  return wrapBody('rankings', crumbs, `<h1>${esc(h1)}</h1>${intro}${d.lists.map(list).join('')}${leaderLinks()}`);
}

export function playersHead(d: P<'players'>, ctx: HeadContext) {
  return page(ctx, '/players', `College Soccer Players ${d.season}${SUFFIX}`, `Every NCAA soccer player who has played in ${d.season}, men's and women's: minutes, goals, assists and points per 90, PPG and PPS.`, [...college, { name: 'Players', path: '/players' }]);
}
export function playersBody(d: P<'players'>, ctx: HeadContext) {
  const lists = d.lists.map((l) => `<h2>${G[l.gender]} players, most minutes</h2><ul>${l.rows.map((r) => `<li>${d.slugs.get(r.player_id) ? a(playerPath(d.slugs.get(r.player_id)!), r.display_name) : esc(r.display_name)}, ${r.school_seo ? a(teamPath({ school_seo: r.school_seo, gender: r.gender }, d.season, ctx.currentSeason), r.program_name) : esc(r.program_name)}: ${esc(r.minutes)} minutes, ${many(r.goals, 'goal')}, ${many(r.assists, 'assist')}</li>`).join('')}</ul>`).join('');
  return wrapBody('rankings', [...college, { name: 'Players', path: '/players' }], `<h1>College Soccer Players ${esc(d.season)}</h1>${lists}`);
}

export function transfersHead(d: P<'transfers'>, ctx: HeadContext) {
  const total = d.lists.reduce((s, l) => s + l.rows.length, 0);
  return page(ctx, '/transfers', `College Soccer Transfers ${d.season}${SUFFIX}`, `NCAA soccer players at a new school in ${d.season}, men's and women's: where they came from and what they have done since${total ? ` (${total} latest moves listed)` : ''}.`, [...college, { name: 'Transfers', path: '/transfers' }]);
}
export function transfersBody(d: P<'transfers'>, ctx: HeadContext) {
  const side = (s: any, season: number) => (s ? (s.seo ? a(teamPath({ school_seo: s.seo, gender: s.gender }, season, ctx.currentSeason), s.name) : esc(s.name)) : 'another school');
  const lists = d.lists.map((l) => `<h2>${G[l.gender]} transfers</h2><ul>${l.rows.map((r) => `<li>${r.player.slug ? a(playerPath(r.player.slug), r.player.name) : esc(r.player.name)}: ${side(r.from, r.from_season)} to ${side(r.to, r.to_season)}${r.line?.gp ? ` (${many(r.line.gp, 'game')}, ${many(r.line.goals, 'goal')}, ${many(r.line.assists, 'assist')})` : ''}</li>`).join('')}</ul>`).join('');
  return wrapBody('rankings', [...college, { name: 'Transfers', path: '/transfers' }], `<h1>College Soccer Transfers ${esc(d.season)}</h1><p>Players found at a new school this season, matched across rosters by name, hometown and bio.</p>${lists}`);
}

/** College pages go to search once the coach has enough games in charge; an assistant's is a name and a title. */
export const isIndexableCoach = (d: P<'coach'>) => enoughCoachGames(d.seasons.filter((s) => s.is_head).map((s) => s.record));
export function coachHead(d: P<'coach'>, id: string, ctx: HeadContext) {
  const s = d.seasons[0];
  return withRobots(isIndexableCoach(d), page(ctx, `/coaches/${id}`, `${d.coach.name}${s?.program ? `, ${s.program.name} soccer` : ''}${SUFFIX}`, `${d.coach.name}: ${s?.title ?? 'coach'}${s?.program ? ` at ${s.program.name}` : ''}${d.head_record ? `, ${d.head_record.w}-${d.head_record.l}-${d.head_record.t} as head coach over ${many(d.head_record.seasons, 'season')}` : ''}.`, [...college, { name: d.coach.name, path: `/coaches/${id}` }]));
}
export function coachBody(d: P<'coach'>, id: string, ctx: HeadContext) {
  return wrapBody('team', [...college, { name: d.coach.name, path: `/coaches/${id}` }], `<h1>${esc(d.coach.name)}</h1>${coachSections(d, d.extras, ctx.currentSeason)}`);
}

// ---------- pro ----------
export function proTeamsHead(d: P<'proTeams'>, ctx: HeadContext) {
  const n2 = d.m.groups.reduce((s, g) => s + g.teams.length, 0);
  return page(ctx, '/pro/teams', `US Pro Soccer Clubs: MLS, USL, NWSL and More${SUFFIX}`, `Every club in the US leagues we follow, ${n2} men's clubs and the women's: MLS, USL Championship, League One, MLS NEXT Pro, the NWSL and USL Super League.`, [...proHome, { name: 'Teams', path: '/pro/teams' }]);
}
export function proTeamsBody(d: P<'proTeams'>) {
  const groups = [...d.m.groups, ...d.w.groups].map((g) => `<h2>${a(proPaths.league(g.league.slug), g.league.name)}</h2><ul>${g.teams.map((t) => `<li>${a(proPaths.team(t.slug), t.name)}</li>`).join('')}</ul>`).join('');
  return wrapBody('pro', [...proHome, { name: 'Teams', path: '/pro/teams' }], `<h1>US Pro Soccer Clubs</h1>${groups}`);
}

export function proRankingsHead(d: P<'proRankings'>, ctx: HeadContext) {
  const top = d.us.rows[0];
  return page(ctx, '/pro/rankings', `Club Soccer Rankings: Plaibook Elo${SUFFIX}`, `Plaibook Elo for every professional club from every result since 2023${top ? `. Top US club: ${top.team.name}, ${top.rating}` : ''}.`, [...proHome, { name: 'Rankings', path: '/pro/rankings' }]);
}
export function proRankingsBody(d: P<'proRankings'>) {
  const t = (title: string, rows: any[], world: boolean) => table(title, ['#', 'Club', world ? 'Country' : 'World rank', 'Rating'], rows.map((r) => tr([n(r.rank), r.team.slug ? a(proPaths.team(r.team.slug), r.team.name) : esc(r.team.name), world ? esc(r.country ?? '') : n(r.world_rank), n(r.rating)])));
  return wrapBody('pro', [...proHome, { name: 'Rankings', path: '/pro/rankings' }], `<h1>Club Rankings: Plaibook Elo</h1><p>Our own rating, worked out from every club result since 2023 in every competition we follow.</p><h2>US men's clubs</h2>${t('US clubs', d.us.rows, false)}<h2>World</h2>${t('World', d.world.rows, true)}<h2>US women's clubs</h2>${t('US women\'s clubs', d.women.rows, false)}`);
}

/** A pro coach page needs a few clubs or trophies: one club and nothing else is a single line. */
export const isIndexableProCoach = (d: Pick<P<'proCoach'>, 'career' | 'trophies'>) => enoughProFacts(proCoachClubs(d), d.trophies.length);
export function proCoachHead(d: P<'proCoach'>, id: number, ctx: HeadContext) {
  const now = d.career.find((c) => c.current);
  return withRobots(isIndexableProCoach(d), page(ctx, `/pro/coaches/${id}`, `${d.coach.name}${now ? `, ${now.team.name} coach` : ''}${SUFFIX}`, `${d.coach.name}${now ? `, in charge of ${now.team.name}` : ''}${d.trophies.length ? `, ${many(d.trophies.length, 'trophy').replace('trophys', 'trophies')} as coach` : ''}. Every club managed, with dates.`, [...proHome, { name: d.coach.name, path: `/pro/coaches/${id}` }]));
}
export function proCoachBody(d: P<'proCoach'>, id: number) {
  const career = d.career.map((c) => `<li>${c.team.slug ? a(proPaths.team(c.team.slug), c.team.name) : esc(c.team.name)}: ${esc(month(c.start) ?? 'unknown')} to ${esc(month(c.end) ?? 'now')}</li>`).join('');
  const trophies = d.trophies.map((t) => `<li>${esc(t.league)}${t.country ? `, ${esc(t.country)}` : ''} ${esc(t.season)}</li>`).join('');
  return wrapBody('pro', [...proHome, { name: d.coach.name, path: `/pro/coaches/${id}` }], `<h1>${esc(d.coach.name)}</h1><p>${proCoachSummary(d).map(esc).join(' ')}</p>${career ? `<h2>Career</h2><ul>${career}</ul>` : ''}${trophies ? `<h2>Trophies as coach</h2><ul>${trophies}</ul>` : ''}${proCoachResultsBody(d, d.results)}`);
}

// ---------- referees ----------
const pct = (v: number | null | undefined) => (v == null ? '' : `${Math.round(Number(v) * 100)}%`);
const dec = (v: number | null | undefined, d = 2) => (v == null ? '' : Number(v).toFixed(d));

export function proRefereesHead(d: P<'proReferees'>, ctx: HeadContext) {
  const top = d.m.rows[0];
  return page(ctx, '/pro/referees', `Soccer Referee Stats: Cards, Penalties, VAR${SUFFIX}`, `Referees in every competition we follow this season: cards, penalties, fouls and VAR checks a match, and how often the home side wins${top ? `. ${top.name} has refereed ${top.matches} matches` : ''}.`, [...proHome, { name: 'Referees', path: '/pro/referees' }]);
}
export function proRefereesBody(d: P<'proReferees'>) {
  const t = (title: string, rows: any[]) => table(title, ['Referee', 'Country', 'Matches', 'Cards a match', 'Penalties a match', 'Home wins'], rows.map((r) => tr([a(`/pro/referees/${r.slug}`, r.name), esc(r.country ?? ''), n(r.matches), esc(dec(r.cards_pg)), esc(dec(r.pens_pg)), esc(pct(r.home_pct))])));
  return wrapBody('pro', [...proHome, { name: 'Referees', path: '/pro/referees' }], `<h1>Referee Stats</h1><p>Every referee with five or more matches this season, from the referee named on each match and its card, penalty and VAR events.</p><h2>Men's</h2>${t("Men's referees", d.m.rows)}${d.w.rows.length ? `<h2>Women's</h2>${t("Women's referees", d.w.rows)}` : ''}`);
}
export function proRefereeHead(d: P<'proReferee'>, slug: string, ctx: HeadContext) {
  const c = d.career, main = d.seasons[0]?.league?.name;
  return page(ctx, `/pro/referees/${slug}`, `${d.referee.name}, Referee Stats${SUFFIX}`, `${d.referee.name}${d.referee.country ? ` (${d.referee.country})` : ''}${main ? `, mostly ${main}` : ''}: ${c.matches} matches, ${dec(c.cards_pg)} cards and ${dec(c.pens_pg)} penalties a match, home side wins ${pct(c.home_pct)}.`, [...proHome, { name: 'Referees', path: '/pro/referees' }, { name: d.referee.name, path: `/pro/referees/${slug}` }]);
}
export function proRefereeBody(d: P<'proReferee'>, slug: string) {
  const c = d.career;
  const seasons = table('By competition and season', ['Competition', 'Season', 'Matches', 'Cards a match', 'Average'], d.seasons.slice(0, 30).map((s: any) => tr([s.league ? a(proPaths.league(s.league.slug), s.league.name) : '', n(s.season), n(s.matches), esc(dec(s.cards_pg)), esc(dec(s.average?.cards_pg))])));
  const recent = d.recent.slice(0, 15).map((x: any) => `<li>${a(proPaths.match(x.match.slug), `${x.match.home.name} ${x.match.home.score ?? ''}-${x.match.away.score ?? ''} ${x.match.away.name}`)}, ${esc(x.match.league?.name ?? '')}${x.yellow != null ? `: ${many(x.yellow, 'yellow card')}` : ''}</li>`).join('');
  return wrapBody('pro', [...proHome, { name: 'Referees', path: '/pro/referees' }, { name: d.referee.name, path: `/pro/referees/${slug}` }], `<h1>${esc(d.referee.name)}</h1><p>${esc(c.matches)} matches in our records: ${esc(dec(c.cards_pg))} cards (average ${esc(dec(d.peer?.cards_pg))}), ${esc(dec(c.pens_pg))} penalties and ${esc(dec(c.fouls_pg, 1))} fouls a match; the home side won ${esc(pct(c.home_pct))}.</p>${seasons}${recent ? `<h2>Latest matches</h2><ul>${recent}</ul>` : ''}`);
}

export function collegeRefereesHead(d: P<'collegeReferees'>, ctx: HeadContext) {
  return page(ctx, '/referees', `College Soccer Referee Stats ${d.season}${SUFFIX}`, `NCAA soccer referees in ${d.season}, men's and women's: cards, fouls and penalty kicks a game and how often the home side wins, from the box scores that name them.`, [...college, { name: 'Referees', path: '/referees' }]);
}
export function collegeRefereesBody(d: P<'collegeReferees'>) {
  const t = (title: string, rows: any[]) => table(title, ['Referee', 'Games', 'Cards a game', 'Fouls a game', 'Home wins'], rows.map((r) => tr([a(`/referees/${r.slug}`, r.name), n(r.games), esc(dec(r.cards_pg)), esc(dec(r.fouls_pg, 1)), esc(pct(r.home_pct))])));
  return wrapBody('rankings', [...college, { name: 'Referees', path: '/referees' }], `<h1>College Soccer Referees ${esc(d.season)}</h1><p>Referees with five or more games this season whose box scores name them.</p>${d.m.rows.length ? `<h2>Men's</h2>${t("Men's referees", d.m.rows)}` : ''}${d.w.rows.length ? `<h2>Women's</h2>${t("Women's referees", d.w.rows)}` : ''}`);
}
export function collegeRefereeHead(d: P<'collegeReferee'>, slug: string, ctx: HeadContext) {
  const c = d.career;
  return page(ctx, `/referees/${slug}`, `${d.referee.name}, College Soccer Referee${SUFFIX}`, `${d.referee.name}: ${c.games} college games, ${dec(c.cards_pg)} cards and ${dec(c.fouls_pg, 1)} fouls a game, home side wins ${pct(c.home_pct)}.`, [...college, { name: 'Referees', path: '/referees' }, { name: d.referee.name, path: `/referees/${slug}` }]);
}
export function collegeRefereeBody(d: P<'collegeReferee'>, slug: string) {
  const c = d.career;
  const recent = d.recent.slice(0, 15).map((x: any) => `<li>${a(`/matches/${x.match.id}`, `${x.match.away.name} ${x.match.away.score ?? ''} at ${x.match.home.name} ${x.match.home.score ?? ''}`)}, ${esc(x.match.game_date)}</li>`).join('');
  return wrapBody('rankings', [...college, { name: 'Referees', path: '/referees' }, { name: d.referee.name, path: `/referees/${slug}` }], `<h1>${esc(d.referee.name)}</h1><p>${esc(c.games)} games in our records: ${esc(dec(c.cards_pg))} cards (average ${esc(dec(d.peer?.cards_pg))}) and ${esc(dec(c.fouls_pg, 1))} fouls a game; the home side won ${esc(pct(c.home_pct))}.</p>${recent ? `<h2>Latest games</h2><ul>${recent}</ul>` : ''}`);
}

// ---------- team of the week ----------
const POSW: Record<string, string> = { G: 'Goalkeeper', D: 'Defender', M: 'Midfielder', F: 'Forward' };
// ---------- NCAA tournament and conference tournaments ----------
export function tournamentHead(d: P<'tournament'>, ctx: HeadContext) {
  const champs = (['m', 'w'] as const).map((g) => d.ncaa[g]?.bracket.champion ? `${G[g].toLowerCase()} champion ${d.ncaa[g]!.bracket.champion!.name}` : null).filter(Boolean);
  const decided = d.conferences.m.filter((t) => t.champion).length + d.conferences.w.filter((t) => t.champion).length;
  // Where the season stands (src/college/calendar.ts): before the tournaments the description says when they start.
  const cal: CollegeCalendar | undefined = (d as any).calendar?.m;
  const when = cal && (cal.phase === 'preseason' || cal.phase === 'regular') && cal.next ? ` The ${cal.next.label.toLowerCase()} start ${cal.next.on}.` : cal?.phase === 'conference_tournaments' ? ' The conference tournaments are on now.' : '';
  return page(ctx, '/tournament', `NCAA Soccer Tournament ${d.season}: Bracket, Conference Tournaments and Odds${SUFFIX}`,
    `The ${d.season} NCAA Division I soccer tournaments, men's and women's: the bracket with every result, each conference tournament and its champion (${decided} decided), and every team's chances${champs.length ? `; ${champs.join(', ')}` : ''}.${when}`,
    [...college, { name: 'NCAA tournament', path: '/tournament' }]);
}
export function tournamentBody(d: P<'tournament'>) {
  const team = (t: BracketTeam | null, g: 'm' | 'w') => (!t ? 'TBD' : `${t.seed ? `(${esc(t.seed)}) ` : ''}${t.seo ? a(teamPath({ school_seo: t.seo, gender: g }), t.name ?? '') : esc(t.name ?? 'TBD')}`);
  const parts: string[] = [];
  for (const g of ['m', 'w'] as const) {
    const n = d.ncaa[g];
    if (n) {
      parts.push(`<h2>${G[g]} NCAA tournament bracket</h2>${n.bracket.champion ? `<p>Champion: ${team(n.bracket.champion, g)}.</p>` : ''}`);
      for (const r of n.bracket.rounds) {
        const games = r.games.filter((x): x is NonNullable<typeof x> => !!x && !!(x.home || x.away));
        if (!games.length) continue;
        parts.push(`<h3>${esc(r.label)}</h3><ul>${games.map((x) => `<li>${team(x.home, g)} ${x.status === 'final' ? esc(`${x.home?.score ?? ''}-${x.away?.score ?? ''}`) : 'v'} ${team(x.away, g)}${x.status === 'final' && x.shootout ? ' (penalties)' : ''}${x.id ? ` ${a(`/matches/${x.id}`, 'match')}` : ''}</li>`).join('')}</ul>`);
      }
    }
    const confs = d.conferences[g];
    if (confs.length) {
      parts.push(`<h2>${G[g]} conference tournaments</h2>${table(`${G[g]} conference tournaments`, ['Conference', 'Champion', 'Final'], confs.map((t) => tr([
        a(`/conferences/${t.conference.id}?tab=tournament`, t.conference.short ?? t.conference.name),
        t.champion ? team(t.champion, g) : esc(t.status === 'done' ? 'Decided on penalties' : t.status === 'live' ? 'Under way' : 'Not started'),
        t.final && t.status === 'done' ? `${team(t.final.home, g)} ${esc(`${t.final.home?.score ?? ''}-${t.final.away?.score ?? ''}`)} ${team(t.final.away, g)}${t.final.shootout ? ' (penalties)' : ''}` : '',
      ])))}`);
    }
  }
  return wrapBody('rankings', [...college, { name: 'NCAA tournament', path: '/tournament' }], `<h1>NCAA Soccer Tournament ${esc(d.season)}</h1><p>The Division I men's and women's tournaments: the bracket with every result, each conference tournament with its champion (who takes the automatic bid), and every team's chances, played out thousands of times with Plaibook Elo.</p>${parts.join('') || '<p>The field is announced after the conference tournaments. Until then, see every team\'s chances of making it.</p>'}`);
}

// ---------- the US pro playoffs (MLS Cup Playoffs, NWSL) ----------
export function proPlayoffsHead(d: NonNullable<P<'proPlayoffs'>>, ctx: HeadContext) {
  const path = `/pro/playoffs${d.key === 'mls' ? '' : `?league=${d.key}`}`;
  const champ = d.calendar.champion?.name ?? null;
  const fav = d.odds?.find((o) => o.alive);
  const where = champ ? `${champ} won ${d.key === 'mls' ? 'MLS Cup' : 'the title'}.` : d.calendar.current ? `Now: ${d.calendar.current.label}.` : '';
  return page(ctx, path, `${d.season} ${d.title}: Bracket, Schedule and Odds${SUFFIX}`,
    `The ${d.season} ${d.title}: the seeded bracket with every series and result, the schedule, and each team's chances of reaching every round${fav && !champ ? ` (favourite: ${fav.team.name}, ${Math.round((fav.rounds[fav.rounds.length - 1] ?? 0) * 100)}%)` : ''}. ${where}`.trim(),
    [...proHome, { name: d.title, path }]);
}
export function proPlayoffsBody(d: NonNullable<P<'proPlayoffs'>>) {
  const team = (t: { name: string | null; seed: number | null; id: string | null } | null) => (!t ? 'TBD' : `${t.seed ? `(${esc(t.seed)}) ` : ''}${esc(t.name ?? 'TBD')}`);
  const parts: string[] = [];
  if (d.calendar.champion) parts.push(`<p>Champion: ${esc(d.calendar.champion.name ?? '')}.</p>`);
  for (const r of d.bracket?.rounds ?? []) {
    const games = r.games.filter((x): x is NonNullable<typeof x> => !!x && !!(x.home || x.away));
    if (!games.length) continue;
    parts.push(`<h2>${esc(r.label)}</h2><ul>${games.map((x) => `<li>${team(x.home)} ${x.home?.score != null ? esc(`${x.home.score}-${x.away?.score ?? ''}`) : 'v'} ${team(x.away)}${x.series ? ' (series)' : x.pens ? ' (penalties)' : ''}${x.to ? ` ${a(x.to, 'match')}` : ''}</li>`).join('')}</ul>`);
  }
  if (d.odds?.length) parts.push(`<h2>Chances by round</h2>${table(`${d.title} chances`, ['Team', ...d.odds_labels], d.odds.filter((o) => o.alive).map((o) => tr([esc(o.team.name ?? ''), ...o.rounds.map((v) => esc(`${Math.round(v * 100)}%`))])))}`);
  return wrapBody('pro', [...proHome, { name: d.title, path: '/pro/playoffs' }], `<h1>${esc(d.season)} ${esc(d.title)}</h1><p>The bracket with every series and result, the schedule and each team's chances, the rest of the bracket played out 20,000 times with Plaibook Elo.</p>${parts.join('') || '<p>The bracket appears when the regular season ends.</p>'}`);
}

export function collegeTotwHead(d: P<'collegeTotw'>, ctx: HeadContext) {
  const best = d.m.xi.find((x: any) => x.best);
  return page(ctx, '/team-of-the-week', `College Soccer Team of the Week${d.m.week ? `, week of ${d.m.week}` : ''}${SUFFIX}`, `The best-rated XI of the week in NCAA Division I soccer, men's and women's, from Plaibook's box-score ratings${best ? `. Player of the week: ${best.name} (${best.team?.name ?? ''}), ${Number(best.rating).toFixed(1)}` : ''}.`, [...college, { name: 'Team of the week', path: '/team-of-the-week' }]);
}
export function collegeTotwBody(d: P<'collegeTotw'>) {
  const t = (label: string, x: { week: string | null; xi: any[] }) => (x.xi.length ? `<h2>${label}${x.week ? `, week of ${esc(x.week)}` : ''}</h2>${table(`${label} team of the week`, ['Position', 'Player', 'School', 'Rating'], x.xi.map((p: any) => tr([esc(POSW[p.pos] ?? p.pos), p.player_id ? a(`/players/${p.player_id}`, p.name) : esc(p.name), esc(p.team?.name ?? ''), esc(Number(p.rating).toFixed(1))])))}` : '');
  return wrapBody('rankings', [...college, { name: 'Team of the week', path: '/team-of-the-week' }], `<h1>College Soccer Team of the Week</h1><p>Each week's best-rated XI in a 4-3-3, from Plaibook ratings of every box score: goals, assists, shots on goal, saves, clean sheets, cards and the result.</p>${t("Division I men's", d.m)}${t("Division I women's", d.w)}`);
}

/** Appended to the /rankings page: live RPI and Plaibook Elo, Division I. */
export function collegeRatingsBody(d: P<'collegeRatings'>): string {
  const team = (p: { name: string; seo: string | null }, g: 'm' | 'w') => (p.seo ? a(teamPath({ school_seo: p.seo, gender: g }), p.name) : esc(p.name));
  return d.map((x) => `${x.rpi.length ? `<h2>${G[x.gender]} Division I RPI (live)</h2>${table(`${G[x.gender]} Division I RPI`, ['#', 'Team', 'Record', 'RPI'], x.rpi.map((r) => tr([n(r.rank), team(r.program, x.gender), esc(`${r.record.w}-${r.record.l}-${r.record.t}`), n(r.rpi, 4)])))}` : ''}${x.elo.length ? `<h2>${G[x.gender]} Division I Plaibook Elo</h2>${table(`${G[x.gender]} Division I Plaibook Elo`, ['#', 'Team', 'Rating'], x.elo.map((r) => tr([n(r.division_rank), team(r.program, x.gender), n(r.rating)])))}` : ''}`).join('');
}
