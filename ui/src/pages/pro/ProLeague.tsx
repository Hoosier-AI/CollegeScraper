// One competition: its table (every group), results and fixtures, top scorers and assists, a stats tab (leaders on
// 20+ stats, the clubs' attack and defence) and past champions, for a season.
import { NewsFeed, NewsSection } from '../../components/news/News';
import { Link, useParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api, ApiError, fmt, qs } from '../../lib/api';
import { TeamOfWeek, totwUrl, type Totw } from '../../components/pro/TeamOfWeek';
import { ProTableView, TableViewSwitch, type TableViewKey } from '../../components/TableViews';
import { useUrlPatch, useUrlState } from '../../lib/urlState';
import { proPath, genderWord, PRO_STATS, POSITIONS, type ProLeader, type ProLeagueRef, type ProMatch, type ProStandingRow, type ProTeamRef } from '../../lib/pro';
import { DataTable, type Column } from '../../components/DataTable';
import { LeadersTable, type LeaderRow } from '../../components/pro/People';
import { LeagueTable, ProForm } from '../../components/pro/LeagueTable';
import { ProMatchRow } from '../../components/pro/ProMatchRow';
import { Crumbs } from '../../components/shell';
import { EmptyState, ErrorBox, Field, PlayerAvatar, Section, SegmentedControl, Select, Skeleton, TabsNav, TeamLogo } from '../../components/primitives';
import { ProMoved } from './ProMoved';
import { MoveSection } from '../../components/pro/MoveSection';
import { useSection } from '../../lib/section';
import { ProHero, StatTile } from '../../components/pro/Hero';
import { Bracket, BracketCard, type BracketData, type BracketGame } from '../../components/Bracket';
import { AdvancedLeaders, ExpectedTable, type AdvLeaderLine, type ExpectedLine, type SourceCredit } from '../../components/pro/Advanced';
import { dimWhile } from '../../lib/query';

interface TeamLine { team: ProTeamRef; played: number; w: number; d: number; l: number; gf: number; ga: number; clean_sheets: number; shots: number | null; shots_on: number | null; corners: number | null; fouls: number | null; yellow: number | null; red: number | null; possession: number | null }
interface LeagueData { league: ProLeagueRef & { current_season: number | null }; season: number | null; seasons: number[]; standings: { name: string; rows: ProStandingRow[] }[]; results: ProMatch[]; fixtures: ProMatch[]; scorers: ProLeader[]; assists: ProLeader[]; teams: number;
  champions: { season: number; teams: { team: ProTeamRef; group: string; points: number | null }[] }[]; team_table: TeamLine[];
  advanced_leaders?: { credit: SourceCredit; table?: ExpectedLine[]; xg: AdvLeaderLine[]; xa: AdvLeaderLine[]; g_plus: AdvLeaderLine[] } | null;
  history_sources?: { what: string; name: string; url: string | null; license: string | null }[] | null }
// The knockout stage (src/pro/bracketData.ts): the bracket from its first full round, the third-place game, and the
// rounds before the bracket (play-offs, numbered rounds) as lists.
interface KnockoutData { season: number; bracket: BracketData | null; third_place: BracketGame | null; preliminary: { label: string; games: BracketGame[] }[]; has_groups: boolean }
const KNOCKOUT_ROUND = /final|round of \d|play-?off|knockout|\d(st|nd|rd|th) round|preliminary/i;
// The competition tab order every area uses: Table, Knockout (where there is one), Matches, Players, Teams, News, then History.
type Tab = 'table' | 'knockout' | 'matches' | 'players' | 'week' | 'teams' | 'news' | 'history';
// Old tab ids (before 2026-10-14) still open the right tab.
const OLD_TAB: Record<string, Tab> = { results: 'matches', fixtures: 'matches', stats: 'teams' };

/** Leaders on any stat for this league season, by position, totals or per 90 (pro_leaders). */
/** The top three of a leader list as cards with photos. */
function LeaderCards({ title, rows, value }: { title: string; rows: ProLeader[]; value: (r: ProLeader) => string }) {
  if (!rows.length) return null;
  return (
    <div className="min-w-0 space-y-1.5">
      <h3 className="text-xs uppercase tracking-wider text-chalk-500">{title}</h3>
      <ol className="space-y-1.5">
        {rows.slice(0, 3).map((r, i) => (
          <li key={r.player.id}>
            <Link to={proPath.player(r.player.slug)} className={`group flex items-center gap-2.5 rounded-lg border p-2 ${i === 0 ? 'border-pitch-400/40 bg-pitch-400/5' : 'border-field-700 bg-field-900/60'} hover:border-pitch-400/60`}>
              <span className="w-4 text-center text-xs tnum text-chalk-500">{i + 1}</span>
              <PlayerAvatar src={r.player.photo} name={r.player.name} size={i === 0 ? 40 : 30} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-chalk-100 group-hover:text-pitch-300">{r.player.name}</span>
                {r.team && <span className="flex items-center gap-1 truncate text-2xs text-chalk-400"><TeamLogo src={r.team.logo} name={r.team.name} size={12} />{r.team.name}</span>}
              </span>
              <span className={`display tnum text-chalk-100 ${i === 0 ? 'text-2xl' : 'text-lg'}`}>{value(r)}</span>
            </Link>
          </li>
        ))}
      </ol>
    </div>
  );
}

function StatsTab({ league, season, current, teams, scorers = [], assists = [], standings = [] }: { league: number; season: number | null; current: number | null; teams: TeamLine[]; scorers?: ProLeader[]; assists?: ProLeader[]; standings?: { name: string; rows: ProStandingRow[] }[] }) {
  const [stat, setStat] = useUrlState('stat', 'goals', { allow: PRO_STATS.map((x) => x.key) });
  const [position, setPosition] = useUrlState('position', '', { allow: [...POSITIONS] });
  const [rate, setRate] = useUrlState('per90', '', { allow: ['1'] });
  const q = useQuery({
    queryKey: ['pro-leaders', league, season, stat, position, rate],
    queryFn: () => api<{ rows: LeaderRow[]; per90: boolean }>(`/api/pro/leaders${qs({ league, season: season !== current ? season : undefined, stat, position, per90: rate, limit: 25 })}`),
    placeholderData: keepPreviousData,
  });
  const n = (v: number | null, d = 0) => (v == null ? null : Number(v.toFixed(d)));
  const teamCols: Column<TeamLine>[] = [
    { key: 'team', label: 'Club', primary: true, value: (r) => r.team.name, render: (r) => <span className="flex items-center gap-2"><TeamLogo src={r.team.logo} name={r.team.name} size={18} />{r.team.name}</span> },
    { key: 'played', label: 'P', num: true, value: (r) => r.played },
    { key: 'gf', label: 'GF', title: 'Goals for', num: true, value: (r) => r.gf },
    { key: 'ga', label: 'GA', title: 'Goals against', num: true, value: (r) => r.ga },
    { key: 'gfpg', label: 'GF/g', title: 'Goals for per game', num: true, decimals: 2, value: (r) => n(r.played ? r.gf / r.played : null, 2) },
    { key: 'gapg', label: 'GA/g', title: 'Goals against per game', num: true, decimals: 2, value: (r) => n(r.played ? r.ga / r.played : null, 2) },
    { key: 'cs', label: 'CS', title: 'Clean sheets', num: true, value: (r) => r.clean_sheets },
    { key: 'possession', label: 'Poss %', title: 'Average possession', num: true, priority: 2, value: (r) => (r.possession == null ? null : Math.round(r.possession)) },
    { key: 'shots', label: 'Sh/g', title: 'Shots per game', num: true, decimals: 1, priority: 2, value: (r) => n(r.shots != null && r.played ? r.shots / r.played : null, 1) },
    { key: 'shots_on', label: 'SoT/g', title: 'Shots on target per game', num: true, decimals: 1, priority: 3, value: (r) => n(r.shots_on != null && r.played ? r.shots_on / r.played : null, 1) },
    { key: 'corners', label: 'Cor/g', title: 'Corners per game', num: true, decimals: 1, priority: 3, value: (r) => n(r.corners != null && r.played ? r.corners / r.played : null, 1) },
    { key: 'cards', label: 'YC', title: 'Yellow cards', num: true, priority: 3, value: (r) => r.yellow },
    { key: 'red', label: 'RC', title: 'Red cards', num: true, priority: 3, value: (r) => r.red },
  ];
  // Form guide: every club in table order with its last five.
  const formRows = standings.flatMap((g) => g.rows).filter((r) => r.form).sort((a, b) => (b.points ?? 0) - (a.points ?? 0) || (a.rank ?? 99) - (b.rank ?? 99));
  return (
    <div className="stack">
      {(scorers.length > 0 || assists.length > 0) && (
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
          <LeaderCards title="Top scorers" rows={scorers} value={(r) => String(r.goals)} />
          <LeaderCards title="Most assists" rows={assists} value={(r) => String(r.assists)} />
        </div>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Stat">{(id) => <Select id={id} value={stat} onChange={setStat} options={PRO_STATS.map((x) => ({ value: x.key, label: x.label }))} />}</Field>
        <Field label="Position">{() => <SegmentedControl label="Position" size="sm" value={position} onChange={setPosition} options={[{ value: '', label: 'All' }, { value: 'Goalkeeper', label: 'GK' }, { value: 'Defender', label: 'DF' }, { value: 'Midfielder', label: 'MF' }, { value: 'Attacker', label: 'FW' }]} />}</Field>
        <Field label="Numbers">{() => <SegmentedControl label="Numbers" size="sm" value={rate} onChange={setRate} options={[{ value: '', label: 'Totals' }, { value: '1', label: 'Per 90' }]} />}</Field>
      </div>
      {q.error && <ErrorBox error={q.error} retry={() => q.refetch()} />}
      <LeadersTable rows={q.data?.rows ?? []} stat={stat} per90={!!rate} caption="Player leaders" loading={q.isPending} showLeague={false}
        empty={<EmptyState title="No player stats yet" body="Season totals arrive as the crawl reaches this competition." />} />
      {teams.length > 0 && <Section title="Clubs: attack and defence"><DataTable rows={teams} columns={teamCols} rowKey={(r) => String(r.team.id)} caption="Club stats" rowHref={(r) => proPath.team(r.team.slug, season)} dense defaultSort={{ key: 'gfpg', dir: 'desc' }} /></Section>}
      {formRows.length > 0 && (
        <Section title="Form guide">
          <ul className="frame grid divide-y divide-field-700 sm:grid-cols-2 sm:divide-y-0">
            {formRows.map((r) => (
              <li key={r.team.id} className="flex items-center gap-2 border-field-700 px-3 py-1.5 text-sm sm:border-b">
                <TeamLogo src={r.team.logo} name={r.team.name} size={18} />
                <Link to={proPath.team(r.team.slug, season)} className="min-w-0 flex-1 truncate text-chalk-200 hover:text-pitch-300">{r.team.name}</Link>
                <ProForm form={r.form} />
                <span className="w-10 text-right text-xs tnum text-chalk-400">{r.points ?? 0} pts</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

/** Games outside the tree (the third-place game, a preliminary round): the bracket's own cards in a grid. */
function GameGrid({ games }: { games: BracketGame[] }) {
  return <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">{games.map((g, i) => <li key={g.id ?? i} className="h-14"><BracketCard g={g} /></li>)}</ol>;
}

/** Leagues whose playoffs have their own page (/pro/playoffs). */
const PLAYOFF_PAGE: Record<string, 'mls' | 'nwsl'> = { 'usa-major-league-soccer': 'mls', 'usa-nwsl-women': 'nwsl' };

function Knockout({ k, name }: { k: KnockoutData; name: string }) {
  // The latest preliminary round first: the one closest to the bracket.
  const earlier = [...k.preliminary].reverse();
  return (
    <div className="stack">
      {k.bracket && <Bracket b={k.bracket} title={`${name} ${k.season} knockout stage`} />}
      {k.third_place && <Section title="Third place"><GameGrid games={[k.third_place]} /></Section>}
      {earlier.length > 0 && (
        <section className="stack-sm min-w-0">
          <h2 className="h-section">{k.bracket ? 'Earlier rounds' : 'Knockout rounds'}</h2>
          {earlier.map((r) => (
            <div key={r.label} className="space-y-2">
              <h3 className="text-sm font-semibold text-chalk-100">{r.label}</h3>
              <GameGrid games={r.games} />
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

function Leaders({ rows, stat, label }: { rows: ProLeader[]; stat: 'goals' | 'assists'; label: string }) {
  if (!rows.length) return <p className="text-sm text-chalk-400">No {label.toLowerCase()} recorded yet.</p>;
  return (
    <ol className="frame divide-y divide-field-700" aria-label={label}>
      {rows.map((r, i) => (
        <li key={r.player.id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
          <span className="w-5 text-right text-xs tnum text-chalk-500">{i + 1}</span>
          <PlayerAvatar src={r.player.photo} name={r.player.name} size={24} />
          <span className="min-w-0 flex-1">
            <Link to={proPath.player(r.player.slug)} className="block truncate font-medium text-chalk-100 hover:text-pitch-300">{r.player.name}</Link>
            {r.team && <Link to={proPath.team(r.team.slug)} className="block truncate text-2xs text-chalk-500 hover:text-chalk-300">{r.team.name}</Link>}
          </span>
          <span className="text-xs tnum text-chalk-500" title="Appearances">{r.apps} apps</span>
          <span className="w-8 text-right font-semibold tnum text-chalk-100">{r[stat]}</span>
        </li>
      ))}
    </ol>
  );
}

export default function ProLeague() {
  const { slug = '' } = useParams();
  const intl = useSection() === 'intl';
  const patch = useUrlPatch();
  const [seasonParam] = useUrlState('season', '');
  const [rawTab] = useUrlState('tab', '', { allow: ['', 'table', 'knockout', 'matches', 'players', 'week', 'teams', 'news', 'history', ...Object.keys(OLD_TAB)] });
  const [round, setRound] = useUrlState('round');
  const [tview, setTview] = useUrlState('view', 'all', { allow: ['all', 'home', 'away', 'form'] }) as [TableViewKey, (v: string) => void];
  const q = useQuery({ queryKey: ['pro-league', slug, seasonParam], queryFn: () => api<LeagueData>(`/api/pro/leagues/${slug}${qs({ season: seasonParam })}`), placeholderData: (prev, pq) => (pq?.queryKey[1] === slug ? prev : undefined), retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 1 });
  // Team of the week: a tab only where the matches have player ratings (the latest round, shared with the tab).
  const lid = q.data?.league.id, lseason = q.data?.season;
  const totw = useQuery({ queryKey: ['totw', lid, lseason, ''], queryFn: () => api<Totw>(totwUrl(lid!, lseason!)), enabled: !!lid && !!lseason, staleTime: 300_000 });
  // The knockout stage: asked for where there can be one (a cup, no table or several groups, or a knockout round among
  // the matches), not for an ordinary league with one table. A 404 means none; the tab is then not shown.
  const ld = q.data;
  const mayKnockout = !!ld?.season && (ld.league.type === 'cup' || ld.standings.length !== 1 || [...ld.results, ...ld.fixtures].some((m) => !!m.round && KNOCKOUT_ROUND.test(m.round)));
  const ko = useQuery({ queryKey: ['pro-league-bracket', slug, ld?.season], queryFn: () => api<KnockoutData>(`/api/pro/leagues/${slug}/bracket${qs({ season: ld!.season })}`), enabled: mayKnockout, staleTime: 300_000, retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 1 });
  if (q.error instanceof ApiError && q.error.status === 404) return <ProMoved kind="league" slug={slug} />;
  if (q.error) return <ErrorBox error={q.error} retry={() => q.refetch()} />;
  if (q.isPending) return <div className="stack" aria-busy="true"><Skeleton className="h-16" /><Skeleton className="h-96" /></div>;
  const d = q.data!;
  const l = d.league;
  // While the playoffs (or a cup's last rounds) are on, the page opens on the Knockout tab: a knockout game in the
  // last three days or the next ten. The rest of the season, on the table.
  const knockoutNow = !!ko.data && [...d.results, ...d.fixtures].some((m) => !!m.round && KNOCKOUT_ROUND.test(m.round) && Math.abs(Date.parse(m.kickoff) - Date.now()) <= 10 * 86400_000);
  const defaultTab: Tab = knockoutNow ? 'knockout' : 'table';
  const tab: Tab = OLD_TAB[rawTab] ?? ((rawTab || defaultTab) as Tab);
  // A national-team competition is International's page, a club one Pro's.
  if ((l.scope === 'intl') !== intl) return <MoveSection to={proPath.league(slug, null, null, l.scope ?? 'club')} />;
  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: 'table', label: 'Table' }, ...(ko.data ? [{ id: 'knockout' as Tab, label: 'Knockout' }] : []), { id: 'matches', label: 'Matches', count: d.results.length + d.fixtures.length }, { id: 'players', label: 'Players' }, ...((totw.data?.rounds.length ?? 0) > 0 ? [{ id: 'week' as Tab, label: 'Team of the week' }] : []), { id: 'teams', label: 'Teams' }, { id: 'news', label: 'News' },
    ...(d.champions.length ? [{ id: 'history' as Tab, label: 'History', count: d.champions.length }] : []),
  ];
  const where = intl ? (l.confederation && l.confederation !== 'FIFA' && l.confederation !== 'Other' ? l.confederation : 'Worldwide') : l.country && l.country !== 'World' ? l.country : 'Continental';
  // The season at a glance: matches, goals a match, who leads the table and the scoring.
  const played = d.team_table.reduce((n, t) => n + t.played, 0), goals = d.team_table.reduce((n, t) => n + t.gf, 0);
  const top = d.standings[0]?.rows[0];
  const tabHref = (t: string) => proPath.league(slug, d.season, l.current_season) + (t === defaultTab ? '' : `${d.season && d.season !== l.current_season ? '&' : '?'}tab=${t}`);
  const glance = played ? { matches: Math.round(played / 2), goals, gpm: (goals / Math.max(1, played / 2)).toFixed(2), leader: top?.team.name ?? null, leaderPts: top?.points ?? null, scorer: d.scorers[0]?.player.name ?? null, scorerGoals: d.scorers[0]?.goals ?? null } : null;
  return (
    <div className={`stack ${dimWhile(q.isPlaceholderData)}`} aria-busy={q.isPlaceholderData || undefined}>
      <Crumbs items={[{ label: l.name }]} />
      <ProHero image={<span className="grid h-14 w-14 place-items-center rounded-lg bg-white/95 p-1.5 sm:h-16 sm:w-16"><TeamLogo src={l.logo} name={l.name} size={52} chip={false} /></span>} title={l.name}
        chips={[where, intl ? `${genderWord(l.gender)} ${l.level === 'youth' ? 'youth national teams' : 'national teams'}` : `${genderWord(l.gender)} ${l.type === 'cup' ? 'cup' : 'league'}`, d.teams ? `${d.teams} ${intl ? 'teams' : 'clubs'}` : null, d.season ? `${intl ? 'Edition' : 'Season'} ${d.season}` : null]}
        actions={d.seasons.length > 1 && <Select aria-label="Season" className="h-9 text-sm" value={String(d.season ?? '')} onChange={(v) => patch({ season: Number(v) === l.current_season ? null : v })} options={d.seasons.map((s) => ({ value: String(s), label: String(s) }))} />}>
        {glance && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <StatTile label="Matches played" value={fmt.num(glance.matches)} sub={d.fixtures.length ? `${d.fixtures.length}+ to come` : undefined} />
            <StatTile label="Goals a match" value={glance.gpm} sub={`${fmt.num(glance.goals)} goals`} />
            <StatTile text label="Leader" value={glance.leader ?? '–'} sub={glance.leaderPts != null ? `${glance.leaderPts} pts` : undefined} accent />
            <StatTile text label="Top scorer" value={glance.scorer ?? '–'} sub={glance.scorerGoals != null ? `${glance.scorerGoals} goals` : undefined} accent />
          </div>
        )}
      </ProHero>
      <TabsNav label="Competition sections" tabs={tabs} value={tab as Tab} hrefFor={tabHref} />
      {tab === 'table' && (
        // The table, and beside it on wide screens what a reader looks for next: who scores, who just played, who is next.
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          {d.standings.length
            ? <div className="stack">
                {l.type !== 'cup' && d.season && <div className="flex justify-end"><TableViewSwitch value={tview} onChange={setTview} /></div>}
                {tview !== 'all' && d.season ? <ProTableView league={l.id} season={d.season} view={tview} hrefOf={(t) => (t.slug ? proPath.team(t.slug, d.season, l.scope === 'intl') : null)} />
                : d.standings.map((g) => <Section key={g.name || 'table'} title={g.name || `${d.season} table`}><LeagueTable rows={g.rows} caption={`${l.name} ${g.name} ${d.season}`} season={d.season} /></Section>)}
                {(d.advanced_leaders?.table?.length ?? 0) > 0 && <Section title="Expected table"><ExpectedTable rows={d.advanced_leaders!.table!} season={d.season} /></Section>}
                </div>
            : ko.data
              ? <EmptyState title="No table for this season" body="This is a knockout competition: the rounds are drawn on the Knockout tab." action={<Link to={tabHref('knockout')} className="text-sm font-medium text-pitch-400 hover:text-pitch-300">See the knockout stage</Link>} />
              : <EmptyState title="No table for this season" body={l.type === 'cup' ? 'Knockout competitions have no table; see Matches.' : 'The table appears once the first matches have been played.'} />}
          <aside className="stack">
            <NewsSection title="Latest news" q={{ league: String(l.id) }} hide={`pro_league:${l.id}`} max={4} dense right={<Link to={tabHref('news')} className="text-xs text-pitch-300 hover:text-pitch-200">All</Link>} />
            {d.scorers.length > 0 && <Section title="Top scorers" right={<Link to={tabHref('players')} className="text-xs text-pitch-300 hover:text-pitch-200">All</Link>}><Leaders rows={d.scorers.slice(0, 5)} stat="goals" label="Goals" /></Section>}
            {d.assists.length > 0 && <Section title="Most assists"><Leaders rows={d.assists.slice(0, 5)} stat="assists" label="Assists" /></Section>}
            {d.results.length > 0 && <Section title="Latest results" right={<Link to={tabHref('matches')} className="text-xs text-pitch-300 hover:text-pitch-200">All</Link>}><div className="frame divide-y divide-field-700">{d.results.slice(0, 6).map((m) => <ProMatchRow key={m.id} m={m} showDate compact />)}</div></Section>}
            {d.fixtures.length > 0 && <Section title="Next up" right={<Link to={tabHref('matches')} className="text-xs text-pitch-300 hover:text-pitch-200">All</Link>}><div className="frame divide-y divide-field-700">{d.fixtures.slice(0, 5).map((m) => <ProMatchRow key={m.id} m={m} showDate compact />)}</div></Section>}
          </aside>
        </div>
      )}
      {tab === 'knockout' && PLAYOFF_PAGE[slug] && <p className="text-sm text-chalk-400">Every series, the schedule and each team's chances: <Link to={`/pro/playoffs${PLAYOFF_PAGE[slug] === 'mls' ? '' : '?league=nwsl'}`} className="font-medium text-pitch-400 hover:text-pitch-300">{PLAYOFF_PAGE[slug] === 'mls' ? 'MLS Cup Playoffs' : 'NWSL Playoffs'}</Link></p>}
      {tab === 'knockout' && (ko.data ? <Knockout k={ko.data} name={l.name} />
        : ko.isLoading ? <Skeleton className="h-96" />
        : ko.error && !(ko.error instanceof ApiError && ko.error.status === 404) ? <ErrorBox error={ko.error} retry={() => ko.refetch()} />
        : <EmptyState title="No knockout stage for this season" body="The bracket appears once the knockout rounds are scheduled." />)}
      {tab === 'matches' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Section title="Results">{d.results.length ? <div className="frame divide-y divide-field-700">{d.results.map((m) => <ProMatchRow key={m.id} m={m} showDate />)}</div> : <p className="text-sm text-chalk-400">No results yet.</p>}</Section>
          <Section title="Fixtures">{d.fixtures.length ? <div className="frame divide-y divide-field-700">{d.fixtures.map((m) => <ProMatchRow key={m.id} m={m} showDate />)}</div> : <p className="text-sm text-chalk-400">No upcoming fixtures. The season may be over, or the next round is not scheduled yet.</p>}</Section>
        </div>
      )}
      {tab === 'players' && (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          <Section title="Top scorers"><Leaders rows={d.scorers} stat="goals" label="Goals" /></Section>
          <Section title="Most assists"><Leaders rows={d.assists} stat="assists" label="Assists" /></Section>
          {d.advanced_leaders && <div className="md:col-span-2"><Section title="Advanced leaders"><AdvancedLeaders data={d.advanced_leaders} season={d.season} /></Section></div>}
        </div>
      )}
      {tab === 'week' && d.season && <TeamOfWeek league={l.id} season={d.season} round={round} onRound={setRound} />}
      {tab === 'news' && <NewsFeed q={{ league: String(l.id) }} hide={`pro_league:${l.id}`} empty={`No news for ${l.name} yet`} />}
      {tab === 'teams' && <StatsTab league={l.id} season={d.season} current={l.current_season} teams={d.team_table} scorers={d.scorers} assists={d.assists} standings={d.standings} />}
      {tab === 'history' && (
        <>
        <p className="text-xs text-chalk-400">Top of the table at the end of each past season{d.champions.some((c) => c.teams.length > 1) ? ', per group or conference' : ''}. Where a title is decided in playoffs, the table winner and the champion can differ.</p>
        <ol className="frame divide-y divide-field-700" aria-label="Top of the table each past season">
          {d.champions.map((c) => (
            <li key={c.season} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm">
              <Link to={proPath.league(slug, c.season, l.current_season)} className="w-14 shrink-0 tnum text-chalk-400 hover:text-chalk-100">{c.season}</Link>
              {c.teams.map((x) => <Link key={x.team.id + x.group} to={proPath.team(x.team.slug, c.season)} className="flex items-center gap-2 font-medium text-chalk-100 hover:text-pitch-300"><TeamLogo src={x.team.logo} name={x.team.name} size={20} />{x.team.name}{c.teams.length > 1 && x.group ? <span className="text-2xs font-normal text-chalk-500">{x.group}</span> : null}{x.points != null && <span className="text-2xs font-normal text-chalk-500">{x.points} pts</span>}</Link>)}
            </li>
          ))}
        </ol>
        </>
      )}
    </div>
  );
}
