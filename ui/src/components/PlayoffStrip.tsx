// While a US playoff is on (calendar.pro on /api/meta), a team's page says where it stands (its series, its next game,
// its chance of the next round and of the title) and a playoff match's page says which game of the series it is.
// Reads /api/pro/playoffs (shared cache with the playoffs page); nothing when no playoff is on or the team is not in it.
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Network } from 'lucide-react';
import { api, qs } from '../lib/api';
import { useFilters } from '../lib/filters';
import { seriesNote, type PlayoffGame, type PlayoffKey, type PlayoffOdds, type ProPlayoffCalendar } from '../lib/playoffs';

interface Data { key: PlayoffKey; title: string; calendar: ProPlayoffCalendar; recent: PlayoffGame[]; upcoming: PlayoffGame[]; odds: PlayoffOdds[] | null; odds_labels: string[] }
const pct = (v: number | undefined) => (v == null ? null : v >= 0.995 ? '>99%' : v < 0.005 ? '<1%' : `${Math.round(v * 100)}%`);
const when = (iso: string) => new Date(iso).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }) + ' ET';
const LEAGUE: Record<PlayoffKey, number> = { mls: 253, nwsl: 254 };

function usePlayoffs(leagueId: number | null | undefined) {
  const { calendar } = useFilters();
  const key = (Object.keys(LEAGUE) as PlayoffKey[]).find((k) => LEAGUE[k] === leagueId) ?? null;
  const on = !!key && !!calendar?.pro?.[key]?.promote;
  const q = useQuery({ queryKey: ['pro-playoffs', key, ''], queryFn: () => api<Data>(`/api/pro/playoffs${qs({ league: key! })}`), enabled: on, staleTime: 120_000 });
  return on ? q.data ?? null : null;
}

/** Team page: "MLS Cup Playoffs · Round One, Game 3 Wed 7:30 PM ET v LAFC · series 1-1 · 18% to reach MLS Cup". */
export function TeamPlayoffStrip({ teamId, leagueIds }: { teamId: number; leagueIds: number[] }) {
  const lid = leagueIds.find((id) => id === 253 || id === 254) ?? null;
  const d = usePlayoffs(lid);
  if (!d) return null;
  const mine = (g: PlayoffGame) => g.home.id === teamId || g.away.id === teamId;
  const odds = d.odds?.find((o) => o.team.id === teamId);
  const next = d.upcoming.find(mine), last = d.recent.find(mine);
  if (!odds && !next && !last) return null;
  const bits: string[] = [];
  if (odds && !odds.alive) bits.push('Out');
  else if (d.calendar.champion?.id === teamId) bits.push('Champion');
  if (next) {
    const opp = next.home.id === teamId ? next.away : next.home;
    const sb: [number, number] | null = next.series_before ? (next.home.id === teamId ? next.series_before : [next.series_before[1], next.series_before[0]]) : null;
    bits.push(`${next.round}${next.game_no ? `, Game ${next.game_no}` : ''} ${when(next.kickoff)} v ${opp.name ?? 'TBD'}`);
    if (sb && (sb[0] || sb[1])) bits.push(sb[0] === sb[1] ? `series level ${sb[0]}-${sb[1]}` : `${sb[0] > sb[1] ? 'leads' : 'trails'} the series ${sb[0]}-${sb[1]}`);
  } else if (last && odds?.alive) {
    // After its last game: through (it settled the tie for this team), or a series still on.
    if (last.advanced === teamId) bits.push(`Through: won the ${last.round}`);
    else { const n = seriesNote(last); if (n) bits.push(`${last.round}: ${n.replace(/^Game \d+, /, '')}, Game ${(last.game_no ?? 0) + 1} to come`); }
  }
  if (odds?.alive) {
    const i = d.odds_labels.length - 2;
    const reach = odds.rounds[i], win = odds.rounds[i + 1];
    if (reach != null && d.odds_labels[i]) bits.push(`${pct(reach)} to reach ${d.odds_labels[i]}`);
    if (win != null) bits.push(`${pct(win)} to win it`);
  }
  return (
    <Link to={`/pro/playoffs${d.key === 'mls' ? '' : '?league=nwsl'}`} className="frame flex items-center gap-3 px-3.5 py-2.5 text-sm hover:bg-field-800" data-testid="team-playoff-strip">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-pitch-400/15 text-pitch-300"><Network size={16} aria-hidden /></span>
      <span className="min-w-0"><span className="block font-semibold text-chalk-100">{d.title}</span><span className="block text-xs text-chalk-400">{bits.join(' · ')}</span></span>
    </Link>
  );
}

/** Match page: "Round One · Game 2 of 3 · series 1-0 to Cincinnati". */
export function MatchPlayoffTag({ matchId, leagueId }: { matchId: number; leagueId: number }) {
  const d = usePlayoffs(leagueId);
  const g = d ? [...d.recent, ...d.upcoming].find((x) => x.id === matchId) : null;
  if (!d || !g) return null;
  const sb = g.series_before;
  const series = g.game_no && g.best_of ? `Game ${g.game_no} of ${g.best_of}` : null;
  // Before the game: the series so far; once played: where it stands after it.
  const note = seriesNote(g)?.replace(/^Game \d+(, )?/, '') || null;
  const lead = note || (sb && (sb[0] || sb[1]) ? `series ${sb[0]}-${sb[1]}` : null);
  return (
    <p className="text-center text-xs text-chalk-400" data-testid="match-playoff-tag">
      <Link to={`/pro/playoffs${d.key === 'mls' ? '' : '?league=nwsl'}`} className="font-medium text-pitch-400 hover:text-pitch-300">{d.title}</Link>
      {' · '}{[g.round, g.conference, series, lead].filter(Boolean).join(' · ')}
    </p>
  );
}
