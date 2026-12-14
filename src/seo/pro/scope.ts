// Which pro pages the sitemaps list (Evan, 2026-12-14). The site has ~338k indexable pro players, 28k clubs and
// ~108k finals a year back to 2000; listing all of them on a site Google had just re-ranked lower would have
// asked it to judge a million thin templated pages. The sitemaps list only the US pro leagues and the top five
// European leagues over the last few seasons. Pages outside the scope still render and stay indexable; they are
// just not submitted. Widen here (one list) when the listed pages rank.
export const SITEMAP_LEAGUES: readonly { id: number; slug: string }[] = [
  { id: 253, slug: 'usa-major-league-soccer' },
  { id: 254, slug: 'usa-nwsl-women' },
  { id: 1130, slug: 'usa-usl-super-league' },
  { id: 255, slug: 'usa-usl-championship' },
  { id: 489, slug: 'usa-usl-league-one' },
  { id: 909, slug: 'usa-mls-next-pro' },
  { id: 39, slug: 'england-premier-league' },
  { id: 140, slug: 'spain-la-liga' },
  { id: 78, slug: 'germany-bundesliga' },
  { id: 135, slug: 'italy-serie-a' },
  { id: 61, slug: 'france-ligue-1' },
];
export const SITEMAP_LEAGUE_IDS: readonly number[] = SITEMAP_LEAGUES.map((l) => l.id);

/** Seasons before the current calendar year that still count (2 = 2024-2026 in 2026). */
export const SITEMAP_SEASONS_BACK = 2;
export const firstSitemapSeason = (now = new Date()): number => now.getUTCFullYear() - SITEMAP_SEASONS_BACK;
