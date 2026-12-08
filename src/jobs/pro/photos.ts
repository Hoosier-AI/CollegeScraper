// pro-photos (2026-12): a real headshot for every pro player we show, in the order Evan set: the club's own roster
// photo first (club sites: MLS and their Next Pro and NWSL sections in src/sources/clubs/mls.ts, NWSL in nwsl.ts,
// USL Championship, League One and Super League in usl.ts (Forward Madison through its site's roster records), Denver
// Summit's schema.org cards in schemaPeople.ts, Liga MX Femenil clubs in ligamxf.ts; Evan allowed reading club pages on 2026-11-30; the league
// sites themselves stay off limits), then Wikidata's portrait (P18, a Wikimedia Commons file; no credit line by policy, 2026-11-16),
// then the provider's 150 px photo when it is a real face. The provider's grey silhouette (one file for every player
// without a photo) is cleared, so the site and Plaibook draw initials instead of a grey ghost.
//
// Who: the players in the current squads of the US scene's leagues (MLS, NWSL, USL, MLS Next Pro, Super League), the
// least recently checked first, `limit` a run (nightly; 1,200 takes about four hours at a request a second per host,
// so the US scene's 6,200 players are covered in a week and re-checked monthly). Minors (under 18 by the provider's birth date) are never
// looked up: they keep what the provider gives and the site's own minor rule. `photo_blocked` rows are left alone.
// params: { limit?: number (1200), league?: number, player?: number, force?: boolean, recheck_days?: number (30),
//   club_pages?: boolean (also every player without a club photo on a club whose roster page we read, however recently
//   checked: the one-off run after a club page is added) }
import { registerJob, type JobContext } from '../runner.js';
import { makeFetcher } from '../fetcher.js';
import { selectAll, selectIn } from '../../db/client.js';
import { isUsScene } from '../../sources/apiFootball/leagues.js';
import { isMinor } from '../../pro/minor.js';
import { judge } from '../../photos/quality.js';
import { storeHeadshot } from '../../photos/store.js';
import { HttpError } from '../../http/client.js';
import { MLS_SITES, matchCard, parseMlsRoster, rosterUrl, squareUrl, trimCardFrame, type RosterCard } from '../../sources/clubs/mls.js';
import { NWSL_SITES, parseNamedImages } from '../../sources/clubs/nwsl.js';
import { NAMED_SITES, SE_API_SITES, USL_SITES, parseSecRosterJson, parseSportsEngineRoster, secRosterApiUrl } from '../../sources/clubs/usl.js';
import { PERSON_SITES, parsePersonCards } from '../../sources/clubs/schemaPeople.js';
import { LIGAMXF_SITES } from '../../sources/clubs/ligamxf.js';

interface PlayerRow { id: number; display_name: string; first_name: string | null; last_name: string | null; number: number | null; photo: string | null; photo_provider: string | null; photo_source: string | null; photo_px: number | null; photo_checked_at: string | null; photo_blocked: boolean; wikidata_qid: string | null; birth_date: string | null }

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

/** A club whose own roster page we read for photos. */
export const hasClubPage = (teamId: number): boolean => !!(MLS_SITES[teamId] || NWSL_SITES[teamId] || NAMED_SITES[teamId] || USL_SITES[teamId] || SE_API_SITES[teamId] || PERSON_SITES[teamId] || LIGAMXF_SITES[teamId]);

export async function proPhotos(ctx: JobContext): Promise<void> {
  const db = ctx.db;
  const f = makeFetcher(db);
  const limit = Math.max(1, Math.min(5000, Number(ctx.params.limit) || 1200));
  const recheckMs = (Number(ctx.params.recheck_days) || 30) * 86400_000;
  const now = new Date().toISOString();

  // The players: one (`player`), one league's squads (`league`), or every US-scene league's current squads.
  const teamsOf = new Map<number, number[]>(), numberOf = new Map<number, number>();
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
    const squads = teamIds.size ? await selectIn<{ player_id: number; team_id: number; number: number | null }>(db, 'pro_squads', 'player_id,team_id,number', 'team_id', [...teamIds]) : [];
    for (const s of squads) { teamsOf.set(s.player_id, [...(teamsOf.get(s.player_id) ?? []), s.team_id]); if (s.number != null) numberOf.set(s.player_id, s.number); }
    ids = [...new Set(squads.map((s) => s.player_id))];
  }
  ctx.inc('candidates', ids.length);
  if (!ids.length) return;
  const players = (await selectIn<PlayerRow>(db, 'pro_players', 'id,display_name,first_name,last_name,photo,photo_provider,photo_source,photo_px,photo_checked_at,photo_blocked,wikidata_qid,birth_date', 'id', ids))
    .filter((p) => !p.photo_blocked)
    .filter((p) => ctx.params.force || !p.photo_checked_at || Date.now() - Date.parse(p.photo_checked_at) > recheckMs
      || (!!ctx.params.club_pages && p.photo_source !== 'club' && (teamsOf.get(p.id) ?? []).some(hasClubPage)))
    // Never checked first, then the oldest check; a player with no photo at all before one with the provider's.
    .sort((a, b) => (a.photo_checked_at ?? '').localeCompare(b.photo_checked_at ?? '') || Number(!!a.photo) - Number(!!b.photo))
    .slice(0, limit);
  ctx.inc('due', players.length);

  const minors = players.filter((p) => isMinor(p.birth_date));
  for (const p of minors) { await db.from('pro_players').update({ photo_checked_at: now }).eq('id', p.id); ctx.inc('minors_skipped'); }
  const todo = players.filter((p) => !isMinor(p.birth_date));
  const portraits = await portraitFiles(f, [...new Set(todo.map((p) => p.wikidata_qid).filter((q): q is string => !!q))]);
  ctx.inc('wikidata_portraits', portraits.size);

  // The club roster pages, one read per club per run.
  const rosters = new Map<number, RosterCard[] | null>();
  const rosterFor = async (teamId: number): Promise<RosterCard[] | null> => {
    if (rosters.has(teamId)) return rosters.get(teamId)!;
    const host = MLS_SITES[teamId], page = NWSL_SITES[teamId] ?? NAMED_SITES[teamId], usl = USL_SITES[teamId];
    const api = SE_API_SITES[teamId], people = PERSON_SITES[teamId], mx = LIGAMXF_SITES[teamId];
    let cards: RosterCard[] | null = null;
    if (host || page || usl || api || people || mx) {
      try {
        // An MLS card's `asset` is the platform's image id; a named-image or USL one carries the file's address instead.
        const named = (imgs: { name: string; url: string }[]) => imgs.map((i) => ({ name: i.name, number: null, asset: i.url }));
        cards = host ? parseMlsRoster((await f.get(rosterUrl(host), { noStore: true })).text)
          : usl ? named(parseSportsEngineRoster((await f.get(usl, { noStore: true })).text, usl))
          : api ? named(parseSecRosterJson(JSON.parse((await f.get(secRosterApiUrl(api), { noStore: true })).text), api))
          : people ? named(parsePersonCards((await f.get(people, { noStore: true })).text, people))
          : mx ? named(mx.read((await f.get(mx.url, { noStore: true })).text, mx.url))
          : named(parseNamedImages((await f.get(page!, { noStore: true })).text, page!));
        ctx.inc('club_rosters'); ctx.inc('club_cards', cards.length);
      } catch { ctx.inc('club_roster_errors'); }
    }
    rosters.set(teamId, cards);
    return cards;
  };
  // A player's teams when the run is one player: the squads that list them.
  if (ctx.params.player) for (const s of await selectAll<{ player_id: number; team_id: number; number: number | null }>(db, 'pro_squads', 'player_id,team_id,number', (q) => q.eq('player_id', Number(ctx.params.player)))) { teamsOf.set(s.player_id, [s.team_id]); if (s.number != null) numberOf.set(s.player_id, s.number); }

  for (const p of todo) {
    if (await ctx.cancelled()) return;
    const patch: Record<string, unknown> = { photo_checked_at: now };
    let settled = false;
    // A club photo under 400 px is held, not stored: it is used only if the player ends the run with no photo at all
    // (Evan, 2026-12-08; Monterrey's 230 px cards are still sharper than the provider's 150 px).
    let heldClub: Buffer | null = null;
    // 0. The club's own roster photo, cropped around the face and stored like a Commons one.
    for (const teamId of teamsOf.get(p.id) ?? []) {
      if (settled) break;
      const cards = await rosterFor(teamId);
      if (!cards) continue;
      const card = matchCard(cards, { display_name: p.display_name, first_name: p.first_name, last_name: p.last_name, number: numberOf.get(p.id) ?? null });
      if (!card) { ctx.inc('club_no_card'); continue; }
      try {
        const url = /^https?:\/\//.test(card.asset) ? card.asset : squareUrl(card.asset);
        const bytes = await trimCardFrame(url, (await f.getBytes(url, { maxBytes: 12_000_000 })).bytes);
        const j = await judge(bytes);
        if (j.ok && j.grade === 'good') {
          const stored = await storeHeadshot(db, 'pro', p.id, bytes);
          Object.assign(patch, { photo: stored.url, photo_source: 'club', photo_px: stored.px });
          settled = true; ctx.inc('club_stored');
        } else if (j.ok) { heldClub ??= bytes; ctx.inc('club_low_held'); } else ctx.inc(`club_${j.reason}`);
      } catch (err) { ctx.inc(err instanceof HttpError && err.status === 404 ? 'club_missing' : 'club_error'); }
    }
    // 1. Wikidata's portrait, stored in our bucket at 512 px (and 1024 px) when it is a good headshot.
    const file = p.wikidata_qid ? portraits.get(p.wikidata_qid) : undefined;
    // A small club photo (under 400 px) gives way to a good portrait.
    if (file && !settled && (p.photo_source !== 'club' || (p.photo_px ?? 0) < 400)) {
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
    // 3. The held small club photo, only when nothing above left the player a photo.
    if (heldClub && !settled && !('photo' in patch ? patch.photo : p.photo)) {
      try {
        const stored = await storeHeadshot(db, 'pro', p.id, heldClub);
        Object.assign(patch, { photo: stored.url, photo_source: 'club', photo_px: stored.px });
        ctx.inc('club_low_stored');
      } catch { ctx.inc('club_error'); }
    }
    const { error } = await db.from('pro_players').update(patch).eq('id', p.id);
    if (error) ctx.inc('update_errors');
  }
}

registerJob('pro-photos', proPhotos);
