// Human names for the college leaders' stat keys, for the server-rendered /leaders page (2026-12-21). The app's own
// copy is ui/src/lib/statNames.ts (the UI is a separate build); keep the labels in step with it.
export interface SeoStatDef { label: string; decimals?: number; pct?: boolean }

const d = (label: string, decimals = 0): SeoStatDef => ({ label, decimals });
const p = (label: string): SeoStatDef => ({ label, pct: true });

export const PLAYER_STAT_NAMES: Record<string, SeoStatDef> = {
  goals: d('Goals'), assists: d('Assists'), points: d('Points'), gwg: d('Game-winning goals'), hat_tricks: d('Hat tricks'),
  pk_goals: d('Penalty goals'), pk_att: d('Penalty attempts'), pk_pct: p('Penalty conversion'),
  goals_1h: d('First-half goals'), goals_2h: d('Second-half goals'), goals_ot: d('Overtime goals'),
  shots: d('Shots'), sog: d('Shots on goal'), shot_accuracy: p('Shot accuracy'), conversion_pct: p('Conversion'),
  shots_per_goal: d('Shots per goal', 1), minutes_per_goal: d('Minutes per goal'),
  ppg: d('Points per game', 2), pps: d('Points per start', 2),
  gp: d('Games played'), gs: d('Games started'), minutes: d('Minutes'), minutes_share: p('Share of team minutes'),
  goals_p90: d('Goals per 90', 2), assists_p90: d('Assists per 90', 2), points_p90: d('Points per 90', 2), shots_p90: d('Shots per 90', 2), sog_p90: d('Shots on goal per 90', 2),
  saves: d('Saves'), save_pct: p('Save percentage'), gaa: d('Goals against average', 2), ga: d('Goals against'),
  shutouts: d('Shutouts'), clean_sheets: d('Clean sheets'), saves_p90: d('Saves per 90', 2), gk_minutes: d('Minutes in goal'),
  yc: d('Yellow cards'), rc: d('Red cards'), fouls: d('Fouls'), corners: d('Corners taken'), offsides: d('Offsides'),
  pct_points_p90: p('Points per 90 percentile'), pct_goals_p90: p('Goals per 90 percentile'), pct_assists_p90: p('Assists per 90 percentile'), pct_shots_p90: p('Shots per 90 percentile'),
  pct_save_pct: p('Save percentage percentile'), pct_gaa: p('Goals against percentile'),
  div_rank_points: d('Division rank by points'), div_rank_goals: d('Division rank by goals'), div_rank_assists: d('Division rank by assists'),
  conf_rank_points: d('Conference rank by points'), conf_rank_goals: d('Conference rank by goals'),
};

export const TEAM_STAT_NAMES: Record<string, SeoStatDef> = {
  w: d('Wins'), l: d('Losses'), t: d('Ties'), gp: d('Games played'), ppg: d('Points per game', 2),
  conf_w: d('Conference wins'), conf_l: d('Conference losses'), conf_t: d('Conference ties'),
  vs_ranked_w: d('Wins vs ranked'), vs_ranked_l: d('Losses vs ranked'), vs_ranked_t: d('Ties vs ranked'),
  gf: d('Goals for'), ga: d('Goals against'), gd: d('Goal difference'), gf_pg: d('Goals for per game', 2), ga_pg: d('Goals against per game', 2),
  gf_home: d('Goals for at home'), gf_away: d('Goals for away'), ga_home: d('Goals against at home'), ga_away: d('Goals against away'),
  gf_1h: d('First-half goals for'), gf_2h: d('Second-half goals for'), ga_1h: d('First-half goals against'), ga_2h: d('Second-half goals against'),
  last5_gf: d('Goals for, last five'), last5_ga: d('Goals against, last five'),
  shots: d('Shots'), sog: d('Shots on goal'), shots_pg: d('Shots per game', 1), sog_pg: d('Shots on goal per game', 1), sog_pct: p('Shot accuracy'), shots_per_goal: d('Shots per goal', 1),
  pk_goals: d('Penalty goals'), pk_att: d('Penalty attempts'),
  corners: d('Corners'), corners_pg: d('Corners per game', 1), fouls: d('Fouls'), offsides: d('Offsides'), yc: d('Yellow cards'), rc: d('Red cards'),
  saves: d('Saves'), clean_sheets: d('Clean sheets'), avg_attendance: d('Average attendance'),
  div_rank_ppg: d('Division rank by points per game'), conf_rank_ppg: d('Conference rank by points per game'), conf_rank_gf_pg: d('Conference rank, goals for per game'), conf_rank_ga_pg: d('Conference rank, goals against per game'),
  div_pct_gf_pg: p('Attack percentile'), div_pct_ga_pg: p('Defence percentile'), div_pct_shots_pg: p('Shots percentile'),
};

export function seoStat(kind: 'player' | 'team', key: string): SeoStatDef {
  return (kind === 'team' ? TEAM_STAT_NAMES : PLAYER_STAT_NAMES)[key] ?? { label: key.replace(/_/g, ' ') };
}

/** A stat value as the page shows it: a share as a percentage, else to the stat's decimals. */
export function formatStat(def: SeoStatDef, v: unknown): string {
  if (v == null || v === '' || !Number.isFinite(Number(v))) return '–';
  return def.pct ? `${(Number(v) * 100).toFixed(1)}%` : Number(v).toFixed(def.decimals ?? 0);
}

/** The leader lists the server-rendered /leaders page links to and core.xml lists (2026-12-21), so crawlers and AI
 *  readers can reach each one: these player stats for every division, men's and women's. The query string is in
 *  leadersQueryString's canonical order (stat, division, gender). Every stat must be in PLAYER_STATS (src/ui/queries.ts). */
export const LEADER_LINK_STATS = ['goals', 'assists', 'points', 'gwg', 'shots', 'saves', 'save_pct', 'gaa', 'shutouts'] as const;
export const LEADER_LINK_SCOPES = [
  { gender: 'm', division: 'd1' }, { gender: 'm', division: 'd2' }, { gender: 'm', division: 'd3' },
  { gender: 'w', division: 'd1' }, { gender: 'w', division: 'd2' }, { gender: 'w', division: 'd3' },
] as const;
export const leaderLinkPath = (stat: string, division: string, gender: string) => `/leaders?stat=${stat}&division=${division}&gender=${gender}`;
export const leaderLinkPaths = (): string[] => LEADER_LINK_SCOPES.flatMap((s) => LEADER_LINK_STATS.map((st) => leaderLinkPath(st, s.division, s.gender)));
