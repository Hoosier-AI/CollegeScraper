// Which season a school's roster page or feed says it is, and whether a roster read is complete enough to remove
// players it no longer lists (writeRoster's pruning).
//
// Why: between the season flip (July 1, src/jobs/seasons.ts) and the day a school publishes its new roster, the
// undated /sports/{slug}/roster page (and some feeds) still show last season's squad. Read as the new season, those
// players were written under it and stayed there. Pages say which season they show: Sidearm titles the page
// "2026 Men's Soccer Roster" (also og:title and the season picker's selected option; the JSON feed and the page's
// embedded roster carry season.title), WMT names "2026-27" (season.name in the page state, og:title).
import type { Roster } from '../../model.js';
import { isPastSeason } from './sidearm/common.js';

/** A complete read lists at least this many named players (a squad's starting eleven); fewer never removes anyone. */
export const MIN_FULL_ROSTER = 11;

/** The fall season a label names: its first year. "2026 Men's Soccer Roster" → 2026, "2026-27" → 2026,
 *  "Men's Soccer 2025-2026" → 2025. Null when it names no year. */
export function seasonFromLabel(label: unknown): number | null {
  if (typeof label !== 'string' && typeof label !== 'number') return null;
  const m = String(label).match(/(?:^|\D)((?:19|20)\d{2})(?!\d)/);
  return m ? Number(m[1]) : null;
}

const decode = (s: string) => s.replace(/&#0*39;|&#x0*27;|&apos;/gi, "'").replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();

/** The content of a <meta property="og:title"> (either attribute order), or null. */
function ogTitle(html: string): string | null {
  // The content's own quote closes it: WMT writes content="Men's Soccer 2026-27" with a bare apostrophe.
  const m = html.match(/<meta\b[^>]*\bproperty=["']og:title["'][^>]*\bcontent=(["'])(.*?)\1/i)
    ?? html.match(/<meta\b[^>]*\bcontent=(["'])(.*?)\1[^>]*\bproperty=["']og:title["']/i);
  return m ? decode(m[2]!) : null;
}

/** The document's own <title> (the first one; inline SVGs carry their own <title> later in the page). */
function docTitle(html: string): string | null {
  const m = html.match(/<title\b[^>]*>([^<]*)<\/title>/i);
  return m ? decode(m[1]!) : null;
}

/** The season a Sidearm roster page shows: the season picker's selected entry ("/sports/mens-soccer/roster/2026",
 *  "2026 Men's Soccer Roster"), else a page title that is about a roster. Null when the page names none. */
export function sidearmRosterPageSeason(html: string): number | null {
  if (!html) return null;
  for (const m of html.matchAll(/<option\b([^>]*)>([^<]{0,160})/gi)) {
    const attrs = m[1] ?? '';
    if (!/\bselected\b/i.test(attrs)) continue;
    const value = attrs.match(/\bvalue=["']([^"']*)["']/i)?.[1] ?? '';
    const fromUrl = value.match(/\/roster\/((?:19|20)\d{2})(?!\d)/);
    if (fromUrl) return Number(fromUrl[1]);
    const text = decode(m[2] ?? '');
    if (/roster/i.test(text)) { const s = seasonFromLabel(text); if (s != null) return s; }
  }
  for (const t of [ogTitle(html), docTitle(html)]) {
    if (t && /roster/i.test(t)) { const s = seasonFromLabel(t); if (s != null) return s; }
  }
  return null;
}

/** The season a WMT roster page shows: the roster entry's season ("2026-27") in the page state, else og:title. */
export function wmtRosterPageSeason(root: unknown, html: string): number | null {
  const data = root && typeof root === 'object' && !Array.isArray(root) ? (root as Record<string, unknown>).data : null;
  if (data && typeof data === 'object') {
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      if (!/-roster$/.test(key) || !value || typeof value !== 'object') continue;
      const season = (value as Record<string, unknown>).season;
      if (season && typeof season === 'object') {
        const s = seasonFromLabel((season as Record<string, unknown>).name) ?? seasonFromLabel((season as Record<string, unknown>).slug);
        if (s != null) return s;
      }
    }
  }
  return seasonFromLabel(ogTitle(html)) ?? null;
}

/** A page or feed that names a season other than the one asked for is not that season's roster: last season's
 *  squad still up after the flip (the bug this guards), or a newer roster served at an older season's address. */
export function namesOtherSeason(named: number | null | undefined, season: number): boolean {
  return named != null && named !== season;
}

/**
 * A read complete enough to remove the season's players it does not list: the current season, at least 11 named
 * players, and the season confirmed: read from a season-dated page or feed (`dated`), or naming this very season.
 * The undated fallback that names no season never removes anyone.
 */
export function isFullSeasonRead(roster: Roster, season: number, now: Date = new Date()): boolean {
  if (isPastSeason(season, now)) return false;
  if (namesOtherSeason(roster.season, season)) return false;
  if (!roster.dated && roster.season !== season) return false;
  const named = roster.players.filter((p) => /\p{L}/u.test(`${p.firstName ?? ''}${p.lastName ?? ''}`)).length;
  return named >= MIN_FULL_ROSTER;
}
