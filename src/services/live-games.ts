import type { Broadcast } from '../broadcast.js';
import type { GameRecord, StoredTournamentResults } from '../../shared/types.js';
import { logger, siteSlug } from '../util/index.js';
import { MIN_EVENT_GAMES } from './game-links.js';
import type { SavedGame } from './game-links.js';
import { bindSaved, relinkStored, updateGames } from './games-table.js';
import { stripEngineSuffix } from './result-parser.js';
import { readSavedGames } from './saved-games.js';
import { loadTournamentResults, saveEarlierResults, saveTournamentResults } from './tournament-results.js';

const MAX_PENDING = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Keeps `broadcast.parsedGames`: each crosstable dump lined up with the list before it, each saved game linked to its row. */
export class LiveGames {
  private broadcast: Broadcast;
  // The tournament whose list is loaded. Null, or another than the broadcast's, until its SITE line is handled.
  private loadedSlug: string | null = null;
  // Games saved whose crosstable row hasn't come yet.
  private pending: SavedGame[] = [];
  private stored: StoredTournamentResults | null = null;
  // The event before under the same name, not yet moved to its own file.
  private earlier: StoredTournamentResults | null = null;

  constructor(broadcast: Broadcast) {
    this.broadcast = broadcast;
  }

  /** Whether this tournament's list is the one kept. SITE is announced again with every game. */
  isLoaded(slug: string): boolean {
    return this.loadedSlug === slug;
  }

  /** Call before the game's crosstable row can arrive. */
  gameFinished(game: SavedGame): void {
    this.pending = [...this.pending, game].slice(-MAX_PENDING);
  }

  /** Loads what is stored of a tournament, so a restart keeps the games the dump no longer has. */
  async load(slug: string): Promise<void> {
    // Drops the previous tournament's list, but keeps a dump that came before the first SITE.
    if (this.loadedSlug !== null) this.broadcast.parsedGames = null;
    this.earlier = null;

    const stored = await loadTournamentResults(slug);
    const saved = await readSavedGames(slug);
    // Without a list, older games in the folder are another event's.
    const { games, pending } = stored
      ? relinkStored(stored, saved)
      : { games: [], pending: saved.filter((game) => Date.now() - game.savedAt < DAY_MS) };
    this.stored = stored && { ...stored, parsedGames: games };
    this.pending = pending;
    this.loadedSlug = slug;

    // A dump can land before SITE (reloadResults() fires at construction).
    const dump = this.broadcast.parsedGames;
    this.broadcast.parsedGames = games.length ? games : null;
    if (dump) this.update(dump);
  }

  /** Takes in a crosstable dump and stores the result. */
  update(dump: GameRecord[]): void {
    const { broadcast } = this;
    const { port } = broadcast;
    if (!this.isLoaded(siteSlug(broadcast.site))) {
      broadcast.parsedGames = dump;
      return;
    }

    const standings = (broadcast.parsedResults?.standings ?? []).map((row) => ({
      ...row,
      name: stripEngineSuffix(row.name),
    }));
    const totalGames = broadcast.parsedResults?.totalGames || dump[0].gameNumber;
    const { games, added, newEvent, removed, unplaced } = updateGames(
      broadcast.parsedGames ?? [],
      dump,
      standings,
      totalGames,
    );
    this.pending = bindSaved(added, this.pending);
    broadcast.parsedGames = games;

    if (removed.length) {
      const list = removed.map((g) => `${g.gameNumber} ${g.white} - ${g.black}`).join(', ');
      logger.info(`Crosstable lost ${removed.length} game(s): ${list}`, { port });
    }
    if (unplaced) {
      logger.warn(`${unplaced} game(s) removed before the crosstable's first; earlier numbers are off`, { port });
    }
    if (newEvent) {
      logger.info(`New event under the name ${broadcast.site}`, { port });
      this.earlier ??= this.stored;
    }

    // Maybe the server's next event, before its SITE line: the list on disk stays the old event's for now.
    if (this.earlier && totalGames < MIN_EVENT_GAMES) return;
    this.stored = broadcast.toStoredResults();
    // Fire-and-forget: the writers catch all errors internally.
    this.store(this.stored);
  }

  /** The event before is only on disk in the file this overwrites, so that one is moved first. */
  private async store(results: StoredTournamentResults): Promise<void> {
    const { earlier } = this;
    this.earlier = null;
    if (earlier && !(await saveEarlierResults(earlier))) {
      this.earlier = earlier; // the next dump tries again
      return;
    }
    await saveTournamentResults(results);
  }
}
