// The US pro playoffs (MLS Cup Playoffs, NWSL): the shapes /api/pro/playoffs and /api/meta's calendar.pro return
// (src/pro/playoffFormats.ts on the server).
export type PlayoffKey = 'mls' | 'nwsl';
export interface PlayoffTeam { id: number; name: string | null; slug: string | null; logo: string | null; seed: number | null; conference: string | null }
export interface PlayoffGame {
  id: number; slug: string; kickoff: string; status: string; round: string; round_key: string; conference: string | null;
  game_no: number | null; best_of: number | null; series_before: [number, number] | null;
  home: PlayoffTeam & { score: number | null }; away: PlayoffTeam & { score: number | null };
  pens: [number, number] | null; overtime: boolean; winner: 'home' | 'away' | null; advanced: number | null;
}
export interface PlayoffRound { key: string; label: string; size: number; first: string | null; last: string | null; ties: number; ties_done: number; games: number; games_done: number; live: number; state: 'done' | 'live' | 'on' | 'upcoming' }
export interface ProPlayoffCalendar {
  key: PlayoffKey; title: string; short: string; season: number; phase: string; promote: boolean;
  window: { starts_on: string | null; ends_on: string }; current: PlayoffRound | null; next: { round: string; on: string; games: number } | null;
  rounds: PlayoffRound[]; champion: { id: number; name: string | null; slug: string | null; logo: string | null } | null; games_today: number; source: 'fixtures' | 'typical';
}
export interface PlayoffOdds { team: PlayoffTeam; alive: boolean; rounds: number[] }

/** The playoff the Pro area promotes now: the one on for the chosen side (men MLS, women NWSL), else whichever is on. */
export function promotedPlayoff(pro: Partial<Record<PlayoffKey, ProPlayoffCalendar | null>> | null | undefined, gender: 'm' | 'w'): ProPlayoffCalendar | null {
  if (!pro) return null;
  const on = (['mls', 'nwsl'] as PlayoffKey[]).map((k) => pro[k]).filter((c): c is ProPlayoffCalendar => !!c?.promote);
  return on.find((c) => (gender === 'w') === (c.key === 'nwsl')) ?? on[0] ?? null;
}

const dayFmt = (d: string, o: Intl.DateTimeFormatOptions) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', ...o });
/** "Sat Dec 5" / "Sat–Sun" for a round's days. */
export function roundDays(first: string | null, last: string | null): string {
  if (!first) return '';
  if (!last || last === first) return dayFmt(first, { weekday: 'short', month: 'short', day: 'numeric' });
  const span = (Date.parse(last) - Date.parse(first)) / 86400_000;
  return span <= 3 ? `${dayFmt(first, { weekday: 'short' })}–${dayFmt(last, { weekday: 'short' })}` : `${dayFmt(first, { month: 'short', day: 'numeric' })}–${dayFmt(last, { month: 'short', day: 'numeric' })}`;
}
/** The one line the Home band and the page header say about where the playoffs stand. */
export function playoffLine(c: ProPlayoffCalendar, today: string): string {
  if (c.champion) return `${c.champion.name} win ${c.key === 'mls' ? 'MLS Cup' : 'the championship'}`;
  const cur = c.current;
  if (c.games_today && cur) return `${cur.label} today`;
  if (c.next) {
    const when = c.next.on === today ? 'today' : roundDays(c.next.on, c.next.on);
    const isGame3 = cur && cur.label === c.next.round && cur.ties_done > 0 && cur.state === 'on';
    return isGame3 ? `${c.next.round}: ${c.next.games} deciding game${c.next.games === 1 ? '' : 's'} ${when}` : `${c.next.round} ${when}`;
  }
  return cur ? `${cur.label}: ${cur.ties_done} of ${cur.ties} decided` : c.title;
}

/** A series game's line: before it ("Game 3, series level 1-1") or, once played, after it ("Dallas win the series 2-0"). */
export function seriesNote(g: PlayoffGame): string | null {
  if (!g.best_of || !g.game_no) return null;
  const b = g.series_before ?? [0, 0];
  const played = g.status === 'final';
  const s: [number, number] = played ? [b[0] + (g.winner === 'home' ? 1 : 0), b[1] + (g.winner === 'away' ? 1 : 0)] : [b[0], b[1]];
  const name = (side: 'home' | 'away') => (side === 'home' ? g.home.name : g.away.name) ?? 'TBD';
  const lead = s[0] > s[1] ? 'home' : 'away';
  if (played && g.advanced) return `Game ${g.game_no}, ${name(g.advanced === g.home.id ? 'home' : 'away')} win the series ${Math.max(...s)}-${Math.min(...s)}`;
  if (!s[0] && !s[1]) return `Game ${g.game_no}`;
  return `Game ${g.game_no}, ${s[0] === s[1] ? `series level ${s[0]}-${s[1]}` : `${name(lead)} lead the series ${Math.max(...s)}-${Math.min(...s)}`}`;
}
