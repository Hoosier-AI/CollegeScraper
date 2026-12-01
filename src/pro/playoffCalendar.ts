// Pure: where a US pro playoff stands (src/pro/playoffFormats.ts), so plaibook.live shows it only while it is on, as
// the college calendar (src/college/calendar.ts) does for the NCAA tournament. Built from the season's playoff
// fixtures and its bracket; before any are known, the typical date of the final stands in.
import { roundRank, type CupFixture, type CupKnockout } from './bracket.js';
import { roundKey, type PlayoffFormat, type PlayoffRound, type ProPlayoffCalendar } from './playoffFormats.js';

/** The America/New_York day of an instant (the site's day). */
export const etDay = (iso: string | number | Date) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const addDays = (day: string, n: number) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

export interface CalendarInput {
  format: PlayoffFormat; season: number; current: boolean;
  fixtures: CupFixture[]; knockout: CupKnockout;
  now?: number;
}

/** The final's day: its fixture, else the season's known date, else the format's usual one. */
export function finalDay(format: PlayoffFormat, season: number, fixtures: CupFixture[]): { on: string; known: boolean } {
  const f = fixtures.filter((x) => x.status !== 'cancelled' && roundRank(x.round).size === 2 && roundRank(x.round).stage === 'knockout').sort((a, b) => a.kickoff.localeCompare(b.kickoff))[0];
  if (f) return { on: etDay(f.kickoff), known: true };
  return { on: format.finalOn[season] ?? `${season}-${format.finalFallback}`, known: false };
}

export function proPlayoffCalendar(input: CalendarInput): ProPlayoffCalendar {
  const { format: f, season, knockout: k } = input;
  const now = input.now ?? Date.now();
  const today = etDay(now);
  const playoff = input.fixtures.filter((x) => x.status !== 'cancelled' && roundRank(x.round).stage === 'knockout' && f.labels[roundRank(x.round).size!]);
  const sizeOf = (x: CupFixture) => roundRank(x.round).size!;
  // The ties of each round, as the bracket and the preliminary lists have them.
  const tiesBy = new Map<string, { status: string | null }[]>();
  for (const r of k.bracket?.rounds ?? []) tiesBy.set(r.label, r.games.filter(Boolean) as { status: string | null }[]);
  for (const p of k.preliminary) tiesBy.set(p.label, p.games);
  const top = playoff.length ? Math.max(...playoff.map(sizeOf)) : Math.max(...Object.keys(f.labels).map(Number));
  const sizes = Object.keys(f.labels).map(Number).filter((n) => n <= top).sort((a, b) => b - a);
  const rounds: PlayoffRound[] = sizes.map((size) => {
    const label = f.labels[size]!;
    const games = playoff.filter((x) => sizeOf(x) === size).sort((a, b) => a.kickoff.localeCompare(b.kickoff));
    const ties = tiesBy.get(label) ?? [];
    // How many ties the round has: the bracket's rounds are full (size / 2); a preliminary one has what is listed.
    const expected = size <= f.bracketSize ? size / 2 : ties.length;
    const done = ties.filter((t) => t.status === 'final').length;
    const live = games.filter((x) => x.status === 'live').length;
    const first = games[0] ? etDay(games[0].kickoff) : null, last = games.length ? etDay(games[games.length - 1]!.kickoff) : null;
    const state: PlayoffRound['state'] = live ? 'live' : expected > 0 && done >= expected ? 'done' : first && first <= today ? 'on' : 'upcoming';
    return { key: roundKey(label), label, size, first, last, ties: Math.max(expected, ties.length), ties_done: done, games: games.length, games_done: games.filter((x) => x.status === 'final').length, live, state };
  });
  const fin = finalDay(f, season, input.fixtures);
  const firstGame = playoff.length ? etDay(playoff.reduce((a, b) => (a.kickoff < b.kickoff ? a : b)).kickoff) : null;
  const window = { starts_on: firstGame ? addDays(firstGame, -f.leadDays) : null, ends_on: addDays(fin.on, 2) };
  const champ = k.bracket?.champion ?? null;
  const teamOf = new Map<number, { slug: string | null }>();
  for (const x of playoff) for (const s of [x.home, x.away]) if (s.id != null) teamOf.set(s.id, { slug: s.slug ?? null });
  const champion = champ?.id ? { id: Number(champ.id), name: champ.name, slug: teamOf.get(Number(champ.id))?.slug ?? null, logo: champ.logo } : null;
  const current = rounds.find((r) => r.state !== 'done') ?? null;
  let phase: string;
  if (!playoff.length) phase = today > window.ends_on ? 'done' : 'regular';
  else if (champion) phase = today > window.ends_on ? 'done' : roundKey(f.labels[2]!);
  else phase = current?.key ?? 'done';
  const promote = input.current && !!playoff.length && phase !== 'done' && !!window.starts_on && today >= window.starts_on && today <= window.ends_on;
  const upcoming = playoff.filter((x) => x.status === 'scheduled' && Date.parse(x.kickoff) >= now - 3 * 3600_000).sort((a, b) => a.kickoff.localeCompare(b.kickoff));
  const nx = upcoming[0];
  const next = nx ? { round: f.labels[sizeOf(nx)]!, on: etDay(nx.kickoff), games: upcoming.filter((x) => etDay(x.kickoff) === etDay(nx.kickoff)).length } : null;
  return {
    key: f.key, title: f.title, short: f.short, season, phase, promote, window,
    current, next, rounds, champion,
    games_today: playoff.filter((x) => etDay(x.kickoff) === today).length,
    source: playoff.length ? 'fixtures' : 'typical',
  };
}
