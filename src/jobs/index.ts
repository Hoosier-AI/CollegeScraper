// Importing each job module registers it with the runner.
import './discoverTeams.js';
import './detectSites.js';
import './sweepScoreboard.js';
import './ncaaBracket.js';
import './fetchGamesNcaa.js';
import './finalDetail.js';
import './mergeTwins.js';
import './syncSite.js';
import './classifyPostseason.js';
import './reconcileGames.js';
import './staleGames.js';
import './computeAggregates.js';
import './refreshRankings.js';
import './verifyMembership.js';
import './computeStandings.js';
import './resolveOrphans.js';
import './liveScoreboard.js';
import './schedules.js';
import './quality.js';
import './weather.js';
// Plaibook Live Pro (API-Football).
import './pro/catalog.js';
import './pro/scoreboard.js';
import './pro/detail.js';
import './pro/standings.js';
import './pro/backfill.js';
import './pro/collegeLink.js';
import './pro/plan.js';
import './pro/predictions.js';
import './pro/photos.js';
// Other sources (American Soccer Analysis), mapped onto API-Football and checked against it.
import './sources/asaSync.js';
import './sources/asaSalaries.js';
import './sources/sourceMap.js';
import './sources/history.js';
import './sources/wikipedia.js';
import './sources/asaFill.js';
import './sources/footballData.js';
import './sources/wikidata.js';
// International (national teams).
import './sources/intl.js';
import './elo.js';
import './rpi.js';
import './statAudit.js';
import './news.js';
import './referees.js';
import './collegeRatings.js';
import './collegeSims.js';
import './proPlayoffSims.js';
// App alerts (push-send).
import '../push/send.js';

export function registerAllJobs(): void { /* side-effect imports above */ }
