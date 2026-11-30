// The season a date belongs to: July 1 starts the next one (the service's rule, src/jobs/seasons.ts). Seeding the
// season from this on the client, not the calendar year, keeps season-keyed queries on one key when /api/meta lands
// (January to June used to start on the wrong year and refetch everything).
export const seasonForDate = (d: Date = new Date()): number => (d.getMonth() + 1 >= 7 ? d.getFullYear() : d.getFullYear() - 1);

export type CollegePhase = 'preseason' | 'regular' | 'conference_tournaments' | 'selection' | 'ncaa' | 'college_cup' | 'done';
export interface CollegeCalendar {
  season: number; gender: 'm' | 'w'; phase: CollegePhase; promote: boolean;
  window: { starts_on: string; ends_on: string | null };
  next: { phase: CollegePhase; on: string; label: string } | null;
  conference: { total: number; done: number; live: number; upcoming: number; finals_today: number; first: string | null; last: string | null };
  ncaa: { first: string; last: string; round: string | null; games_today: number; champion: string | null } | null;
  source: 'tournaments' | 'typical';
}
export const PHASE_LABEL: Record<CollegePhase, string> = {
  preseason: 'Preseason', regular: 'Regular season', conference_tournaments: 'Conference tournaments', selection: 'Selection Monday',
  ncaa: 'NCAA tournament', college_cup: 'College Cup', done: 'Season over',
};
