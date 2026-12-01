// The band at the top of Home while the tournaments are on (2026-12): the conference tournaments (how many decided,
// finals today), Selection Monday, the NCAA tournament's round and today's games, the College Cup and its champion,
// and the pro playoffs and cups in their knockout rounds. Reads the college calendar from /api/meta (useFilters)
// and the pro knockouts from /api/pro/home; the MLS Cup Playoffs / NWSL playoffs from the calendar's `pro` part, to
// /pro/playoffs. Nothing the rest of the year: tournaments are only sometimes.
import { Link } from 'react-router-dom';
import { Trophy } from 'lucide-react';
import { useFilters } from '../../lib/filters';
import { fmt } from '../../lib/api';
import { proPath } from '../../lib/pro';
import { todayEastern } from '../../lib/dates';
import { TeamLogo } from '../../components/primitives';
import type { CollegeCalendar } from '../../lib/season';
import type { ProHome, ProKnockout } from './data';
import { playoffLine, type PlayoffKey, type ProPlayoffCalendar } from '../../lib/playoffs';

/** The US playoffs with their own page (/pro/playoffs) and the provider's league id of each. */
const PLAYOFF_LEAGUE: Record<PlayoffKey, number> = { mls: 253, nwsl: 254 };

function collegeLine(c: CollegeCalendar, gender: 'm' | 'w'): { title: string; body: string; to: string } | null {
  const g = gender === 'w' ? "Women's" : "Men's";
  const q = gender === 'w' ? '?gender=w' : '';
  switch (c.phase) {
    case 'conference_tournaments': {
      const n = c.conference;
      const bits = [n.total ? `${n.done} of ${n.total} decided` : null, n.live ? `${n.live} under way` : null, n.finals_today ? `${n.finals_today} final${n.finals_today === 1 ? '' : 's'} today` : null].filter(Boolean);
      return { title: `${g} conference tournaments`, body: bits.length ? bits.join(', ') : `Start ${fmt.day(c.window.starts_on)}; each champion takes its automatic bid`, to: `/tournament${q}${q ? '&' : '?'}tab=conferences` };
    }
    case 'selection':
      return { title: `${g} NCAA tournament`, body: c.next ? `The field is announced on Selection Monday; first round ${fmt.day(c.next.on)}` : 'The field is announced on Selection Monday', to: `/tournament${q}` };
    case 'ncaa':
      return { title: `${g} NCAA tournament`, body: [c.ncaa?.round, c.ncaa?.games_today ? `${c.ncaa.games_today} game${c.ncaa.games_today === 1 ? '' : 's'} today` : null].filter(Boolean).join(': ') || 'The bracket', to: `/tournament${q}` };
    case 'college_cup':
      return { title: `${g} College Cup`, body: c.ncaa?.champion ? `Champion: ${c.ncaa.champion}` : [c.ncaa?.round, c.ncaa?.games_today ? `${c.ncaa.games_today} game${c.ncaa.games_today === 1 ? '' : 's'} today` : null].filter(Boolean).join(': ') || 'The semifinals and the final', to: `/tournament${q}` };
    default:
      return null;
  }
}

function proLine(k: ProKnockout): { title: string; body: string; to: string; logo: string | null } {
  const round = k.round.replace(/-/g, '').replace(/\bfinals?\b/i, (m) => m);
  const today = todayEastern();
  const next = k.next_kickoff ? k.next_kickoff.slice(0, 10) : null;
  const when = k.state === 'live' ? (next && next > today ? `, next ${fmt.day(next)}` : '') : next ? ` from ${fmt.day(next)}` : '';
  return { title: k.league.name, body: `${round}${when}`, to: `${proPath.league(k.league.slug, null, null, k.league.scope)}?tab=knockout`, logo: k.league.logo };
}

export function TournamentBand({ pro, gender }: { pro: ProHome | undefined; gender: 'm' | 'w' }) {
  const { calendar } = useFilters();
  const c = calendar?.[gender];
  const college = c?.promote ? collegeLine(c, gender) : null;
  // The MLS Cup Playoffs (men) or the NWSL playoffs (women) while on: their own line, to their own page.
  const key: PlayoffKey = gender === 'w' ? 'nwsl' : 'mls';
  const po: ProPlayoffCalendar | null = calendar?.pro?.[key]?.promote ? calendar.pro[key]! : null;
  const poLogo = po ? (pro?.knockouts ?? []).find((k) => k.league.id === PLAYOFF_LEAGUE[key])?.league.logo ?? null : null;
  const kos = (pro?.knockouts ?? []).filter((k) => k.league.gender === gender && !(po && k.league.id === PLAYOFF_LEAGUE[key])).slice(0, po ? 2 : 3);
  if (!college && !po && !kos.length) return null;
  return (
    <section aria-label="Tournaments now" className="frame overflow-hidden" data-testid="tournament-band">
      <ul className="divide-y divide-field-800 sm:flex sm:divide-x sm:divide-y-0">
        {college && (
          <li className="min-w-0 flex-1">
            <Link to={college.to} className="flex items-center gap-3 px-3.5 py-2.5 hover:bg-field-800">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-pitch-400/15 text-pitch-300"><Trophy size={16} aria-hidden /></span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold text-chalk-100">{college.title}</span>
                <span className="block truncate text-xs text-chalk-400">{college.body}</span>
              </span>
            </Link>
          </li>
        )}
        {po && (
          <li className="min-w-0 flex-1">
            <Link to={`/pro/playoffs${key === 'mls' ? '' : '?league=nwsl'}`} className="flex items-center gap-3 px-3.5 py-2.5 hover:bg-field-800" data-testid="playoffs-band">
              {poLogo ? <TeamLogo src={poLogo} name={po.title} size={28} /> : <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-pitch-400/15 text-pitch-300"><Trophy size={16} aria-hidden /></span>}
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold text-chalk-100">{po.title}</span>
                <span className="block truncate text-xs text-chalk-400">{po.games_today > 0 && <span className="font-semibold text-live">Today: </span>}{playoffLine(po, todayEastern())}</span>
              </span>
            </Link>
          </li>
        )}
        {kos.map((k) => { const l = proLine(k); return (
          <li key={k.league.id} className="min-w-0 flex-1">
            <Link to={l.to} className="flex items-center gap-3 px-3.5 py-2.5 hover:bg-field-800">
              <TeamLogo src={l.logo} name={l.title} size={28} />
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold text-chalk-100">{l.title} <span className="font-normal text-chalk-500">playoffs</span></span>
                <span className="block truncate text-xs text-chalk-400">{k.state === 'live' && <span className="font-semibold text-live">Now: </span>}{l.body}</span>
              </span>
            </Link>
          </li>
        ); })}
      </ul>
    </section>
  );
}
