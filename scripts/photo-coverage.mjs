// Headshot coverage, read-only (2026-12): how many of the players we show have a real photo. Pro = the US scene's
// current squads (adults): no photo, the provider's photo, a Commons/club photo, checked by pro-photos yet, 400 px
// or more. College = this season's D1 roster lines with a headshot, and D1 programs with a roster read this season.
//   node scripts/photo-coverage.mjs            (DEMO_SUPABASE_URL / DEMO_SUPABASE_SERVICE_KEY from .env = production)
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';

for (const l of readFileSync('.env', 'utf8').split('\n')) { const i = l.indexOf('='); if (i > 0 && !l.startsWith('#') && !process.env[l.slice(0, i)]) process.env[l.slice(0, i).trim()] = l.slice(i + 1).trim(); }
const db = createClient(process.env.DEMO_SUPABASE_URL, process.env.DEMO_SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
const all = async (table, cols, apply) => { const out = []; for (let from = 0; ; from += 1000) { let q = db.from(table).select(cols).range(from, from + 999); if (apply) q = apply(q); const { data, error } = await q; if (error) throw new Error(`${table}: ${error.message}`); out.push(...data); if (data.length < 1000) break; } return out; };
const pct = (a, b) => (b ? `${Math.round((a / b) * 1000) / 10}%` : '-');
const US = new Set([253, 254, 255, 489, 909, 1130]);
// Left out of the audit's photo:pro targets: keep equal to PHOTO_TARGET_SKIP in src/jobs/statAudit.ts.
const SKIP = new Set([909, 256, 523, 1116, 1118, 15, 1186]);
const minor = (bd) => bd && new Date(bd) > new Date(Date.now() - 18 * 365.25 * 86400_000);

const leagues = (await all('pro_leagues', 'id,name,country,current_season', (q) => q.eq('enabled', true).eq('scope', 'club'))).filter((l) => l.country === 'USA' || US.has(l.id));
const season = new Date().getUTCMonth() + 1 >= 7 ? new Date().getUTCFullYear() : new Date().getUTCFullYear() - 1;
console.log('PRO (US scene, current squads, adults)');
let tot = { n: 0, none: 0, provider: 0, better: 0, checked: 0, good: 0 };
let inT = { n: 0, none: 0, provider: 0, better: 0, checked: 0, good: 0 };
for (const l of leagues) {
  const teams = (await all('pro_standings', 'team_id', (q) => q.eq('league_id', l.id).eq('season', l.current_season))).map((t) => t.team_id);
  if (!teams.length) continue;
  const squads = await all('pro_squads', 'player_id', (q) => q.in('team_id', teams));
  const ids = [...new Set(squads.map((s) => s.player_id))];
  const players = [];
  for (let i = 0; i < ids.length; i += 200) players.push(...await all('pro_players', 'id,photo,photo_source,photo_px,photo_checked_at,birth_date', (q) => q.in('id', ids.slice(i, i + 200))));
  const adults = players.filter((p) => !minor(p.birth_date));
  const c = { n: adults.length, none: adults.filter((p) => !p.photo).length, provider: adults.filter((p) => p.photo && (p.photo_source ?? 'provider') === 'provider').length, better: adults.filter((p) => p.photo && p.photo_source && p.photo_source !== 'provider').length, checked: adults.filter((p) => p.photo_checked_at).length, good: adults.filter((p) => p.photo && (p.photo_px ?? 0) >= 400).length };
  for (const k of Object.keys(tot)) { tot[k] += c[k]; if (!SKIP.has(l.id)) inT[k] += c[k]; }
  console.log(`  ${(SKIP.has(l.id) ? `${l.name} (not in target)` : l.name).padEnd(28)} ${String(c.n).padStart(5)} players  no photo ${pct(c.none, c.n).padStart(6)}  provider ${pct(c.provider, c.n).padStart(6)}  commons/club ${pct(c.better, c.n).padStart(6)}  >=400px ${pct(c.good, c.n).padStart(6)}  checked ${pct(c.checked, c.n)}`);
}
console.log(`  ${'ALL'.padEnd(28)} ${String(tot.n).padStart(5)} players  no photo ${pct(tot.none, tot.n).padStart(6)}  provider ${pct(tot.provider, tot.n).padStart(6)}  commons/club ${pct(tot.better, tot.n).padStart(6)}  >=400px ${pct(tot.good, tot.n).padStart(6)}  checked ${pct(tot.checked, tot.n)}`);
console.log(`  ${'IN TARGET'.padEnd(28)} ${String(inT.n).padStart(5)} players  no photo ${pct(inT.none, inT.n).padStart(6)}  provider ${pct(inT.provider, inT.n).padStart(6)}  commons/club ${pct(inT.better, inT.n).padStart(6)}  >=400px ${pct(inT.good, inT.n).padStart(6)}  checked ${pct(inT.checked, inT.n)}`);

console.log(`\nCOLLEGE ${season} (Division I)`);
const ps = await all('college_program_seasons', 'program_id,roster_synced_at', (q) => q.eq('season', season).eq('division', 'd1').eq('ncaa_member', true));
const progs = await all('college_programs', 'id,site_status,college_schools(site_platform)');
const crawlable = new Set(progs.filter((p) => p.site_status === 'ok' && ['sidearm', 'wmt'].includes(String(p.college_schools?.site_platform ?? '').toLowerCase())).map((p) => p.id));
const rosterable = ps.filter((r) => crawlable.has(r.program_id));
const synced = rosterable.filter((r) => r.roster_synced_at && r.roster_synced_at >= `${season}-07-01`);
console.log(`  programs on a crawlable site: ${rosterable.length} of ${ps.length}; roster read this season: ${synced.length} (${pct(synced.length, rosterable.length)})`);
const d1 = new Set(ps.map((r) => r.program_id));
const lines = (await all('college_player_seasons', 'program_id,headshot_url,college_players(photo_url)', (q) => q.eq('season', season))).filter((l) => d1.has(l.program_id));
const withPhoto = lines.filter((l) => l.headshot_url || l.college_players?.photo_url);
console.log(`  roster lines this season: ${lines.length}; with a headshot: ${withPhoto.length} (${pct(withPhoto.length, lines.length)})`);
