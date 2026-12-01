import { createContext, useCallback, useContext, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { useProGender } from './proGender';
import { seasonForDate, type CollegeCalendar } from './season';
import type { PlayoffKey, ProPlayoffCalendar } from './playoffs';

/** /api/meta's calendar: the college season per gender, and the US pro playoffs (calendar.pro.mls / .nwsl). */
export type SiteCalendar = Record<'m' | 'w', CollegeCalendar> & { pro?: Partial<Record<PlayoffKey, ProPlayoffCalendar | null>> };

export interface Filters {
  season: number; gender: 'm' | 'w'; seasons: number[]; currentSeason: number | null;
  /** Where the current season stands, per gender (/api/meta; null until it lands). */
  calendar: SiteCalendar | null;
}
const Ctx = createContext<Filters>({ season: seasonForDate(), gender: 'm', seasons: [], currentSeason: null, calendar: null });

export function FiltersProvider({ children }: { children: ReactNode }) {
  const [sp] = useSearchParams();
  const meta = useQuery({ queryKey: ['meta'], queryFn: () => api<{ currentSeason: number; seasons: number[]; calendar?: SiteCalendar }>('/api/meta') });
  const season = Number(sp.get('season') ?? meta.data?.currentSeason ?? seasonForDate());
  // The one Men/Women setting, shared with Pro and International (?gender wins, then the stored choice).
  const [gender] = useProGender();
  return <Ctx.Provider value={{ season, gender, seasons: meta.data?.seasons ?? [], currentSeason: meta.data?.currentSeason ?? null, calendar: meta.data?.calendar ?? null }}>{children}</Ctx.Provider>;
}

export const useFilters = () => useContext(Ctx);

export const genderLabel = (g: string | null | undefined, form: 'short' | 'long' = 'long') => (g === 'w' ? (form === 'short' ? 'W' : "women's") : (form === 'short' ? 'M' : "men's"));
const DIVISIONS: Record<string, string> = { d1: 'Division I', d2: 'Division II', d3: 'Division III' };
export const divisionLabel = (d: string | null | undefined) => (d ? DIVISIONS[d] ?? d.toUpperCase() : '');
export const divisionShort = (d: string | null | undefined) => (d ? d.toUpperCase() : '');

/**
 * Builds an href that carries the global season/gender unless the target already sets them.
 * Page-local parameters (division, stat, page, tab…) deliberately do not travel between pages.
 */
export function useHref() {
  const [sp] = useSearchParams();
  const season = sp.get('season'), gender = sp.get('gender');
  return useCallback((path: string, overrides: Record<string, string | number | null | undefined> = {}) => {
    const [base, query = ''] = path.split('?');
    const p = new URLSearchParams(query);
    if (season && !p.has('season')) p.set('season', season);
    if (gender && !p.has('gender')) p.set('gender', gender);
    for (const [k, v] of Object.entries(overrides)) { if (v == null || v === '') p.delete(k); else p.set(k, String(v)); }
    const s = p.toString();
    return s ? `${base}?${s}` : base!;
  }, [season, gender]);
}

/** @deprecated use useHref */
export const useKeepQuery = useHref;
