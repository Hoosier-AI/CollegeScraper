// The college season's calendar (2026-12): where a date sits between the first kickoff and the College Cup, built
// from the real tournaments once they exist (the conference tournaments classify-postseason found, the NCAA bracket
// from NCAA.com) and from typical dates before that. One source for the site (the Home band, the nav badge, the
// tournament page's wording), the jobs' windows and the audit, instead of a date written into each of them.
//
// Phases, in order, for the season a date belongs to (seasonForDate: July 1 starts the next season):
//   preseason              July 1 to the day before the first regular-season game (Aug 10 by default)
//   regular                to the day before the first conference tournament game
//   conference_tournaments the conference tournaments (late October to mid-November)
//   selection              after the last conference final, until the NCAA first round (Selection Monday is in here)
//   ncaa                   first round to the quarterfinals
//   college_cup            the semifinals and the final
//   done                   after the final, to June 30
import type { Db } from '../db/client.js';
import { memo } from '../pro/memo.js';
import { eastern, seasonForDate, shiftIso } from '../jobs/seasons.js';
import { conferenceTournaments, ncaaBracketFor, type ConferenceTournamentSummary } from './tournaments.js';

export type CollegePhase = 'preseason' | 'regular' | 'conference_tournaments' | 'selection' | 'ncaa' | 'college_cup' | 'done';
/** The phases in which the site promotes the tournaments (Home band, nav badge, default tabs). */
export const PROMOTED_PHASES: ReadonlySet<CollegePhase> = new Set(['conference_tournaments', 'selection', 'ncaa', 'college_cup']);

/** Typical dates of a season, used before the real ones are known (and by the jobs' windows). */
export function typicalDates(season: number) {
  return {
    /** First regular-season games. */
    regular: `${season}-08-10`,
    /** First conference tournament games (2025: Oct 28; 2026: Oct 26). */
    conference: `${season}-10-25`,
    /** Selection Monday (2026: Nov 9). The NCAA bracket job starts watching NCAA.com from Nov 1. */
    selection: `${season}-11-09`,
    bracketWatchFrom: `${season}-11-01`,
    /** NCAA first round (2026: Nov 12 and 13). */
    ncaa: `${season}-11-12`,
    /** The College Cup (2026: Dec 3 to 5 women, Dec 11 to 13 men). */
    cup: `${season}-12-04`,
    /** The last possible final; nothing is played after it. */
    end: `${season}-12-20`,
  };
}

export interface CalendarInput {
  season: number;
  gender: 'm' | 'w';
  /** Today, Eastern. */
  today: string;
  conference: Pick<ConferenceTournamentSummary, 'status' | 'first' | 'last' | 'final'>[];
  ncaa: { first: string; last: string; rounds: { label: string; dates: string[]; played: number; total: number }[]; champion: string | null } | null;
}

export interface CollegeCalendar {
  season: number; gender: 'm' | 'w'; phase: CollegePhase;
  /** Whether the site promotes the tournaments now. */
  promote: boolean;
  /** The phase's dates (the conference tournaments' first and last day, the NCAA tournament's, ...). */
  window: { starts_on: string; ends_on: string | null };
  /** What comes next and when: the first conference tournament, Selection Monday, the first round, the College Cup, next season. */
  next: { phase: CollegePhase; on: string; label: string } | null;
  conference: { total: number; done: number; live: number; upcoming: number; finals_today: number; first: string | null; last: string | null };
  ncaa: { first: string; last: string; round: string | null; games_today: number; champion: string | null } | null;
  /** Whether the dates come from the real tournaments or are the typical ones. */
  source: 'tournaments' | 'typical';
}

const LABEL: Record<CollegePhase, string> = {
  preseason: 'Preseason', regular: 'Regular season', conference_tournaments: 'Conference tournaments', selection: 'Selection Monday',
  ncaa: 'NCAA tournament', college_cup: 'College Cup', done: 'Season over',
};

/** The College Cup = the last two rounds of the bracket (semifinals and final), by position: the later rounds have no
 *  dates until NCAA.com schedules them, so a round with no date yet is still that round (2026-11-30: with the
 *  semifinals undated, the quarterfinals read as the College Cup). */
const cupStart = (ncaa: NonNullable<CalendarInput['ncaa']>): string | null => {
  const semis = ncaa.rounds.length >= 2 ? ncaa.rounds[ncaa.rounds.length - 2]! : null;
  return semis?.dates.length ? [...semis.dates].sort()[0]! : null;
};
const finalDate = (ncaa: NonNullable<CalendarInput['ncaa']>): string | null => {
  const f = ncaa.rounds.at(-1);
  return f?.dates.length ? [...f.dates].sort().at(-1)! : null;
};

/** Pure: the calendar for one season and gender on one day. Tests: tests/college-calendar.test.ts. */
export function collegeCalendar(input: CalendarInput): CollegeCalendar {
  const { season, gender, today, ncaa } = input;
  const t = typicalDates(season);
  const confs = input.conference;
  const confFirst = confs.length ? confs.map((c) => c.first).sort()[0]! : null;
  const confLast = confs.length ? confs.map((c) => c.last).sort().at(-1)! : null;
  const real = !!confFirst || !!ncaa;
  // The real dates where there are tournaments, the typical ones otherwise. A season whose conference tournaments
  // are all over but whose bracket is not out yet gets Selection Monday from the typical date (never before the
  // last conference final).
  const confStart = confFirst ?? t.conference;
  const ncaaFirst = ncaa?.first ?? (confLast && confLast >= t.ncaa ? shiftIso(confLast, 3) : t.ncaa);
  const selection = ncaa ? shiftIso(ncaa.first, -3) : (confLast ? shiftIso(confLast, 1) : t.selection);
  // The last date the bracket knows (its scheduled games); the College Cup and the end are never before it.
  const lastKnown = ncaa?.last ?? null;
  const after = (typical: string) => (lastKnown && typical <= lastKnown ? shiftIso(lastKnown, 1) : typical);
  const cup = (ncaa && cupStart(ncaa)) ?? after(t.cup);
  const end = (ncaa && finalDate(ncaa)) ?? after(t.end);
  const todaySeason = seasonForDate(new Date(`${today}T12:00:00Z`));

  let phase: CollegePhase;
  if (season < todaySeason) phase = 'done';
  else if (season > todaySeason) phase = 'preseason';
  else if (today < t.regular) phase = 'preseason';
  else if (today < confStart) phase = 'regular';
  else if (today < selection || (today <= (confLast ?? '') && !ncaa)) phase = 'conference_tournaments';
  else if (today < ncaaFirst) phase = 'selection';
  else if (today < cup) phase = 'ncaa';
  else if (today <= end) phase = 'college_cup';
  else phase = 'done';

  const windows: Record<CollegePhase, { starts_on: string; ends_on: string | null }> = {
    preseason: { starts_on: `${season}-07-01`, ends_on: shiftIso(t.regular, -1) },
    regular: { starts_on: t.regular, ends_on: shiftIso(confStart, -1) },
    conference_tournaments: { starts_on: confStart, ends_on: confLast ?? shiftIso(selection, -1) },
    selection: { starts_on: selection, ends_on: shiftIso(ncaaFirst, -1) },
    ncaa: { starts_on: ncaaFirst, ends_on: shiftIso(cup, -1) },
    college_cup: { starts_on: cup, ends_on: end },
    done: { starts_on: shiftIso(end, 1), ends_on: `${season + 1}-06-30` },
  };
  const order: CollegePhase[] = ['preseason', 'regular', 'conference_tournaments', 'selection', 'ncaa', 'college_cup', 'done'];
  const i = order.indexOf(phase);
  let next: CollegeCalendar['next'] = null;
  if (phase === 'done') {
    const n = typicalDates(season + 1);
    next = { phase: 'regular', on: n.regular, label: `${season + 1} season` };
  } else {
    const np = order[i + 1]!;
    // From the regular season the next thing worth naming is the first conference tournament; after the College Cup, nothing.
    if (np !== 'done') next = { phase: np, on: windows[np].starts_on, label: LABEL[np] };
  }

  const finalsToday = confs.filter((c) => c.final?.date === today).length;
  const liveRound = ncaa ? (ncaa.rounds.find((r) => r.played < r.total)?.label ?? ncaa.rounds.at(-1)?.label ?? null) : null;
  return {
    season, gender, phase, promote: PROMOTED_PHASES.has(phase) && season === todaySeason, window: windows[phase], next,
    conference: {
      total: confs.length, done: confs.filter((c) => c.status === 'done').length, live: confs.filter((c) => c.status === 'live').length,
      upcoming: confs.filter((c) => c.status === 'upcoming').length, finals_today: finalsToday, first: confFirst, last: confLast,
    },
    ncaa: ncaa ? { first: ncaa.first, last: ncaa.last, round: ncaa.champion ? null : liveRound, games_today: ncaa.rounds.reduce((n, r) => n + r.dates.filter((d) => d === today).length, 0), champion: ncaa.champion } : null,
    source: real ? 'tournaments' : 'typical',
  };
}

/** The calendar for one season and gender from the stored tournaments (memoized five minutes). */
export async function collegeCalendarFor(db: Db, season: number, gender: 'm' | 'w', today = eastern().date): Promise<CollegeCalendar> {
  return memo(`college-calendar:${season}:${gender}:${today}`, async () => {
    // The typical dates when the tournament reads fail (a database without migration 208, a timeout): the page and
    // the nav must never fail because the calendar did.
    const [confs, ncaa] = await Promise.all([
      conferenceTournaments(db, season, gender).catch(() => ({ season, gender, tournaments: [] as ConferenceTournamentSummary[] })),
      ncaaBracketFor(db, season, gender).catch(() => null),
    ]);
    return collegeCalendar({
      season, gender, today,
      conference: confs.tournaments.map((c) => ({ status: c.status, first: c.first, last: c.last, final: c.final })),
      ncaa: ncaa ? {
        first: ncaa.first ?? `${season}-11-12`, last: ncaa.last ?? `${season}-12-20`, champion: ncaa.bracket.champion?.name ?? null,
        rounds: ncaa.bracket.rounds.map((r) => { const games = r.games.filter((g): g is NonNullable<typeof g> => !!g && !!(g.home || g.away)); return { label: r.label, dates: games.map((g) => g.date).filter((d): d is string => !!d), played: games.filter((g) => g.status === 'final').length, total: games.length }; }),
      } : null,
    });
  }, { fresh: 5 * 60_000 });
}

/** Both genders at once, for /api/meta. */
export async function collegeCalendars(db: Db, season: number): Promise<{ m: CollegeCalendar; w: CollegeCalendar }> {
  const [m, w] = await Promise.all([collegeCalendarFor(db, season, 'm'), collegeCalendarFor(db, season, 'w')]);
  return { m, w };
}
