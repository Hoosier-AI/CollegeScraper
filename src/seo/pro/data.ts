// What the /pro server-rendered pages and the pro sitemaps read. The page models come straight from
// src/pro/queries.ts (the same reads the app's /api/pro routes use); the sitemap lists only indexable pages.
import { memo, memoKey } from '../../pro/memo.js';
import type { Db } from '../../db/client.js';
import { selectAll, selectRange } from '../../db/client.js';
import * as Q from '../../pro/queries.js';
import type { SitemapEntry } from '../types.js';
import { isThinProLine, proPaths } from './pages.js';
import { SITEMAP_LEAGUE_IDS, firstSitemapSeason } from './scope.js';

export interface ProSeoData {
  home(date: string): ReturnType<typeof Q.home>;
  leagues(): ReturnType<typeof Q.leagues>;
  league(slug: string, season: number | null): ReturnType<typeof Q.league>;
  team(slug: string, season: number | null): ReturnType<typeof Q.team>;
  player(slug: string): ReturnType<typeof Q.player>;
  match(slug: string): ReturnType<typeof Q.match>;
  renamedSlug(kind: Q.ProKind, slug: string): Promise<string | null>;
  leaders(f: Q.LeadersFilter): ReturnType<typeof Q.leaders>;
  countries(): ReturnType<typeof Q.countries>;
  country(slug: string): ReturnType<typeof Q.country>;
  college(): ReturnType<typeof Q.collegeHub>;
  transfers(): ReturnType<typeof Q.transfersFeed>;
  abroad(): ReturnType<typeof Q.americansAbroad>;
  sitemapCountries(): Promise<SitemapEntry[]>;
  // sitemaps
  sitemapLeagues(): Promise<SitemapEntry[]>;
  countTeams(): Promise<number>;
  teams(offset: number, limit: number): Promise<SitemapEntry[]>;
  matchYears(): Promise<number[]>;
  countMatches(year: number): Promise<number>;
  matches(year: number, offset: number, limit: number): Promise<SitemapEntry[]>;
  countPlayers(): Promise<number>;
  players(offset: number, limit: number): Promise<SitemapEntry[]>;
}

const yearRange = (y: number) => ({ from: `${y}-01-01T00:00:00Z`, to: `${y + 1}-01-01T00:00:00Z` });
const LIST_TTL_MS = 6 * 3600_000;

type Row = { id: number; slug: string | null; updated_at: string | null };

export class DbProSeoData implements ProSeoData {
  constructor(private db: Db, private now: () => Date = () => new Date()) {}
  private lists = new Map<string, { at: number; rows: Promise<SitemapEntry[]> }>();

  /** One scoped list (teams / players), built once per LIST_TTL_MS: count and every file read the same rows. */
  private list(key: string, build: () => Promise<SitemapEntry[]>): Promise<SitemapEntry[]> {
    const hit = this.lists.get(key);
    if (hit && Date.now() - hit.at < LIST_TTL_MS) return hit.rows;
    const rows = build().catch((e) => { this.lists.delete(key); throw e; });
    this.lists.set(key, { at: Date.now(), rows });
    return rows;
  }

  /** Rows of `table` for these ids, 500 ids a request, one request at a time (the stats DB is shared). */
  private async byIds(table: string, ids: number[], apply: (q: any) => any): Promise<Row[]> {
    const out: Row[] = [];
    for (let i = 0; i < ids.length; i += 500) {
      const { data, error } = await apply(this.db.from(table).select('id,slug,updated_at').in('id', ids.slice(i, i + 500)));
      if (error) throw new Error(`sitemap ${table}: ${error.message}`);
      out.push(...((data ?? []) as Row[]));
    }
    return out.filter((r) => r.slug).sort((a, b) => a.id - b.id);
  }

  private scopedTeams(): Promise<SitemapEntry[]> {
    return this.list('teams', async () => {
      const links = await selectAll<{ team_id: number }>(this.db, 'pro_league_teams', 'team_id', (q) => q.in('league_id', SITEMAP_LEAGUE_IDS).gte('season', firstSitemapSeason(this.now())));
      const ids = [...new Set(links.map((l) => l.team_id))];
      const rows = await this.byIds('pro_teams', ids, (q) => q.not('profile_synced_at', 'is', null));
      return rows.map((r) => ({ path: proPaths.team(r.slug!), lastmod: r.updated_at }));
    });
  }

  private scopedPlayers(): Promise<SitemapEntry[]> {
    return this.list('players', async () => {
      const lines = await selectAll<{ player_id: number; apps: number | null; goals: number | null; assists: number | null }>(this.db, 'pro_player_season_stats', 'player_id,apps,goals,assists', (q) => q.in('league_id', SITEMAP_LEAGUE_IDS).gte('season', firstSitemapSeason(this.now())).gt('apps', 0));
      const byPlayer = new Map<number, typeof lines>();
      for (const l of lines) (byPlayer.get(l.player_id) ?? byPlayer.set(l.player_id, []).get(l.player_id)!).push(l);
      const ids = [...byPlayer].filter(([, ls]) => !isThinProLine(ls)).map(([id]) => id);
      // Same rule as the page's robots tag: indexable (nightly) and not hand-marked noindex.
      const rows = await this.byIds('pro_players', ids, (q) => q.eq('indexable', true).eq('noindex', false));
      return rows.map((r) => ({ path: proPaths.player(r.slug!), lastmod: r.updated_at }));
    });
  }

  home(date: string) { return Q.home(this.db, date); }
  leagues() { return Q.leagues(this.db); }
  league(slug: string, season: number | null) { return Q.league(this.db, slug, season); }
  team(slug: string, season: number | null) { return Q.team(this.db, slug, season); }
  player(slug: string) { return Q.player(this.db, slug); }
  match(slug: string) { return Q.match(this.db, slug); }
  renamedSlug(kind: Q.ProKind, slug: string) { return Q.renamedSlug(this.db, kind, slug); }
  leaders(f: Q.LeadersFilter) { return memo(memoKey('seo:pro-leaders', f), () => Q.leaders(this.db, f), { stale: 3 * 3600_000 }); }
  countries() { return Q.countries(this.db); }
  country(slug: string) { return Q.country(this.db, slug); }
  college() { return Q.collegeHub(this.db); }
  transfers() { return Q.transfersFeed(this.db, { limit: 100, us: true }); }
  abroad() { return Q.americansAbroad(this.db, { leaderboard: true }); }
  async sitemapCountries(): Promise<SitemapEntry[]> {
    return (await Q.countries(this.db)).filter((c) => c.leagues > 0).map((c) => ({ path: `/pro/countries/${c.slug}` }));
  }

  async sitemapLeagues(): Promise<SitemapEntry[]> {
    // Club competitions; the international ones are in the International sitemap.
    const rows = await selectAll<{ slug: string }>(this.db, 'pro_leagues', 'slug', (q) => q.eq('enabled', true).eq('scope', 'club').not('slug', 'is', null).order('priority'));
    return rows.map((r) => ({ path: proPaths.league(r.slug) }));
  }
  // Teams, matches and players in the sitemaps: only SITEMAP_LEAGUES over the last few seasons (scope.ts), and of
  // those only pages the page itself leaves indexable (a played club, a final with detail, an indexable player).
  async countTeams(): Promise<number> { return (await this.scopedTeams()).length; }
  async teams(offset: number, limit: number): Promise<SitemapEntry[]> { return (await this.scopedTeams()).slice(offset, offset + limit); }
  async matchYears(): Promise<number[]> {
    const out: number[] = [];
    for (let y = this.now().getUTCFullYear(); y >= firstSitemapSeason(this.now()); y -= 1) out.push(y);
    return out;
  }
  private finals(year: number, head = false) {
    const r = yearRange(year);
    return this.db.from('pro_fixtures').select('slug,updated_at', head ? { count: 'exact', head: true } : undefined)
      .in('league_id', SITEMAP_LEAGUE_IDS).eq('status', 'final').not('detail_fetched_at', 'is', null).not('slug', 'is', null)
      .gte('kickoff', r.from).lt('kickoff', r.to);
  }
  /** Finals with detail only: score-only finals and unplayed matches are noindex. */
  async countMatches(year: number): Promise<number> {
    if (year < firstSitemapSeason(this.now())) return 0;
    const { count, error } = await this.finals(year, true);
    if (error) throw new Error(`count pro matches: ${error.message}`);
    return count ?? 0;
  }
  async matches(year: number, offset: number, limit: number): Promise<SitemapEntry[]> {
    if (year < firstSitemapSeason(this.now())) return [];
    const rows = await selectRange<{ slug: string; updated_at: string | null }>(() => this.finals(year).order('id'), offset, limit, 'sitemap pro matches');
    return rows.map((x) => ({ path: proPaths.match(x.slug), lastmod: x.updated_at }));
  }
  async countPlayers(): Promise<number> { return (await this.scopedPlayers()).length; }
  async players(offset: number, limit: number): Promise<SitemapEntry[]> { return (await this.scopedPlayers()).slice(offset, offset + limit); }
}
