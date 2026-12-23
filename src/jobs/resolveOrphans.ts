// Re-run opponent resolution over games that still have a null side (created from a school schedule before
// the alias rules could match the opponent). Resolved orphans are merged into the canonical fixture when one
// exists (their site box-score rows move over), otherwise the missing side is filled in. Scheduled placeholder
// rows ("TBD", "Semifinals") are deleted.  params: { season? }
import { registerJob, type JobContext } from './runner.js';
import { listPrograms, listSchools, listProgramSeasons, listGames, updateGame, upsertSchools, upsertProgram, upsertProgramSeasons, refreshAggregates, relinkUnlinkedLines, type GameRow } from '../db/repos.js';
import { setMembership, setKnownConferences, buildAliasIndex, resolveName, isPlaceholderOpponent, isExhibitionName, isCleanOpponentName, opponentSeo, cleanOpponentName, resolveNameExact, realProgramFor } from '../normalize/aliasIndex.js';
import { listConferences } from '../db/standingsRepo.js';
import { findGame } from '../identity/gameMatch.js';
import { teamKey as teamKeyOf } from '../normalize/teamIdentity.js';
import { selectAll } from '../db/client.js';
import { currentSeason } from './seasons.js';
import { log } from '../log.js';

export async function resolveOrphans(ctx: JobContext): Promise<void> {
  const db = ctx.db;
  const season = Number(ctx.params.season ?? currentSeason());
  const programs = await listPrograms(db);
  const schools = new Map((await listSchools(db)).map((s) => [s.seo, s]));
  const seasons = await listProgramSeasons(db, season);
  const divisionOf = new Map(seasons.map((s) => [s.program_id, s.division as string]));
  const conferenceOf = new Map(seasons.map((s) => [s.program_id, (s.conference_id as string | null) ?? null]));
  setKnownConferences((await listConferences(db)).map((c) => c.name));
  setMembership(new Map(seasons.map((x) => [x.program_id, (x as { ncaa_member?: boolean }).ncaa_member !== false])));
  const index = buildAliasIndex(programs, schools);
  const games = await listGames(db, season);
  const orphans = games.filter((g) => !g.home_program_id || !g.away_program_id);
  ctx.inc('orphans', orphans.length);
  const left: string[] = [];
  const merged = new Set<string>();
  const twoDaysAgo = new Date(Date.now() - 2 * 86400_000).toISOString().slice(0, 10);

  for (const g of orphans) {
    if (merged.has(g.id)) continue;
    if (await ctx.cancelled()) return;
    const ownId = g.home_program_id ?? g.away_program_id;
    const name = g.home_program_id ? g.away_name : g.home_name;
    // A schedule line that never became a game: still "scheduled" two days after its date with a side missing and no
    // NCAA.com contest (bracket lines such as "seed Indiana" or "B1G Championship Game" for a team knocked out), or one
    // standing beside the program's real game that day. NCAA.com's own empty bracket slots carry a contest id and stay.
    const stale = g.status === 'scheduled' && !g.ncaa_contest_id && g.game_date < twoDaysAgo;
    const shadowed = g.status !== 'final' && !g.ncaa_contest_id && !!ownId
      && games.some((x) => x.id !== g.id && x.game_date === g.game_date && !!x.home_program_id && !!x.away_program_id && (x.home_program_id === ownId || x.away_program_id === ownId));
    if (stale || shadowed) { await db.from('college_games').delete().eq('id', g.id); ctx.inc(stale ? 'stale_orphans_deleted' : 'shadowed_orphans_deleted'); continue; }
    if (!ownId && !name) { ctx.inc('orphans_left'); continue; }
    if (!name || isPlaceholderOpponent(name)) {
      // Scheduled placeholders and exhibitions (even played ones) are not counted games.
      if (g.status !== 'final' || isExhibitionName(name ?? '')) { await db.from('college_games').delete().eq('id', g.id); ctx.inc(g.status === 'final' ? 'exhibitions_deleted' : 'orphans_deleted'); }
      else { ctx.inc('orphans_left_placeholder'); left.push(`${g.game_date} ${name ?? '?'} (final)`); }
      continue;
    }
    let oppId = ownId ? resolveName(index, { gender: g.gender, ownDivision: divisionOf.get(ownId) ?? null, ownConference: conferenceOf.get(ownId) ?? null, divisionOf, conferenceOf }, name) : null;
    // Never a synthetic twin of a real school: an exact name of exactly one real program is that program.
    if (!oppId && ownId) oppId = realProgramFor(programs, schools, g.gender, name, { division: divisionOf.get(ownId) ?? null, divisionOf });
    // A played game against a team NCAA.com does not index (NAIA, junior college, new members) still counts in the
    // official record: give the opponent a non-member program so both sides exist.
    if (!oppId && ownId && g.status === 'final' && g.home_score != null && isCleanOpponentName(name)) {
      const other = g.gender === 'm' ? 'w' : 'm';
      const otherHit = resolveNameExact(index, { gender: other, ownDivision: null, ownConference: null, divisionOf, conferenceOf }, name);
      if (!otherHit) {
        const seo = opponentSeo(name);
        const display = cleanOpponentName(name);
        await upsertSchools(db, [{ seo, name: display }]);
        const prog = await upsertProgram(db, { school_seo: seo, gender: g.gender, name: display, short_name: display });
        await upsertProgramSeasons(db, [{ program_id: prog.id, season, division: (divisionOf.get(ownId) ?? 'd3') as 'd1' | 'd2' | 'd3', conference_id: null, ncaa_member: false, member_source: 'opponent' } as any]);
        divisionOf.set(prog.id, divisionOf.get(ownId) ?? 'd3');
        const m = index.get(g.gender) ?? new Map<string, string[]>();
        for (const k of [teamKeyOf(display)]) m.set(k, [prog.id]);
        index.set(g.gender, m);
        oppId = prog.id;
        ctx.inc('opponents_created');
      }
    }
    if (!oppId || !ownId) { ctx.inc('orphans_left'); left.push(`${g.game_date} ${name}`); continue; }
    const homeId = g.home_program_id ?? oppId, awayId = g.away_program_id ?? oppId;
    const canonical = games.find((x) => x.id !== g.id && x.home_program_id && x.away_program_id && findGame([x], g.game_date, homeId, awayId) === x) ?? null;
    if (!canonical) {
      await updateGame(db, g.id, g.home_program_id ? { away_program_id: oppId } : { home_program_id: oppId });
      if (g.home_program_id) g.away_program_id = oppId; else g.home_program_id = oppId;
      ctx.inc('orphans_resolved');
      continue;
    }
    // Merge into the canonical fixture: move site rows when the canonical has none, then delete the orphan.
    // The canonical row may have home/away the other way round (created from the opponent's schedule or NCAA.com).
    const flipped = canonical.home_program_id !== homeId;
    if (!canonical.site_fetched_at && g.site_fetched_at) {
      if (flipped) {
        const ts = await selectAll<{ program_id: string; is_home: boolean }>(db, 'college_game_team_stats', 'program_id,is_home', (q) => q.eq('game_id', g.id).eq('source', 'site'));
        for (const r of ts) await db.from('college_game_team_stats').update({ is_home: !r.is_home }).eq('game_id', g.id).eq('source', 'site').eq('program_id', r.program_id);
        const ev = await selectAll<{ id: number; home_score: number | null; away_score: number | null }>(db, 'college_game_events', 'id,home_score,away_score', (q) => q.eq('game_id', g.id).eq('source', 'site'));
        for (const e of ev) await db.from('college_game_events').update({ home_score: e.away_score, away_score: e.home_score }).eq('id', e.id);
        ctx.inc('orphans_merged_flipped');
      }
      for (const t of ['college_game_team_stats', 'college_game_player_stats', 'college_game_events', 'college_game_raw']) {
        await db.from(t).delete().eq('game_id', canonical.id).eq('source', 'site');
        const { error } = await db.from(t).update({ game_id: canonical.id }).eq('game_id', g.id).eq('source', 'site');
        if (error) log.warn({ t, err: error.message }, 'orphan merge repoint failed');
      }
    }
    const patch: Record<string, unknown> = { site_game_refs: { ...(canonical.site_game_refs ?? {}), ...(g.site_game_refs ?? {}) } };
    if (!canonical.site_fetched_at && g.site_fetched_at) { patch.site_fetched_at = g.site_fetched_at; patch.source_of_truth = null; }
    if (canonical.home_score == null && g.home_score != null) { patch.home_score = flipped ? g.away_score : g.home_score; patch.away_score = flipped ? g.home_score : g.away_score; }
    await updateGame(db, canonical.id, patch);
    await db.from('college_games').delete().eq('id', g.id);
    merged.add(g.id);
    ctx.inc('orphans_merged');
  }
  if (left.length) ctx.note('orphans_left_sample', left.slice(0, 40));

  // Same program, same date, two final rows, exactly one linked to an NCAA contest: the other is a duplicate made from
  // a schedule line whose opponent resolved wrongly or not at all. Merged when the result agrees (or is missing).
  const fresh = await listGames(db, season);
  const byProgDate = new Map<string, GameRow[]>();
  for (const x of fresh) if (x.status === 'final') for (const pid of [x.home_program_id, x.away_program_id]) if (pid) { const k = `${pid}|${x.game_date}`; byProgDate.set(k, [...(byProgDate.get(k) ?? []), x]); }
  const removed = new Set<string>();
  for (const [k, list] of byProgDate) {
    const live = list.filter((x) => !removed.has(x.id));
    const linked = live.filter((x) => x.ncaa_contest_id);
    if (live.length < 2 || linked.length !== 1) continue;
    const canon = linked[0]!; const pid = k.slice(0, k.indexOf('|'));
    const ours = (x: GameRow) => (x.home_program_id === pid ? [x.home_score, x.away_score] : [x.away_score, x.home_score]);
    const [cf, ca] = ours(canon);
    for (const dup of live.filter((x) => x !== canon && !x.ncaa_contest_id)) {
      const [df, da] = ours(dup);
      // Programs do not play twice in a day: an unlinked final next to an NCAA-listed one is a duplicate or a line
      // whose opponent resolved to the wrong school ("Loyola" → Loyola Chicago for Lehigh's opponent). When the result
      // agrees (or is the same pair reversed) the canonical keeps its site refs for a fresh box-score fetch.
      const sameResult = df == null || cf == null || (df === cf && da === ca) || (df === ca && da === cf);
      if (sameResult) {
        const patch: Record<string, unknown> = { site_game_refs: { ...(canon.site_game_refs ?? {}), ...(dup.site_game_refs ?? {}) } };
        if (!canon.site_fetched_at) patch.site_fetched_at = null;
        await updateGame(db, canon.id, patch);
      }
      await db.from('college_games').delete().eq('id', dup.id);
      removed.add(dup.id);
      ctx.inc('same_day_duplicates_merged');
    }
  }

  // Box-score-only identities that no longer have any game line (their lines were re-attributed after an
  // orientation fix or a merge) are removed, with their player row when no other season references it.
  const bo = await selectAll<{ id: string; player_id: string }>(db, 'college_player_seasons', 'id,player_id', (q) => q.eq('season', season).eq('source', 'boxscore_only'));
  const withLines = new Set<string>();
  for (let i = 0; i < bo.length; i += 100) {
    const ids = bo.slice(i, i + 100).map((r) => r.id);
    for (const r of await selectAll<{ player_season_id: string }>(db, 'college_game_player_stats', 'player_season_id', (q) => q.in('player_season_id', ids))) withLines.add(r.player_season_id);
  }
  const dead = bo.filter((r) => !withLines.has(r.id));
  for (let i = 0; i < dead.length; i += 100) {
    const chunk = dead.slice(i, i + 100);
    const { error } = await db.from('college_player_seasons').delete().in('id', chunk.map((r) => r.id));
    if (error) { log.warn({ err: error.message }, 'dead identity cleanup failed'); break; }
    const players = [...new Set(chunk.map((r) => r.player_id))];
    const still = new Set((await selectAll<{ player_id: string }>(db, 'college_player_seasons', 'player_id', (q) => q.in('player_id', players))).map((r) => r.player_id));
    const gone = players.filter((x) => !still.has(x));
    if (gone.length) await db.from('college_players').delete().in('id', gone);
  }
  ctx.inc('boxscore_only_removed', dead.length);

  // The same player twice on one team (two roster syncs at once, or a box score read before the roster) splits his
  // games between two identities: NCAA.com says 13 goals, we showed 0 and 13. Folded together every night
  // (migration 209); two people who really share a name (the school gives them different ids) are left alone.
  const dups = await db.rpc('college_duplicate_player_seasons', { p_season: season });
  if (dups.error) log.warn({ err: dups.error.message }, 'duplicate players: list failed');
  else {
    const touched = new Set<string>();
    for (const d of (dups.data ?? []) as DuplicatePlayer[]) {
      if (d.verdict !== 'merge') { ctx.inc(`duplicate_players_${d.verdict}`); continue; }
      const { error } = await db.rpc('college_merge_player_season', { p_from: d.drop_id, p_to: d.keep_id });
      if (error) { ctx.inc('duplicate_players_failed'); log.warn({ err: error.message, name: d.name_key }, 'duplicate player merge failed'); continue; }
      ctx.inc('duplicate_players_merged'); touched.add(d.program_id);
    }
    // Their season totals now, not at the next full refresh (a handful of teams on a normal night).
    if (touched.size <= 25) for (const pid of touched) await refreshAggregates(db, season, pid).catch((err) => log.warn({ err: String(err) }, 'aggregates after merge failed'));
  }
  // After the merges, so a line finds the identity that was kept. Season totals follow in the nightly's compute-aggregates.
  const re = await relinkUnlinkedLines(db, season);
  ctx.inc('unlinked_lines', re.lines); ctx.inc('unlinked_lines_relinked', re.relinked); ctx.inc('unlinked_lines_no_match', re.noMatch); ctx.inc('unlinked_lines_clash', re.clash);
  const blank = await db.rpc('college_remove_blank_players', { p_season: season });
  if (blank.error) log.warn({ err: blank.error.message }, 'nameless roster rows: removal failed');
  else ctx.inc('nameless_players_removed', Number(blank.data ?? 0));
}

export interface DuplicatePlayer { program_id: string; name_key: string; keep_id: string; drop_id: string; shared_games: number; verdict: 'merge' | 'distinct' | 'unsure' }

registerJob('resolve-orphans', resolveOrphans);
