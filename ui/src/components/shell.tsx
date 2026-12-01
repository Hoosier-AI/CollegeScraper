// The frame around every page: a one-line top bar, a bottom tab bar on phones, the season/gender controls,
// and the pages shown when a route is missing or throws.
import { promotedPlayoff } from '../lib/playoffs';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Link, NavLink, isRouteErrorResponse, useLocation, useRouteError, useSearchParams } from 'react-router-dom';
import { ChevronDown, Gauge, Home as HomeIcon, MoreHorizontal, Search, Shield, Star, X } from 'lucide-react';
import { GENDER_PAGES, useGender, useGenderSync } from '../lib/proGender';
import { isIntlPath, isProPath as isProSection, sectionOf, type Section } from '../lib/section';
import { ABOUT_LINKS, AREA_LABEL, AREA_NAV, SHEET_SLOTS, areaNav, navItemFor, phoneBar, under, type NavItem } from '../lib/nav';
import { useFilters } from '../lib/filters';
import { useAdmin, clearToken } from '../lib/api';
import { isNative } from '../lib/platform';
import { useUrlPatch } from '../lib/urlState';
import { Logo } from './Brand';
import { UniversalSearch } from '../pages/home/UniversalSearch';
import { SegmentedControl, Select } from './primitives';

const ADMIN_ITEM: NavItem = { key: 'console', to: '/console', label: 'Console', icon: Gauge, hint: 'Crawls, jobs and data quality' };
/** Pro or International: the halves that share pages, search and the men's/women's toggle. */
export const isProPath = (path: string) => isProSection(path) || isIntlPath(path);
const AREA_HOME: Record<Section, string> = { college: '/matches', pro: '/pro/matches', intl: '/intl/matches' };

/** Closes a popover on a click outside it, on Escape and when the page changes. */
function useDismiss(open: boolean, close: () => void, ref: RefObject<HTMLElement | null>) {
  const { pathname, search } = useLocation();
  useEffect(() => { close(); }, [pathname, search]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) close(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', onDoc); document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** The three areas. Wider screens: a segmented switch; phones: one button naming the area, opening the list. On the
 *  home page none is lit. */
function AreaSwitch({ section }: { section: Section | null }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), root);
  const cls = (on: boolean) => `rounded-md px-2.5 py-1 text-xs font-semibold transition-colors duration-150 coarse:py-2 ${on ? 'bg-field-950 text-pitch-300' : 'text-chalk-400 hover:text-chalk-100'}`;
  const areas: Section[] = ['college', 'pro', 'intl'];
  return (
    <>
      <nav aria-label="Area" className="hidden shrink-0 items-center gap-0.5 rounded-lg bg-field-900 p-0.5 sm:flex">
        {areas.map((a) => <Link key={a} to={AREA_HOME[a]} className={cls(section === a)} aria-current={section === a ? 'true' : undefined}>{AREA_LABEL[a]}</Link>)}
      </nav>
      <div ref={root} className="relative shrink-0 sm:hidden">
        <button type="button" className="flex min-h-11 items-center gap-1.5 rounded-md pr-1 text-sm font-semibold text-chalk-100" aria-expanded={open} aria-haspopup="true" aria-controls="area-menu" onClick={() => setOpen((v) => !v)}>
          <Logo withText={false} size={24} />{section ? AREA_LABEL[section] : 'Scores'}<ChevronDown size={14} aria-hidden className="text-chalk-400" />
        </button>
        {open && (
          <nav id="area-menu" aria-label="Area" className="absolute left-0 top-full z-40 mt-1 w-56 rounded-lg border border-field-700 bg-field-900 p-1 shadow-xl shadow-black/50">
            <Link to="/" className="flex min-h-11 items-center gap-2 rounded-md px-3 text-sm text-chalk-200 hover:bg-field-800"><HomeIcon size={16} aria-hidden />Home</Link>
            {areas.map((a) => <Link key={a} to={AREA_HOME[a]} aria-current={section === a ? 'true' : undefined} className={`flex min-h-11 items-center rounded-md px-3 text-sm hover:bg-field-800 ${section === a ? 'font-semibold text-pitch-300' : 'text-chalk-200'}`}>{AREA_LABEL[a]}</Link>)}
          </nav>
        )}
      </div>
    </>
  );
}

const barLink = (on: boolean) => `whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors duration-150 ${on ? 'bg-field-800 text-chalk-100' : 'text-chalk-400 hover:text-chalk-100'}`;

/** The area's menu on the header: as many slots as fit in the room between the area switch and search, in order,
 *  then More with the rest and the area's own pages. Measured, not set by breakpoints: the room depends on the logo,
 *  the search box, the season and gender controls and the browser's fonts, and fixed breakpoints left the last slots
 *  under the search box at some widths (2026-10-14). */
function AreaNav({ area, admin }: { area: Section; admin: boolean }) {
  const { pathname } = useLocation();
  const { calendar, gender } = useFilters();
  const playoff = promotedPlayoff(calendar?.pro, gender);
  const { slots, more } = areaNav(area, { tournament: calendar?.[gender]?.promote, playoffs: playoff ? 'Playoffs' : null });
  const extras = admin ? [...more, ADMIN_ITEM] : more;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const room = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(slots.length);
  useDismiss(open, () => setOpen(false), root);
  useLayoutEffect(() => {
    const el = room.current, r = ruler.current;
    if (!el || !r) return;
    const measure = () => {
      // The ruler holds every slot then the More button, at their real sizes.
      const widths = [...r.children].map((c) => (c as HTMLElement).getBoundingClientRect().width);
      const moreW = widths.pop() ?? 0, gap = 2, avail = el.clientWidth;
      let k = widths.length;
      const need = (n: number) => widths.slice(0, n).reduce((a, w) => a + w + gap, 0) + (n < widths.length || extras.length ? moreW : 0);
      while (k > 0 && need(k) > avail) k -= 1;
      setFit(k);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    document.fonts?.ready.then(measure).catch(() => {});
    return () => ro.disconnect();
  }, [area, extras.length, slots.length]);
  const shown = slots.slice(0, fit), rest = slots.slice(fit);
  const inMore = [...rest, ...extras].some((i) => under(pathname, i.to));
  return (
    <div ref={room} className="relative hidden min-w-0 flex-1 md:block">
      {/* Clipped so the full-width ruler never widens the page. */}
      <div aria-hidden className="pointer-events-none invisible absolute inset-0 overflow-hidden">
        <div ref={ruler} className="flex w-max gap-0.5">
          {slots.map((n) => <span key={n.key} className={barLink(false)}>{n.label}{n.badge && <NavBadge>{n.badge}</NavBadge>}</span>)}
          <span className={`${barLink(false)} inline-flex items-center gap-1`}>More<ChevronDown size={14} /></span>
        </div>
      </div>
      <nav aria-label="Main" className="flex items-center gap-0.5">
        {shown.map((n) => <NavLink key={n.key} to={n.to} className={({ isActive }) => barLink(isActive)}>{n.label}{n.badge && <NavBadge>{n.badge}</NavBadge>}</NavLink>)}
        {(rest.length > 0 || extras.length > 0) && (
          <div ref={root} className="relative">
            <button type="button" className={`${barLink(inMore)} inline-flex items-center gap-1`} aria-expanded={open} aria-haspopup="true" aria-controls="more-menu" onClick={() => setOpen((v) => !v)}>
              More<ChevronDown size={14} aria-hidden className={`transition-transform duration-150 ${open ? 'rotate-180' : ''}`} />
            </button>
            {open && (
              <div id="more-menu" className="absolute right-0 top-full z-40 mt-1 w-72 rounded-lg border border-field-700 bg-field-900 p-1 shadow-xl shadow-black/50">
                {rest.length > 0 && <ul>{rest.map((n) => <li key={n.key}><MenuLink n={n} on={under(pathname, n.to)} /></li>)}</ul>}
                {extras.length > 0 && <ul className={rest.length ? 'mt-1 border-t border-field-700 pt-1' : ''}>{extras.map((n) => <li key={n.key}><MenuLink n={n} on={under(pathname, n.to)} /></li>)}</ul>}
              </div>
            )}
          </div>
        )}
      </nav>
    </div>
  );
}

/** The mark next to a promoted item ("Live"): small, the live colour, no motion. */
function NavBadge({ children }: { children: ReactNode }) {
  return <span className="ml-1.5 inline-block rounded-sm bg-live/15 px-1 align-[1px] text-2xs font-semibold uppercase tracking-wide text-live">{children}</span>;
}

function MenuLink({ n, on }: { n: NavItem; on: boolean }) {
  return (
    <Link to={n.to} aria-current={on ? 'page' : undefined} className={`flex min-h-10 items-start gap-2.5 rounded-md px-3 py-2 hover:bg-field-800 ${on ? 'bg-field-800' : ''}`}>
      <n.icon size={16} aria-hidden className={`mt-0.5 shrink-0 ${on ? 'text-pitch-300' : 'text-chalk-400'}`} />
      <span className="min-w-0"><span className={`block text-sm font-medium ${on ? 'text-chalk-100' : 'text-chalk-200'}`}>{n.label}</span>{n.hint && <span className="block text-xs text-chalk-500">{n.hint}</span>}</span>
    </Link>
  );
}

// The season control only means something on the college data pages.
const FILTERLESS = ['/', '/admin', '/search', '/console'];

export function TopBar() {
  useGenderSync();
  // The phone app has no console (lib/platform.ts), so never its menu item.
  const admin = useAdmin() && !isNative;
  const { pathname } = useLocation();
  const home = pathname === '/';
  const section = sectionOf(pathname);
  // Season is a college filter; pro pages carry their own season pickers.
  const showSeason = section === 'college' && !FILTERLESS.includes(pathname);
  // Men's or women's on every list page, in every area; a team, player or match is one already.
  const showGender = GENDER_PAGES.test(pathname);
  // Search: one box over all three areas, behind an icon that opens a full-width row (the menu keeps the header's room).
  const [searching, setSearching] = useState(false);
  useEffect(() => { setSearching(false); }, [pathname]);
  const searchRow = useRef<HTMLDivElement>(null);
  useEffect(() => { if (searching) searchRow.current?.querySelector('input')?.focus(); }, [searching]);
  return (
    <header className="sticky top-0 z-30 border-b border-field-700/70 bg-field-950" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      <div className="gutter mx-auto flex h-14 max-w-page items-center gap-2 sm:gap-4">
        <Link to="/" className="hidden shrink-0 rounded sm:block" aria-label="Plaibook Live home"><Logo size={34} className="hidden xl:inline-flex" /><Logo withText={false} size={28} className="xl:hidden" /></Link>
        <AreaSwitch section={home ? null : section} />
        {/* The home page belongs to no one area: its search and the switch are the way in. */}
        {!home && <AreaNav area={section} admin={admin} />}
        {!home && <div className="flex-1 md:hidden" />}
        {home && <div className="flex-1" />}
        <button type="button" className="btn-quiet btn-icon shrink-0" aria-label={searching ? 'Close search' : 'Search'} aria-expanded={searching} aria-controls="site-search-row" onClick={() => setSearching((v) => !v)}>
          {searching ? <X size={19} /> : <Search size={19} />}
        </button>
        <Link to="/following" className={`btn-quiet btn-icon hidden shrink-0 md:inline-flex ${pathname === '/following' ? 'text-pitch-300' : ''}`} aria-label="My teams" title="My teams"><Star size={19} /></Link>
        {showSeason && <SeasonPicker />}
        {showGender && <GenderToggle />}
        {admin && <button className="btn-quiet btn-sm hidden lg:inline-flex" onClick={() => clearToken()}><Shield size={14} /> Sign out</button>}
      </div>
      {searching && (
        <div id="site-search-row" ref={searchRow} className="gutter mx-auto max-w-page border-t border-field-700 py-2" onKeyDown={(e) => { if (e.key === 'Escape') setSearching(false); }}>
          <UniversalSearch size="md" />
        </div>
      )}
    </header>
  );
}

/** Phones: the same five on every page. Scores, My teams, Competitions, Stats, and More for the rest: the area
 *  switch, the area's other pages, and the about and legal links the footer carries on wide screens. */
export function BottomBar() {
  // The phone app has no console (lib/platform.ts), so never its menu item.
  const admin = useAdmin() && !isNative;
  const { pathname } = useLocation();
  const [sheet, setSheet] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(sheet, () => setSheet(false), root);
  const area = sectionOf(pathname);
  const { slots, more } = AREA_NAV[area];
  const items = phoneBar(area);
  const isOn = (n: (typeof items)[number]) => (n.to === '/' ? pathname === '/' : false) || n.lit.some((t) => under(pathname, t));
  const rest = [...SHEET_SLOTS.map((k) => slots.find((x) => x.key === k)!).filter(Boolean), ...more, ...(admin ? [ADMIN_ITEM] : [])];
  const inRest = !items.some(isOn);
  const tab = (on: boolean) => `flex min-h-[54px] flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${on ? 'text-pitch-300' : 'text-chalk-500'}`;
  return (
    <div ref={root} className="md:hidden">
      {sheet && (
        <div id="more-sheet" className="fixed inset-x-0 z-30 max-h-[76dvh] overflow-auto rounded-t-xl bg-field-900 p-2 shadow-2xl shadow-black/60" style={{ bottom: 'calc(54px + env(safe-area-inset-bottom))' }}>
          <nav aria-label="Area" className="m-1 grid grid-cols-3 gap-0.5 rounded-lg bg-field-950 p-0.5">
            {(['college', 'pro', 'intl'] as Section[]).map((a) => <Link key={a} to={AREA_HOME[a]} aria-current={area === a && pathname !== '/' ? 'true' : undefined} className={`flex min-h-10 items-center justify-center rounded-md text-sm font-medium ${area === a && pathname !== '/' ? 'bg-field-800 text-pitch-300' : 'text-chalk-400'}`}>{AREA_LABEL[a]}</Link>)}
          </nav>
          <ul className="grid grid-cols-1 gap-0.5">{rest.map((n) => <li key={n.key}><MenuLink n={n} on={under(pathname, n.to)} /></li>)}</ul>
          <nav aria-label="About and legal" className="mt-2 flex flex-wrap gap-x-4 gap-y-1 border-t border-field-700/60 px-3 pb-2 pt-3 text-xs text-chalk-400">
            {ABOUT_LINKS.map(([to, label]) => <Link key={to} to={to} className="py-1 hover:text-chalk-100">{label}</Link>)}
          </nav>
          <p className="px-3 pb-2 text-2xs leading-relaxed text-chalk-500">Team names, logos and competition names are trademarks of their owners. Plaibook Live is independent and is not affiliated with or endorsed by the NCAA, any conference, school, league or federation. © {new Date().getFullYear()} Plaibook Technologies, Inc.</p>
        </div>
      )}
      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 border-t border-field-700/70 bg-field-950" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
        <div className="grid grid-cols-5">
          {items.map((n) => { const on = isOn(n) && !sheet; return (
            <Link key={n.key} to={n.to} aria-current={on ? 'page' : undefined} className={tab(on)}><n.icon size={20} aria-hidden strokeWidth={on ? 2.25 : 1.75} /><span>{n.label}</span></Link>
          ); })}
          <button type="button" className={tab(sheet || inRest)} aria-expanded={sheet} aria-controls="more-sheet" onClick={() => setSheet((v) => !v)}>
            <MoreHorizontal size={20} aria-hidden strokeWidth={sheet || inRest ? 2.25 : 1.75} /><span>More</span>
          </button>
        </div>
      </nav>
    </div>
  );
}

function GenderToggle() {
  const [gender, setGender] = useGender();
  return <SegmentedControl label="Men's or women's" size="sm" value={gender} onChange={setGender} options={[{ value: 'm', label: 'Men' }, { value: 'w', label: 'Women' }]} />;
}

function SeasonPicker() {
  const [sp] = useSearchParams();
  const { seasons, currentSeason } = useFilters();
  const patch = useUrlPatch();
  const season = sp.get('season') ?? String(currentSeason ?? new Date().getFullYear());
  const list = seasons.length ? seasons : [Number(season)];
  return <Select aria-label="Season" className="h-9 !pr-7 text-sm" value={season} onChange={(v) => patch({ season: v === String(currentSeason) ? null : v })} options={list.map((s) => ({ value: String(s), label: String(s) }))} />;
}

/** Area / Section / Entity above a detail page: the area goes to its matches, the section to its list. */
export function Crumbs({ items }: { items: { label: ReactNode; to?: string }[] }) {
  const { pathname } = useLocation();
  const area = sectionOf(pathname);
  const section = navItemFor(area, pathname);
  const all = [{ label: AREA_LABEL[area], to: AREA_HOME[area] }, ...(section ? [{ label: section.label, to: section.to }] : []), ...items];
  return (
    <nav aria-label="Breadcrumb" className="text-xs text-chalk-500">
      <ol className="flex flex-wrap items-center gap-x-1.5">
        {all.map((c, i) => (
          <li key={i} className="flex min-w-0 items-center gap-x-1.5">
            {i > 0 && <span aria-hidden className="text-chalk-600">/</span>}
            {c.to && i < all.length - 1 ? <Link to={c.to} className="hover:text-chalk-200">{c.label}</Link> : <span aria-current={i === all.length - 1 ? 'page' : undefined} className="truncate text-chalk-400">{c.label}</span>}
          </li>
        ))}
      </ol>
    </nav>
  );
}

const FOOTER_COLUMNS: { title: string; links: [string, string][] }[] = [
  { title: 'College', links: [['/matches', 'Matches'], ['/conferences', 'Conferences'], ['/rankings', 'Rankings'], ['/team-of-the-week', 'Team of the week'], ['/tournament', 'NCAA tournament'], ['/tv', 'On TV']] },
  { title: 'Pro and International', links: [['/pro/matches', 'Pro matches'], ['/pro/leagues', 'Leagues'], ['/pro/abroad', 'Americans abroad'], ['/intl/matches', 'International matches'], ['/intl/tournaments', 'Tournaments'], ['/intl/rankings', 'World rankings']] },
  { title: 'About', links: [['/about', 'About Plaibook Live'], ['/contact', 'Contact'], ['/corrections', 'Report an error or request removal'], ['/sources', 'Credits'], ['/data-use', 'Data use and bots'], ['/advertise', 'Advertise with us']] },
  { title: 'Legal', links: [['/terms', 'Terms of use'], ['/privacy', 'Privacy'], ['/privacy#browser', 'Cookies and storage'], ['/privacy-choices', 'Your privacy choices'], ['/copyright', 'Copyright'], ['/accessibility', 'Accessibility']] },
];

export function Footer() {
  const { pathname } = useLocation();
  const year = new Date().getFullYear();
  // The phone app has no ads: no page about buying them and none about ad choices (the same two lib/nav.ts drops).
  const columns = isNative ? FOOTER_COLUMNS.map((c) => ({ ...c, links: c.links.filter(([to]) => to !== '/advertise' && to !== '/privacy-choices') })) : FOOTER_COLUMNS;
  const link = (to: string, label: string) => (to.includes('#')
    ? <a href={to} className="inline-block py-1 text-chalk-300 hover:text-pitch-300">{label}</a>
    : <Link to={to} className="inline-block py-1 text-chalk-300 hover:text-pitch-300">{label}</Link>);
  return (
    <footer className="mt-16 hidden border-t border-field-700/70 bg-field-900/40 md:block">
      <div className="gutter mx-auto w-full max-w-page pb-28 pt-10 md:pb-10">
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,3fr)]">
          <div className="space-y-3">
            <Link to="/" aria-label="Plaibook Live home" className="inline-block"><Logo size={26} /></Link>
            <p className="max-w-xs text-sm leading-relaxed text-chalk-300">Free soccer stats for NCAA college soccer, professional leagues and international football.</p>
            {!isNative && <p className="text-sm"><a href="https://apps.apple.com/app/id6840205052" className="font-medium text-pitch-300 hover:text-pitch-200">Get Plaibook Live for iPhone and iPad</a></p>}
            {!isNative && <p className="text-sm text-chalk-400">Coaching a team? <a href="https://www.plaibook.soccer/?utm_source=stats&amp;utm_medium=referral&amp;utm_campaign=footer" className="text-pitch-300 hover:text-pitch-200">Coach with Tekki</a>, Plaibook's AI assistant for soccer coaches. Every Coach+ tool is free for 14 days, no card.</p>}
          </div>
          <nav aria-label="Footer" className="grid grid-cols-2 gap-x-6 gap-y-6 sm:grid-cols-4">
            {columns.map((c) => (
              <div key={c.title}>
                <h2 className="mb-2 text-xs font-semibold text-chalk-100">{c.title}</h2>
                <ul className="space-y-0.5 text-sm">{c.links.map(([to, label]) => <li key={to}>{link(to, label)}</li>)}</ul>
              </div>
            ))}
          </nav>
        </div>
        <div className="mt-8 space-y-2 border-t border-field-700 pt-5 text-xs leading-relaxed text-chalk-500">
          <p>Team names, logos and competition names are trademarks of their owners. Plaibook Live is independent and is not affiliated with or endorsed by the NCAA, any conference, school, league or federation.</p>
          <p className="flex flex-wrap gap-x-4 gap-y-1 pt-1 text-chalk-400">
            <span>© {year} Plaibook Technologies, Inc.</span>
            <span>Stats are provided as-is. <Link to="/corrections" className="text-chalk-300 hover:text-pitch-300">See an error? Report it.</Link></span>
            <span>We don't sell your data. See <Link to="/privacy" className="text-chalk-300 hover:text-pitch-300">Privacy</Link>.</span>
          </p>
        </div>
      </div>
    </footer>
  );
}

/** Moves focus to the page content after navigation so keyboard and screen-reader users start at the top. */
export function useFocusMain() {
  const { pathname } = useLocation();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    document.getElementById('main')?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [pathname]);
}

export function NotFound() {
  return (
    <div className="mx-auto max-w-lg py-16 text-center">
      <p className="display text-4xl text-chalk-100">Not here</p>
      <p className="mt-3 text-chalk-300">There is no page at this address. It may have moved, or the link was cut short.</p>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        <Link to="/" className="btn-primary">Go to the home page</Link>
        <Link to="/teams" className="btn-ghost">Browse teams</Link>
      </div>
    </div>
  );
}

export function RouteError() {
  const err = useRouteError();
  const msg = isRouteErrorResponse(err) ? `${err.status} ${err.statusText}` : err instanceof Error ? err.message : 'Something went wrong';
  return (
    <div className="mx-auto max-w-lg py-16 text-center">
      <p className="display text-3xl text-chalk-100">This page hit a problem</p>
      <p className="mt-3 text-chalk-300">{msg}</p>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        <button className="btn-primary" onClick={() => window.location.reload()}>Reload</button>
        <Link to="/" className="btn-ghost">Go to the home page</Link>
      </div>
    </div>
  );
}
