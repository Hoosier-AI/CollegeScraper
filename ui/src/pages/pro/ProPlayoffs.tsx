// The US pro playoffs (/pro/playoffs): the MLS Cup Playoffs and the NWSL playoffs, as /tournament is for the NCAA
// tournament. The seeded bracket (each conference its own half, series scores), every team's chance of reaching each
// round (pro-playoff-sims: the rest of the bracket played out with Plaibook Elo), and the games of the last and next ten
// days. While a playoff is on, the Pro menu shows it with a Live mark and Home carries a line about it; out of season
// the page leads with last season's champion.
import { Link, useLocation } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Trophy } from 'lucide-react';
import { api, fmt, qs } from '../../lib/api';
import { useFilters, useHref } from '../../lib/filters';
import { useUrlState } from '../../lib/urlState';
import { proPath } from '../../lib/pro';
import { promotedPlayoff, playoffLine, roundDays, seriesNote, type PlayoffGame, type PlayoffKey, type PlayoffOdds, type PlayoffTeam, type ProPlayoffCalendar } from '../../lib/playoffs';
import { Bracket, BracketCard, type BracketData, type BracketGame } from '../../components/Bracket';
import { DataTable, type Column } from '../../components/DataTable';
import { Badge, EmptyState, ErrorBox, LiveDot, PageHeader, SegmentedControl, Skeleton, TabsNav, TeamLogo } from '../../components/primitives';

interface Data {
  key: PlayoffKey; title: string; short: string; season: number;
  league: { id: number; slug: string; name: string | null; logo: string | null };
  calendar: ProPlayoffCalendar;
  bracket: BracketData | null; halves: [string, string] | null;
  preliminary: { label: string; games: BracketGame[] }[];
  recent: PlayoffGame[]; upcoming: PlayoffGame[];
  odds: PlayoffOdds[] | null; odds_labels: string[]; odds_updated_at: string | null;
  last: { season: number; champion: PlayoffTeam | null; final: PlayoffGame | null } | null;
}

type Tab = 'bracket' | 'chances' | 'games';
const chance = (v: number | null | undefined) => (v == null ? '–' : v >= 0.9995 ? '>99%' : v > 0 && v < 0.005 ? '<1%' : v === 0 ? '0%' : `${Math.round(v * 100)}%`);
const etToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const kickoffEt = (iso: string) => `${new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' })} ET`;

function TeamLink({ t, size = 18 }: { t: PlayoffTeam; size?: number }) {
  const body = <><TeamLogo src={t.logo} name={t.name} size={size} /><span className="truncate">{t.name}</span></>;
  return t.slug ? <Link to={proPath.team(t.slug)} className="flex min-w-0 items-center gap-1.5 font-medium text-chalk-100 hover:text-pitch-300">{body}</Link> : <span className="flex min-w-0 items-center gap-1.5 font-medium text-chalk-100">{body}</span>;
}

export default function ProPlayoffs() {
  const f = useFilters();
  const href = useHref();
  const { pathname } = useLocation();
  // Which playoffs: ?league=, else the one on for the chosen side (men MLS, women NWSL), else MLS.
  const on = promotedPlayoff(f.calendar?.pro, f.gender);
  const fallback: PlayoffKey = on?.key ?? (f.gender === 'w' ? 'nwsl' : 'mls');
  const [rawLeague, setLeague] = useUrlState('league', '', { allow: ['', 'mls', 'nwsl'] });
  const league = (rawLeague || fallback) as PlayoffKey;
  const [seasonParam] = useUrlState('season', '');
  const [rawTab] = useUrlState('tab', '', { allow: ['', 'bracket', 'chances', 'games'] });
  const q = useQuery({ queryKey: ['pro-playoffs', league, seasonParam], queryFn: () => api<Data>(`/api/pro/playoffs${qs({ league, season: seasonParam || undefined })}`), placeholderData: keepPreviousData });
  const d = q.data;
  const cal = d?.calendar;
  const tab: Tab = (rawTab as Tab) || 'bracket';
  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: 'bracket', label: 'Bracket' },
    { id: 'chances', label: 'Chances by round' },
    { id: 'games', label: 'Games', count: d ? d.recent.length + d.upcoming.length : undefined },
  ];
  const offseason = !!cal && !cal.promote;
  const meta = !d || !cal ? '' : cal.promote
    ? `${d.season}: ${playoffLine(cal, etToday())}${d.odds_updated_at ? `. Chances updated ${fmt.agoWords(d.odds_updated_at)}` : ''}.`
    : cal.phase === 'regular' ? `${d.season}: the regular season is on; the playoffs start after it.` : `${d.season}: the playoffs are over.`;
  const linkTo = (patch: Record<string, string | null>) => href(pathname, { league: rawLeague || null, tab: rawTab || null, ...patch });
  return (
    <div className="stack">
      <PageHeader title={d?.title ?? (league === 'nwsl' ? 'NWSL Playoffs' : 'MLS Cup Playoffs')} meta={meta}>
        <SegmentedControl size="sm" label="Competition" value={league} onChange={(v) => setLeague(v === fallback ? '' : v)}
          options={[{ value: 'mls', label: 'MLS' }, { value: 'nwsl', label: 'NWSL' }]} />
      </PageHeader>
      {q.error && <ErrorBox error={q.error} retry={() => q.refetch()} />}
      {q.isPending && <Skeleton className="h-96" />}
      {d && cal && (
        <>
          {offseason && d.last && <LastSeason d={d} />}
          {cal.rounds.length > 0 && <RoundStrip cal={cal} />}
          <TabsNav label="Playoff sections" tabs={tabs} value={tab} hrefFor={(x) => linkTo({ tab: x === 'bracket' ? null : x })} />
          {tab === 'bracket' && <BracketTab d={d} />}
          {tab === 'chances' && <Chances d={d} />}
          {tab === 'games' && <Games d={d} />}
          <p className="text-xs text-chalk-500">
            Seeds are each team's place in its {d.halves ? 'conference' : 'league'} table. {d.key === 'mls' ? 'Round One is best of three, and a game level after 90 minutes goes straight to penalties; from the conference semifinals every round is one game, hosted by the better seed.' : 'Every round is one game, hosted by the better seed.'}{' '}
            <Link to={proPath.league(d.league.slug)} className="text-pitch-400 hover:text-pitch-300">{d.league.name ?? d.short} table and results</Link>
          </p>
        </>
      )}
    </div>
  );
}

/** Each round with its days and how far it has got. */
function RoundStrip({ cal }: { cal: ProPlayoffCalendar }) {
  return (
    <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" aria-label="Rounds">
      {cal.rounds.map((r) => (
        <li key={r.key} className={`frame px-3 py-2 ${r.state === 'on' || r.state === 'live' ? 'border-pitch-500/60' : ''}`}>
          <p className="flex items-center gap-1.5 text-sm font-semibold text-chalk-100">{r.label}{r.state === 'live' && <LiveDot label="Live" />}</p>
          <p className="text-2xs text-chalk-500">
            {r.state === 'done' ? `Done${r.first ? `, ${roundDays(r.first, r.last)}` : ''}`
              : r.state === 'upcoming' ? (r.first ? roundDays(r.first, r.last) : 'Dates to come')
              : `${r.ties_done} of ${r.ties} decided${r.first ? `, ${roundDays(r.first, r.last)}` : ''}`}
          </p>
        </li>
      ))}
    </ol>
  );
}

function LastSeason({ d }: { d: Data }) {
  const l = d.last!;
  const fin = l.final;
  return (
    <section className="frame flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3" aria-label={`${l.season} champion`}>
      <div className="flex items-center gap-3">
        <Trophy size={28} strokeWidth={1.5} className="text-pitch-300" aria-hidden />
        <div>
          <p className="text-2xs uppercase tracking-wide text-chalk-500">{l.season} champion</p>
          {l.champion ? <TeamLink t={l.champion} size={22} /> : <span className="text-chalk-400">To be decided</span>}
        </div>
      </div>
      {fin && <p className="text-sm text-chalk-300">Final: {fin.home.name} <span className="tnum font-semibold text-chalk-100">{fin.home.score}-{fin.away.score}</span> {fin.away.name}{fin.pens ? `, ${fin.pens[0]}-${fin.pens[1]} on penalties` : fin.overtime ? ', after extra time' : ''} <span className="text-chalk-500">{fmt.date(fin.kickoff)}</span></p>}
    </section>
  );
}

function BracketTab({ d }: { d: Data }) {
  const earlier = [...d.preliminary].reverse();
  if (!d.bracket) return <EmptyState title="The bracket is not set yet" body={d.calendar.phase === 'regular' ? 'It appears here when the regular season ends and the field is known.' : 'It appears here once the first round is drawn.'} />;
  return (
    <div className="stack">
      <Bracket b={{ ...d.bracket, halves: d.halves }} title={`${d.season} ${d.title}`} />
      {earlier.map((r) => (
        <section key={r.label} className="space-y-2">
          <h3 className="text-sm font-semibold text-chalk-100">{r.label}</h3>
          <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">{r.games.map((g, i) => <li key={g.id ?? i} className="h-14"><BracketCard g={g} /></li>)}</ol>
        </section>
      ))}
    </div>
  );
}

function Chances({ d }: { d: Data }) {
  if (!d.odds?.length) return <EmptyState title="No chances yet" body={d.calendar.promote ? 'They appear after the next run of the simulations (every hour while the playoffs are on).' : 'They are worked out while the playoffs are on.'} />;
  const rows = [...d.odds].sort((a, b) => Number(b.alive) - Number(a.alive) || (b.rounds.at(-1) ?? 0) - (a.rounds.at(-1) ?? 0));
  const last = d.odds_labels.length - 1;
  const cols: Column<PlayoffOdds>[] = [
    { key: 'team', label: 'Team', primary: true, value: (o) => o.team.name ?? '', render: (o) => (
      <span className={`flex min-w-0 items-center gap-2 ${o.alive ? '' : 'opacity-50'}`}>
        <span className="w-4 shrink-0 text-right text-2xs tnum text-chalk-500">{o.team.seed ?? ''}</span>
        <span className="min-w-0"><TeamLink t={o.team} />{o.team.conference && <span className="block truncate text-2xs text-chalk-500">{o.team.conference.replace(' Conference', '')}{o.alive ? '' : ', out'}</span>}</span>
      </span>
    ) },
    ...d.odds_labels.map((label, i): Column<PlayoffOdds> => ({
      key: `r${i}`, label: label === 'Champion' ? 'Champion' : label.replace('Conference ', 'Conf. '), title: i === last ? 'Wins it all' : `Reaches the ${label}`, num: true,
      value: (o) => o.rounds[i] ?? null, render: (o) => <span className={i === last ? 'font-semibold text-chalk-100' : ''}>{chance(o.rounds[i])}</span>,
    })),
  ];
  return (
    <section className="min-w-0 stack-sm">
      <h2 className="h-section">Chances to go through <span className="text-sm font-normal text-chalk-500">the rest of the bracket played 20,000 times with Plaibook Elo</span></h2>
      <DataTable rows={rows} columns={cols} rowKey={(o) => String(o.team.id)} caption={`${d.title} chances by round`} defaultSort={{ key: `r${last}`, dir: 'desc' }} pageSize={20} noun="teams" />
    </section>
  );
}

function GameRow({ g }: { g: PlayoffGame }) {
  const played = g.status === 'final' || g.status === 'live';
  const series = seriesNote(g);
  const side = (t: PlayoffGame['home'], won: boolean) => (
    <span className={`flex min-w-0 items-center gap-1.5 ${played && !won ? 'text-chalk-400' : ''}`}>
      <span className="w-4 shrink-0 text-right text-2xs tnum text-chalk-500">{t.seed ?? ''}</span><TeamLink t={t} />
    </span>
  );
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 px-3 py-2 text-sm">
      {side(g.home, g.winner === 'home')}
      <Link to={proPath.match(g.slug)} className="text-center hover:text-pitch-300">
        {played ? <span className="tnum font-semibold text-chalk-100">{g.home.score}-{g.away.score}{g.status === 'live' && <LiveDot className="ml-1.5" />}</span> : <span className="text-xs text-chalk-300">{kickoffEt(g.kickoff)}</span>}
        <span className="block text-2xs text-chalk-500">{[g.pens ? `pens ${g.pens[0]}-${g.pens[1]}` : g.overtime ? 'AET' : null, series].filter(Boolean).join(' · ')}</span>
      </Link>
      <span className="flex justify-end">{side(g.away, g.winner === 'away')}</span>
    </li>
  );
}

function Games({ d }: { d: Data }) {
  const group = (games: PlayoffGame[]) => {
    const by = new Map<string, PlayoffGame[]>();
    for (const g of games) { const k = `${g.round}${g.conference ? ` · ${g.conference.replace(' Conference', '')}` : ''}`; by.set(k, [...(by.get(k) ?? []), g]); }
    return [...by.entries()];
  };
  if (!d.recent.length && !d.upcoming.length) return <EmptyState title="No playoff games this week" body="Games of the last and next ten days show here." />;
  return (
    <div className="stack">
      {d.upcoming.length > 0 && (
        <section className="stack-sm"><h2 className="h-section">Coming up</h2>
          {group(d.upcoming).map(([k, games]) => <div key={k} className="space-y-1"><h3 className="text-sm font-semibold text-chalk-100">{k}</h3><ol className="frame divide-y divide-field-700">{games.map((g) => <GameRow key={g.id} g={g} />)}</ol></div>)}
        </section>
      )}
      {d.recent.length > 0 && (
        <section className="stack-sm"><h2 className="h-section">Results</h2>
          {group(d.recent).map(([k, games]) => <div key={k} className="space-y-1"><h3 className="text-sm font-semibold text-chalk-100">{k}</h3><ol className="frame divide-y divide-field-700">{games.map((g) => <GameRow key={g.id} g={g} />)}</ol>
            {games.some((g) => g.advanced) && <p className="text-2xs text-chalk-500">Through: {games.filter((g) => g.advanced).map((g) => (g.advanced === g.home.id ? g.home.name : g.away.name)).join(', ')}</p>}
          </div>)}
        </section>
      )}
      <Badge tone="gray" className="self-start">Times are Eastern</Badge>
    </div>
  );
}
