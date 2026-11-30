import { describe, expect, it } from 'vitest';
import { collegeCalendar, typicalDates, type CalendarInput } from '../src/college/calendar.js';

const conf = (first: string, last: string, status: 'done' | 'live' | 'upcoming', finalDate: string | null = null) => ({ status, first, last, final: finalDate ? { home: null, away: null, shootout: false, date: finalDate } : null });
const bracket = (champion: string | null, played = 4): CalendarInput['ncaa'] => ({
  first: '2026-11-13', last: '2026-12-13', champion,
  rounds: [
    { label: 'First round', dates: ['2026-11-13', '2026-11-13'], played: 2, total: 2 },
    { label: 'Second round', dates: ['2026-11-16'], played: played > 1 ? 1 : 0, total: 1 },
    { label: 'Quarterfinals', dates: ['2026-11-21'], played: played > 2 ? 1 : 0, total: 1 },
    { label: 'Semifinals', dates: ['2026-12-11', '2026-12-11'], played: played > 3 ? 2 : 0, total: 2 },
    { label: 'Final', dates: ['2026-12-13'], played: champion ? 1 : 0, total: 1 },
  ],
});
const at = (today: string, extra: Partial<CalendarInput> = {}) => collegeCalendar({ season: 2026, gender: 'm', today, conference: [], ncaa: null, ...extra });

describe('the college calendar', () => {
  it('walks the typical dates when nothing is known yet', () => {
    expect(at('2026-07-15').phase).toBe('preseason');
    expect(at('2026-08-10').phase).toBe('regular');
    expect(at('2026-09-30')).toMatchObject({ phase: 'regular', promote: false, source: 'typical', next: { phase: 'conference_tournaments', on: '2026-10-25' } });
    expect(at('2026-10-25')).toMatchObject({ phase: 'conference_tournaments', promote: true, next: { phase: 'selection', on: '2026-11-09' } });
    expect(at('2026-11-10')).toMatchObject({ phase: 'selection', next: { phase: 'ncaa', on: '2026-11-12' } });
    expect(at('2026-11-20').phase).toBe('ncaa');
    expect(at('2026-12-05').phase).toBe('college_cup');
    expect(at('2026-12-25')).toMatchObject({ phase: 'done', promote: false, next: { phase: 'regular', on: '2027-08-10', label: '2027 season' } });
  });
  it('June belongs to the finished season and July to the next', () => {
    expect(at('2027-06-30').phase).toBe('done');
    expect(collegeCalendar({ season: 2027, gender: 'm', today: '2027-07-01', conference: [], ncaa: null }).phase).toBe('preseason');
    // Asked about an old season on any day: done; a future one: preseason, never promoted.
    expect(collegeCalendar({ season: 2025, gender: 'w', today: '2026-11-20', conference: [], ncaa: null })).toMatchObject({ phase: 'done', promote: false });
    expect(collegeCalendar({ season: 2027, gender: 'w', today: '2026-11-20', conference: [], ncaa: null })).toMatchObject({ phase: 'preseason', promote: false });
  });
  it('takes the conference tournaments\' real dates, then Selection Monday the day after the last final', () => {
    const conference = [conf('2026-10-26', '2026-11-08', 'done', '2026-11-08'), conf('2026-11-04', '2026-11-15', 'live'), conf('2026-11-12', '2026-11-16', 'upcoming')];
    const c = at('2026-11-08', { conference });
    expect(c).toMatchObject({ phase: 'conference_tournaments', source: 'tournaments', window: { starts_on: '2026-10-26', ends_on: '2026-11-16' }, next: { phase: 'selection', on: '2026-11-17' } });
    expect(c.conference).toEqual({ total: 3, done: 1, live: 1, upcoming: 1, finals_today: 1, first: '2026-10-26', last: '2026-11-16' });
    expect(at('2026-10-24', { conference })).toMatchObject({ phase: 'regular', next: { phase: 'conference_tournaments', on: '2026-10-26' } });
    expect(at('2026-11-17', { conference })).toMatchObject({ phase: 'selection', window: { starts_on: '2026-11-17', ends_on: '2026-11-18' }, next: { phase: 'ncaa', on: '2026-11-19' } });
  });
  it('follows the NCAA bracket: first round, the College Cup, the champion', () => {
    expect(at('2026-11-10', { ncaa: bracket(null, 0) })).toMatchObject({ phase: 'selection', window: { starts_on: '2026-11-10', ends_on: '2026-11-12' } });
    expect(at('2026-11-16', { ncaa: bracket(null, 1) })).toMatchObject({ phase: 'ncaa', ncaa: { round: 'Second round', games_today: 1, champion: null }, next: { phase: 'college_cup', on: '2026-12-11' } });
    expect(at('2026-12-11', { ncaa: bracket(null, 3) })).toMatchObject({ phase: 'college_cup', ncaa: { round: 'Semifinals', games_today: 2 }, window: { starts_on: '2026-12-11', ends_on: '2026-12-13' } });
    expect(at('2026-12-13', { ncaa: bracket('Indiana') })).toMatchObject({ phase: 'college_cup', ncaa: { champion: 'Indiana', round: null }, next: null });
    expect(at('2026-12-14', { ncaa: bracket('Indiana') })).toMatchObject({ phase: 'done', promote: false });
  });
  it('a bracket whose later rounds have no dates yet is still in the NCAA rounds, not the College Cup', () => {
    // 2026-11-30 in production: third round played, quarterfinals scheduled, semifinals and final undated.
    const ncaa: CalendarInput['ncaa'] = { first: '2026-11-19', last: '2026-12-05', champion: null, rounds: [
      { label: 'First round', dates: ['2026-11-19', '2026-11-20'], played: 16, total: 16 },
      { label: 'Second round', dates: ['2026-11-23'], played: 16, total: 16 },
      { label: 'Third round', dates: ['2026-11-28', '2026-11-30'], played: 7, total: 8 },
      { label: 'Quarterfinals', dates: ['2026-12-05'], played: 0, total: 4 },
      { label: 'Semifinals', dates: [], played: 0, total: 0 },
      { label: 'Final', dates: [], played: 0, total: 0 },
    ] };
    const c = at('2026-11-30', { ncaa });
    expect(c).toMatchObject({ phase: 'ncaa', promote: true, window: { starts_on: '2026-11-19', ends_on: '2026-12-05' }, next: { phase: 'college_cup', on: '2026-12-06' }, ncaa: { round: 'Third round', games_today: 1 } });
    expect(at('2026-12-06', { ncaa }).phase).toBe('college_cup');
    expect(at('2026-12-21', { ncaa }).phase).toBe('done');
  });
  it('typical dates are the jobs\' windows', () => {
    expect(typicalDates(2026)).toMatchObject({ bracketWatchFrom: '2026-11-01', end: '2026-12-20', selection: '2026-11-09' });
  });
});
