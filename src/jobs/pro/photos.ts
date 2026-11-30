// pro-photos (2026-12): a real headshot for every pro player we show, in the order Evan set: the club's own photo
// where a club publishes one on a site we may crawl (none of the US leagues' clubs today: MLS, NWSL and MLS Next
// Pro club sites run on the leagues' platforms, which we do not crawl; USL clubs' sites are their own but have no
// one roster template), then Wikidata's portrait (P18, a Wikimedia Commons file; no credit line by policy, 2026-11-16),
// then the provider's 150 px photo when it is a real face. The provider's grey silhouette (one file for every player
// without a photo) is cleared, so the site and Plaibook draw initials instead of a grey ghost.
//
// Who: the players in the current squads of the US scene's leagues (MLS, NWSL, USL, MLS Next Pro, Super League), the
// least recently checked first, `limit` a run (nightly; 1,200 takes about four hours at a request a second per host,
// so the US scene's 6,200 players are covered in a week and re-checked monthly). Minors (under 18 by the provider's birth date) are never
// looked up: they keep what the provider gives and the site's own minor rule. `photo_blocked` rows are left alone.
// params: { limit?: number (1200), league?: number, player?: number, force?: boolean, recheck_days?: number (30) }
import { registerJob, type JobContext } from '../runner.js';
import { makeFetcher } from '../fetcher.js';
import { selectAll, selectIn } from '../../db/client.js';
import { isUsScene } from '../../sources/apiFootball/leagues.js';
import { isMinor } from '../../pro/minor.js';
import { judge } from '../../photos/quality.js';
import { storeHeadshot } from '../../photos/store.js';
import { HttpError } from '../../http/client.js';

interface PlayerRow { id: number; display_name: string; photo: string | null; photo_provider: string | null; photo_source: string | null; photo_px: number | null; photo_checked_at: string | null; photo_blocked: boolean; wikidata_qid: string | null; birth_date: string | null }

/** Commons file name → the file at `width` px (Special:FilePath redirects to upload.wikimedia.org). */
export const commonsUrl = (file: string, width = 1024) => `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file.replace(/^File:/i, '').replace(/ /g, '_'))}?width=${width}`;

/** The P18 (image) claim of each item, from one wbgetentities call per 50. */
async function portraitFiles(f: ReturnType<typeof makeFetcher>, qids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < qids.length; i += 50) {
    const batch = qids.slice(i, i + 50);
    const res = await f.get(`https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims&ids=${batch.join('|')}`, { accept: 'application/json', noStore: true, documentedApi: true }).catch(() => null);
    if (!res) continue;
    let json: any; try { json = JSON.parse(res.text); } catch { continue; }
    for (const [qid, e] of Object.entries<any>(json?.entities ?? {})) {
      const claims = ((e?.claims?.P18 ?? []) as any[]).filter((c) => c.rank !== 'deprecated');
      const preferred = claims.find((c) => c.rank === 'preferred') ?? claims[0];
      const file = preferred?.mainsnak?.datavalue?.value;
      if (typeof file === 'string' && /\.(jpe?g|png|webp)$/i.test(file)) out.set(qid, file);
    }
  }
  return out;
}

export async function proPhotos(ctx: JobContext): Promise<void> {
  const db = ctx.db;
  const f = makeFetcher(db);
  const limit = Math.max(1, Math.min(5000, Number(ctx.params.limit) || 1200));
  const recheckMs = (Number(ctx.params.recheck_days) || 30) * 86400_000;
  const now = new Date().toISOString();

  // The players: one (`player`), one league's squads (`league`), or every US-scene league's current squads.
  let ids: number[];
  if (ctx.params.player) ids = [Number(ctx.params.player)];
  else {
    const leagues = (await selectAll<{ id: number; country: string | null; current_season: number | null }>(db, 'pro_leagues', 'id,country,current_season', (q) => q.eq('enabled', true).eq('scope', 'club').not('current_season', 'is', null)))
      .filter((l) => (ctx.params.league ? l.id === Number(ctx.params.league) : isUsScene(l.id, l.country)));
    const teamIds = new Set<number>();
    for (const l of leagues) {
      const rows = await selectAll<{ team_id: number }>(db, 'pro_standings', 'team_id', (q) => q.eq('league_id', l.id).eq('season', l.current_season!));
      for (const r of rows) teamIds.add(r.team_id);
    }
    const squads = teamIds.size ? await selectIn<{ player_id: number }>(db, 'pro_squads', 'player_id', 'team_id', [...teamIds]) : [];
    ids = [...new Set(squads.map((s) => s.player_id))];
  }
  ctx.inc('candidates', ids.length);
  if (!ids.length) return;
  const players = (await selectIn<PlayerRow>(db, 'pro_players', 'id,display_name,photo,photo_provider,photo_source,photo_px,photo_checked_at,photo_blocked,wikidata_qid,birth_date', 'id', ids))
    .filter((p) => !p.photo_blocked)
    .filter((p) => ctx.params.force || !p.photo_checked_at || Date.now() - Date.parse(p.photo_checked_at) > recheckMs)
    // Never checked first, then the oldest check; a player with no photo at all before one with the provider's.
    .sort((a, b) => (a.photo_checked_at ?? '').localeCompare(b.photo_checked_at ?? '') || Number(!!a.photo) - Number(!!b.photo))
    .slice(0, limit);
  ctx.inc('due', players.length);

  const minors = players.filter((p) => isMinor(p.birth_date));
  for (const p of minors) { await db.from('pro_players').update({ photo_checked_at: now }).eq('id', p.id); ctx.inc('minors_skipped'); }
  const todo = players.filter((p) => !isMinor(p.birth_date));
  const portraits = await portraitFiles(f, [...new Set(todo.map((p) => p.wikidata_qid).filter((q): q is string => !!q))]);
  ctx.inc('wikidata_portraits', portraits.size);

  for (const p of todo) {
    if (await ctx.cancelled()) return;
    const patch: Record<string, unknown> = { photo_checked_at: now };
    let settled = false;
    // 1. Wikidata's portrait, stored in our bucket at 512 px (and 1024 px) when it is a good headshot.
    const file = p.wikidata_qid ? portraits.get(p.wikidata_qid) : undefined;
    if (file) {
      try {
        const r = await f.getBytes(commonsUrl(file), { documentedApi: true, maxBytes: 12_000_000 });
        const j = await judge(r.bytes, { allowLow: false });
        if (j.ok) {
          const stored = await storeHeadshot(db, 'pro', p.id, r.bytes);
          Object.assign(patch, { photo: stored.url, photo_source: 'commons', photo_px: stored.px });
          settled = true; ctx.inc('commons_stored');
        } else ctx.inc(`commons_${j.reason}`);
      } catch (err) { ctx.inc(err instanceof HttpError && err.status === 404 ? 'commons_missing' : 'commons_error'); }
    }
    // 2. The provider's photo: kept when it is a face, cleared when it is the silhouette.
    if (!settled) {
      const provider = p.photo_provider ?? (p.photo_source == null || p.photo_source === 'provider' ? p.photo : null);
      if (provider && /^https?:\/\//.test(provider)) {
        try {
          const r = await f.getBytes(provider, { documentedApi: true, maxBytes: 2_000_000 });
          const j = await judge(r.bytes);
          if (j.ok) {
            // A better photo we stored earlier stays; the provider's only fills an empty or provider-sourced slot.
            if (!p.photo_source || p.photo_source === 'provider') Object.assign(patch, { photo: provider, photo_source: 'provider', photo_px: Math.min(j.width, j.height) });
            ctx.inc('provider_kept');
          } else if (j.reason === 'silhouette') {
            if (!p.photo_source || p.photo_source === 'provider') Object.assign(patch, { photo: null, photo_source: null, photo_px: null });
            ctx.inc('silhouettes_cleared');
          } else ctx.inc(`provider_${j.reason}`);
          patch.photo_provider = provider;
        } catch { ctx.inc('provider_error'); }
      } else ctx.inc('no_source');
    }
    const { error } = await db.from('pro_players').update(patch).eq('id', p.id);
    if (error) ctx.inc('update_errors');
  }
}

registerJob('pro-photos', proPhotos);
