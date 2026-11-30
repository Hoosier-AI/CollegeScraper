// Query helpers against the loading flicker (2026-12). A page that swapped its whole body for a skeleton on every
// season, gender or filter change, or showed "no matches" for the moment the previous answer was still the placeholder,
// read as the data "pulling up, going, coming back". Keep the previous answer on screen (dimmed) while the next loads,
// and only call a list empty once the answer on screen is the real one.
import { keepPreviousData, type QueryKey } from '@tanstack/react-query';

export { keepPreviousData };

/** Keep the previous answer while the first `prefix` parts of the key are unchanged: the same team's page across
 *  seasons keeps its header and tabs, a different team starts from the skeleton. */
export function keepSame<T>(prefix: number) {
  return (prev: T | undefined, prevQuery: { queryKey: QueryKey } | undefined, key?: QueryKey): T | undefined => {
    if (!prev || !prevQuery) return undefined;
    // React Query passes the previous query only; the current key is read from the page by closure where needed.
    const a = prevQuery.queryKey.slice(0, prefix), b = (key ?? []).slice(0, prefix);
    return key ? (JSON.stringify(a) === JSON.stringify(b) ? prev : undefined) : prev;
  };
}

/** Whether the list on screen is really empty: the query settled and the data shown is not a placeholder. */
export const isEmpty = (q: { isSuccess: boolean; isPlaceholderData: boolean }, rows: { length: number } | null | undefined): boolean => q.isSuccess && !q.isPlaceholderData && !(rows?.length);

/** The class that dims a block while its next answer loads. */
export const dimWhile = (busy: boolean) => (busy ? 'opacity-60 transition-opacity duration-150' : 'transition-opacity duration-150');
