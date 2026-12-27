import type { GameRecord, StandingsRow, StoredTournamentResults } from '../../shared/types.js';
import { alike, findEvent, linkGames } from './game-links.js';
import type { SavedGame } from './game-links.js';

// The tournament's games list across crosstable dumps. A dump holds only the last ~300 games, and the
// server renumbers, renames and corrects games at any time (an engine replaced or updated during the
// event), so each dump is aligned with the list before it and every row keeps its `file`.

export type TableUpdate = {
  /** Newest first, like the dump. */
  games: GameRecord[];
  /** Rows the list before didn't have, or had as still being played. */
  added: GameRecord[];
  /** The dump is another event's under the same name: `games` is only the dump. */
  newEvent: boolean;
  /** Rows of the list before that the server no longer has. */
  removed: GameRecord[];
  /** Set when a removal before the dump's first game could not be placed; those rows may be numbered too high. */
  unplaced: number;
};

const MIN_COMPARABLE = 10;

const SAME_GAME = 4;

/** 0: not the same row. More: how sure, for the alignment to maximize. */
function similarity(before: GameRecord, after: GameRecord, renamed: (from: string, to: string) => boolean): number {
  const white = before.white === after.white;
  const black = before.black === after.black;
  if (white && black) return before.result === after.result ? SAME_GAME : 2;
  if (before.result !== after.result) return 0;
  if (white && renamed(before.black, after.black)) return 1;
  return black && renamed(before.white, after.white) ? 1 : 0;
}

/** Order-preserving best alignment: index in `before` for each row of `after`, or -1. */
function align(before: GameRecord[], after: GameRecord[]): number[] {
  const names = (rows: GameRecord[]) => new Set(rows.flatMap((r) => [r.white, r.black]));
  const [oldNames, newNames] = [names(before), names(after)];
  const renamed = (from: string, to: string) => !newNames.has(from) && !oldNames.has(to);

  const width = after.length + 1;
  const best = new Uint32Array((before.length + 1) * width);
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      const score = similarity(before[i], after[j], renamed);
      const skip = Math.max(best[(i + 1) * width + j], best[i * width + j + 1]);
      best[i * width + j] = score ? Math.max(skip, score + best[(i + 1) * width + j + 1]) : skip;
    }
  }

  const matches = after.map(() => -1);
  for (let i = 0, j = 0; i < before.length && j < after.length;) {
    const score = similarity(before[i], after[j], renamed);
    if (score && best[i * width + j] === score + best[(i + 1) * width + j + 1]) matches[j++] = i++;
    else if (best[(i + 1) * width + j] >= best[i * width + j + 1]) i++;
    else j++;
  }

  // An engine renamed is renamed in all its games. A few that fit are another engine's that took its place.
  const count = (rows: GameRecord[], name: string) => rows.filter((r) => r.white === name || r.black === name).length;
  const renames = new Map<string, number>();
  const renamesOf = (j: number): string[] => {
    const [a, b] = [before[matches[j]], after[j]];
    return [...(a.white === b.white ? [] : [a.white]), ...(a.black === b.black ? [] : [a.black])];
  };
  matches.forEach((i, j) => i >= 0 && renamesOf(j).forEach((n) => renames.set(n, (renames.get(n) ?? 0) + 1)));
  matches.forEach((i, j) => {
    if (i >= 0 && renamesOf(j).some((name) => renames.get(name)! < count(before, name) / 2)) matches[j] = -1;
  });

  // The server can also list the games in another order: what is left pairs up when it is exactly the same game.
  const free = new Set(before.keys());
  matches.forEach((i) => free.delete(i));
  matches.forEach((i, j) => {
    if (i >= 0) return;
    const same = [...free].find(
      (k) => before[k].result !== '*' && similarity(before[k], after[j], renamed) === SAME_GAME,
    );
    if (same === undefined) return;
    matches[j] = same;
    free.delete(same);
  });

  return matches;
}

/**
 * The games to drop so that `removed` fewer remain: those of engines no longer in the standings, else
 * those a pairing has more of than the crosstable shows. Null if that doesn't add up.
 */
function findRemoved(
  early: GameRecord[],
  later: GameRecord[],
  removed: number,
  standings: StandingsRow[],
): Set<GameRecord> | null {
  const engines = new Set(standings.map((row) => row.name));
  const gone = early.filter((g) => !engines.has(g.white) || !engines.has(g.black));
  if (gone.length === removed) return new Set(gone);

  const drop = new Set(gone);
  const left = early.filter((g) => !drop.has(g));
  const outcome = (g: GameRecord, engine: string) =>
    g.result === '1/2-1/2' ? 'draws' : (g.result === '1-0') === (g.white === engine) ? 'wins' : 'losses';

  standings.forEach((row, i) => {
    for (let j = i + 1; j < standings.length; j++) {
      const cell = row.h2h[j];
      if (!cell) continue;
      const pair = (g: GameRecord) =>
        (g.white === row.name && g.black === standings[j].name) ||
        (g.black === row.name && g.white === standings[j].name);
      const [ours, theirs] = [left.filter(pair), later.filter(pair)];
      for (const kind of ['wins', 'draws', 'losses'] as const) {
        const [mine, rest] = [ours, theirs].map((games) => games.filter((g) => outcome(g, row.name) === kind));
        const surplus = mine.length + rest.length - cell[kind];
        // A game played again is listed later, so the earlier one is the one removed.
        for (const g of surplus > 0 ? mine.slice(0, surplus) : []) drop.add(g);
      }
    }
  });

  return drop.size === removed ? drop : null;
}

/** The list after a dump of a crosstable with `totalGames` games. `standings` names must be spelled as in the games. */
export function updateGames(
  previous: GameRecord[],
  dump: GameRecord[],
  standings: StandingsRow[],
  totalGames: number,
): TableUpdate {
  // One row per number: without its CTRESET a dump follows the one before it.
  const after = [...new Map(dump.map((g) => [g.gameNumber, g])).values()].sort((a, b) => a.gameNumber - b.gameNumber);
  const before = [...previous].sort((a, b) => a.gameNumber - b.gameNumber);

  const newestFirst = (rows: GameRecord[]) => rows.sort((a, b) => b.gameNumber - a.gameNumber);
  const first = after[0].gameNumber;
  // Removals only ever move a game to a lower number, so nothing before the dump's first is in it.
  const early = before.filter((g) => g.gameNumber < first);
  const comparable = before.filter((g) => g.gameNumber >= first);

  const matches = align(comparable, after);
  const matched = matches.filter((i) => i >= 0);
  // A new event's first games can match a few of the list's, but the crosstable is then far too short for it.
  const mismatch = matched.length < Math.min(comparable.length, after.length) / 2;
  if (comparable.length >= MIN_COMPARABLE && (mismatch || totalGames < before.length / 2)) {
    return { games: newestFirst(after), added: after, newEvent: true, removed: [], unplaced: 0 };
  }

  const kept = new Set(matched);
  const rows = after.map((row, j) => {
    const file = matches[j] >= 0 ? comparable[matches[j]].file : undefined;
    return file ? { ...row, file } : row;
  });
  const added = rows.filter((_, j) => matches[j] < 0 || comparable[matches[j]].result === '*');

  // Crosstable lines can get lost on the way (they are never resent). A number missing from the dump is
  // still the game it was when the known games around it moved by the same number.
  const byNumber = new Map(comparable.map((g, i) => [g.gameNumber, i]));
  const shiftOf = (j: number): number | null =>
    matches[j] >= 0 ? comparable[matches[j]].gameNumber - after[j].gameNumber : null;
  after.forEach((row, j) => {
    const next = after[j + 1]?.gameNumber ?? totalGames + 1;
    const shift = shiftOf(j);
    if (next === row.gameNumber + 1 || shift === null) return;
    const following = matches.findIndex((i, k) => k > j && i >= 0);
    if (following >= 0 && shiftOf(following) !== shift) return;
    for (let number = row.gameNumber + 1; number < next; number++) {
      const lost = byNumber.get(number + shift);
      if (lost === undefined || kept.has(lost)) continue;
      kept.add(lost);
      rows.push({ ...comparable[lost], gameNumber: number });
    }
  });
  const removed = comparable.filter((_, i) => !kept.has(i));

  // How far the dump's first known game moved: as many games before it were removed.
  const firstMatch = matches.findIndex((i) => i >= 0);
  const shifted = firstMatch < 0 ? 0 : shiftOf(firstMatch)!;
  if (shifted > 0 && early.length) {
    // Everything before that game now has a number below the dump's first, less the removed ones.
    const candidates = [...early, ...comparable.slice(0, matches[firstMatch] - firstMatch)];
    const drop = findRemoved(candidates, rows, candidates.length - (first - 1), standings);
    if (drop) {
      const left = candidates.filter((g) => !drop.has(g)).map((g, i) => ({ ...g, gameNumber: i + 1 }));
      const later = removed.filter((g) => !candidates.includes(g));
      const games = newestFirst([...left, ...rows]);
      return { games, added, newEvent: false, removed: [...drop, ...later], unplaced: 0 };
    }
  }

  return {
    games: newestFirst([...early, ...rows]),
    added,
    newEvent: false,
    removed,
    unplaced: early.length ? Math.max(shifted, 0) : 0,
  };
}

/**
 * Links saved games to the rows a dump added for them, in place. Returns those whose row isn't there
 * yet. The broadcast spells engines its own way, so a single new game with that result is enough when
 * only one of the engines, or the number, matches.
 */
export function bindSaved(added: GameRecord[], pending: SavedGame[]): SavedGame[] {
  let open = added.filter((row) => row.result !== '*');
  let left = pending;
  const bind = (rows: GameRecord[], saved: SavedGame[]): void => {
    const { links } = linkGames(rows, saved);
    for (const row of rows) if (links.has(row.gameNumber)) row.file = links.get(row.gameNumber);
    const bound = new Set(links.values());
    open = open.filter((row) => !row.file);
    left = left.filter((game) => !bound.has(game.file));
  };

  // The game's number, unless the server renumbered it since.
  for (const row of open) {
    const numbered = left.filter((game) => game.number === row.gameNumber);
    if (numbered.length) bind([row], numbered);
  }
  bind(open, left);

  const [row, game] = [open[0], left[0]];
  if (left.length === 1 && open.length === 1 && game.result === row.result) {
    if (game.number === row.gameNumber || alike(row.white, game.white) || alike(row.black, game.black)) {
      row.file = game.file;
      return [];
    }
  }
  return left;
}

/**
 * A stored list brought up to date with the games saved in its folder: rows without a link get theirs,
 * and rows past the crosstable's end (an earlier event's, from before lists were kept apart) go.
 * `pending` are the games saved after the last one linked, which the list doesn't have yet.
 */
export function relinkStored(
  stored: StoredTournamentResults,
  saved: SavedGame[],
): { games: GameRecord[]; pending: SavedGame[] } {
  const totalGames = stored.parsedResults?.totalGames || Infinity;
  const rows = stored.parsedGames.filter((row) => row.gameNumber <= totalGames);
  const complete = rows.every((row) => row.file || row.result === '*');
  const { links } = complete
    ? { links: new Map<number, string>() }
    : linkGames(rows, findEvent(saved, rows.length, Date.parse(stored.updated)).current);

  // A link made while the event ran compared the crosstable with itself, so it is the better one.
  const used = new Set(rows.flatMap((row) => row.file ?? []));
  const games = rows.map((row) => {
    const file = links.get(row.gameNumber);
    if (row.file || !file || used.has(file)) return row;
    used.add(file);
    return { ...row, file };
  });

  const linkedAt = saved.filter((game) => used.has(game.file)).map((game) => game.savedAt);
  const last = linkedAt.reduce((a, b) => Math.max(a, b), 0);
  return { games, pending: saved.filter((game) => !used.has(game.file) && game.savedAt > last) };
}
