// The US pro playoffs plaibook.live treats like the NCAA tournament: a page, chances by round, a place in the menu
// and on Home while they are on (src/pro/playoffCalendar.ts), posts in the hub. One entry per competition; the source
// (API-Football) names the rounds by size ("Round of 16", "Quarter-finals"), the format says what each is called and
// how it is played.

export type PlayoffKey = 'mls' | 'nwsl';

export interface PlayoffFormat {
  key: PlayoffKey;
  league: number;
  slug: string;
  gender: 'm' | 'w';
  /** "MLS Cup Playoffs". */
  title: string;
  /** "MLS". */
  short: string;
  /** Each knockout round's name by its size (teams in the round). Rounds not listed keep the generic name. */
  labels: Record<number, string>;
  /** Teams in the bracket's first full round (MLS Round One 16, NWSL quarterfinals 8): the chances start there. */
  bracketSize: number;
  /** Rounds played as a series: size -> games (best of). The rest are single games. */
  bestOf: Record<number, number>;
  /** Two conferences, each with its own half of the bracket (seeds from each conference's table). */
  conferences: boolean;
  /** When the final is usually played, by season (MM-DD fallback when a season is not listed). */
  finalOn: Record<number, string>;
  finalFallback: string;
  /** Days the playoffs are first shown before the first playoff game (the field is set). */
  leadDays: number;
}

export const PLAYOFF_FORMATS: Record<PlayoffKey, PlayoffFormat> = {
  mls: {
    key: 'mls', league: 253, slug: 'usa-major-league-soccer', gender: 'm', title: 'MLS Cup Playoffs', short: 'MLS',
    labels: { 32: 'Wild Card', 16: 'Round One', 8: 'Conference Semifinals', 4: 'Conference Finals', 2: 'MLS Cup' },
    bracketSize: 16,
    // Round One is best of three; a game level after 90 minutes goes straight to a shootout.
    bestOf: { 16: 3 },
    conferences: true,
    finalOn: { 2025: '2025-12-06', 2026: '2026-12-18' },
    finalFallback: '12-06',
    leadDays: 3,
  },
  nwsl: {
    key: 'nwsl', league: 254, slug: 'usa-nwsl-women', gender: 'w', title: 'NWSL Playoffs', short: 'NWSL',
    labels: { 8: 'Quarterfinals', 4: 'Semifinals', 2: 'NWSL Championship' },
    bracketSize: 8,
    bestOf: {},
    conferences: false,
    finalOn: { 2025: '2025-11-22', 2026: '2026-11-21' },
    finalFallback: '11-22',
    leadDays: 3,
  },
};

export const formatOf = (key: string | null | undefined): PlayoffFormat | null => (key && key in PLAYOFF_FORMATS ? PLAYOFF_FORMATS[key as PlayoffKey] : null);
export const formatForLeague = (league: number): PlayoffFormat | null => Object.values(PLAYOFF_FORMATS).find((f) => f.league === league) ?? null;
/** What the chances are of: reaching each round after the first bracket round, then winning it all. */
export const oddsLabels = (f: PlayoffFormat): string[] => [...Object.keys(f.labels).map(Number).filter((n) => n < f.bracketSize).sort((a, b) => b - a).map((n) => f.labels[n]!), 'Champion'];
/** "Round One" -> "round_one": the calendar's phase key for a round. */
export const roundKey = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

// ---------- the /api/pro/playoffs answer (also /v1/site/pro/playoffs, read by the hub's post bots) ----------

export interface PlayoffTeam { id: number; name: string | null; slug: string | null; logo: string | null; seed: number | null; conference: string | null }

/** One game of the playoffs, for the schedule and results lists. */
export interface PlayoffGame {
  id: number; slug: string; kickoff: string; status: string;
  /** "Round One", "Conference Semifinals", "MLS Cup". */
  round: string; round_key: string;
  /** The conference both sides play in (null for the final, or a league without conferences). */
  conference: string | null;
  /** Game n of a series (null for a single game). */
  game_no: number | null; best_of: number | null;
  /** Games won in the series before this game, this game's home side first. */
  series_before: [number, number] | null;
  home: PlayoffTeam & { score: number | null }; away: PlayoffTeam & { score: number | null };
  pens: [number, number] | null; overtime: boolean;
  /** This game's winner (a shootout counts), null for a draw in a two-legged tie or a game not played. */
  winner: 'home' | 'away' | null;
  /** The game settled its tie: the side that went through. */
  advanced: number | null;
}

export interface PlayoffRound {
  key: string; label: string; size: number;
  /** ET days of its first and last game (null before its fixtures are known). */
  first: string | null; last: string | null;
  ties: number; ties_done: number; games: number; games_done: number; live: number;
  state: 'done' | 'live' | 'on' | 'upcoming';
}

export interface ProPlayoffCalendar {
  key: PlayoffKey; title: string; short: string; season: number;
  /** 'regular' before the playoffs, a round's key while they are on ('wild_card', 'round_one', ...), 'done' after. */
  phase: string;
  /** Show the playoffs in the menu, on Home and in posts: from `leadDays` before the first game to 2 days after the final. */
  promote: boolean;
  window: { starts_on: string | null; ends_on: string };
  /** The round being played (or next to start). */
  current: PlayoffRound | null;
  next: { round: string; on: string; games: number } | null;
  rounds: PlayoffRound[];
  champion: { id: number; name: string | null; slug: string | null; logo: string | null } | null;
  games_today: number;
  source: 'fixtures' | 'typical';
}

export interface PlayoffOdds {
  team: PlayoffTeam; alive: boolean;
  /** Chance of reaching each label in `odds_labels`, 0..1 (the last is winning it all). */
  rounds: number[];
}

export interface ProPlayoffs {
  key: PlayoffKey; title: string; short: string;
  league: { id: number; slug: string; name: string | null; logo: string | null };
  season: number;
  calendar: ProPlayoffCalendar;
  /** The bracket from the first full round (CupBracket, with seeds, series and the rounds' own names). */
  bracket: import('./bracket.js').CupBracket | null;
  /** Each half's name, top half first ("Eastern Conference", "Western Conference"). */
  halves: [string, string] | null;
  preliminary: { label: string; games: import('./bracket.js').CupGame[] }[];
  /** Games of the last 10 days, newest first, and of the next 10, soonest first. */
  recent: PlayoffGame[]; upcoming: PlayoffGame[];
  odds: PlayoffOdds[] | null; odds_labels: string[]; odds_updated_at: string | null;
  /** Out of season: last season's final. */
  last: { season: number; champion: PlayoffTeam | null; final: PlayoffGame | null } | null;
}
