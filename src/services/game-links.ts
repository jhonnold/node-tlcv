import type { GameRecord } from '../../shared/types.js';

// Which saved game each crosstable row is. The game number can't say: the server renumbers the
// crosstable whenever a game is removed, and an event name can be used again. So rows are matched on
// engines and result, then on order. Pure functions: the app and tools/relink.ts share them.

/** One saved game, as its filename and PGN tell it. `savedAt` is epoch milliseconds. */
export type SavedGame = {
  file: string;
  number: number;
  white: string;
  black: string;
  result: string;
  savedAt: number;
};

export type LinkResult = {
  /** gameNumber -> file. */
  links: Map<number, string>;
  /** Rows several saved games fit equally well. Left unlinked: no link beats a wrong one. */
  ties: number[];
  /** Rows no saved game fits. */
  missing: number[];
};

const DAY_MS = 24 * 60 * 60 * 1000;
const EVENT_GAP_MS = 5 * DAY_MS;
// Links further than this from where their neighbours put them are the pairing's other game, not this one.
const MAX_DISORDER = 20;
/** Fewer games than this under an old name are the next event's, sent before its SITE line. */
export const MIN_EVENT_GAMES = 10;

// Engines the crosstable and the game broadcast spell too differently to compare, by `family()`.
const ALIASES: Record<string, string[]> = {
  cstal: ['chesssystemtal'],
  cstalextreme: ['chesssystemtalextreme'],
  eggnogdev: ['eggnogchess'],
  fatfritzjuniorw510: ['fatfritzinlc0'],
  isa: ['isabbnn'],
  nemorino: ['600'],
  nikeeai: ['rusnikeeai'],
  onslaught: ['axiom'],
  shredder: ['deepshredder'],
  sssimpler: ['simpler'],
  stingsfblackhole: ['stingblackhole'],
  sugarnn: ['sugarnd'],
  sugarxpronn: ['sxpronn'],
  v16: ['v16v27superhumanpulsar'],
};

const BUILD_TAGS = /\b(?:(?:64|32)-?bit|\d+cpu|x64|bmi2|avx2|popcnt|pext|sse\d*(?:\.\d)?)\b/g;
const normalize = (name: string): string =>
  name
    .toLowerCase()
    .replace(/ð/g, 'd')
    .replace(/[_\s]+/g, ' ')
    .replace(BUILD_TAGS, ' ')
    .trim();

/** The engine's name without its version: `Berserk 14_JA` -> `berserk`. */
export function family(name: string): string {
  const head = normalize(name).split(/[\s-]+\(?v?-?\d/)[0];
  return head.replace(/[^a-z0-9]/g, '');
}

const sameFamily = (row: string, saved: string): boolean => row === saved || !!ALIASES[row]?.includes(saved);

const extendsFamily = (row: string, saved: string): boolean =>
  Math.min(row.length, saved.length) >= 4 && (row.startsWith(saved) || saved.startsWith(row));

/** Whether a crosstable name and a saved one can be the same engine, whatever the version. */
export function alike(row: string, saved: string): boolean {
  const [a, b] = [family(row), family(saved)];
  return sameFamily(a, b) || extendsFamily(a, b);
}

// Numbers standing on their own: digits inside a build hash (`fbdf053`) are not a version.
const versions = (name: string): string[][] =>
  [...normalize(name).matchAll(/(?<![a-z0-9.])v?(\d+(?:\.\d+)*)/g)].map((m) =>
    m[1].replace(/(?:\.0+)+$/, '').split('.'),
  );

function sameVersion(row: string, saved: string): boolean {
  const [a, b] = [versions(row), versions(saved)];
  if (!a.length || !b.length) return !a.length && !b.length;
  return a.some((v) => b.some((w) => v.slice(0, w.length).join('.') === w.slice(0, v.length).join('.')));
}

/**
 * Row name -> the saved names that are the same engine. The version only decides between rows of one
 * family: on its own it proves nothing, as the crosstable and the broadcast often disagree on it, and
 * an engine updated during an event is one name in the crosstable and several in the saved games.
 */
function matchNames(rowNames: Set<string>, savedNames: Set<string>): Map<string, Set<string>> {
  const result = new Map([...rowNames].map((name) => [name, new Set<string>()]));

  for (const saved of savedNames) {
    const savedFamily = family(saved);
    let rows = [...rowNames].filter((row) => sameFamily(family(row), savedFamily));
    if (!rows.length) rows = [...rowNames].filter((row) => extendsFamily(family(row), savedFamily));

    const exact = rows.filter((row) => sameVersion(row, saved));
    for (const row of exact.length ? exact : rows) result.get(row)!.add(saved);
  }

  // Two versions in the crosstable that the broadcast gives one name: both rows get it, and the order decides.
  for (const [row, saved] of result) {
    if (saved.size) continue;
    for (const name of savedNames) if (sameFamily(family(row), family(name))) saved.add(name);
  }

  return result;
}

const chronological = <T extends SavedGame>(saved: T[]): T[] =>
  [...saved].sort((a, b) => a.savedAt - b.savedAt || a.number - b.number);

/** Indexes (into `values`) of one longest increasing run through `values`. */
function longestIncreasing(values: number[]): Set<number> {
  const tails: number[] = [];
  const previous: number[] = [];
  values.forEach((value, i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (values[tails[mid]] < value) lo = mid + 1;
      else hi = mid;
    }
    previous[i] = lo > 0 ? tails[lo - 1] : -1;
    tails[lo] = i;
  });

  const kept = new Set<number>();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = previous[i]) kept.add(i);
  return kept;
}

/**
 * Links every row to its saved game. A pairing whose saved games are as many as its rows is certain
 * and links in order. Where there are more (one was removed upstream) or fewer (one was never
 * saved), the certain games around a row bound where its own can be.
 */
export function linkGames(rows: GameRecord[], saved: SavedGame[]): LinkResult {
  const played = rows.filter((r) => r.result !== '*').sort((a, b) => a.gameNumber - b.gameNumber);
  const files = chronological(saved);
  const names = matchNames(
    new Set(played.flatMap((r) => [r.white, r.black])),
    new Set(files.flatMap((f) => [f.white, f.black])),
  );

  const keyOf = (g: { white: string; black: string; result: string }) => JSON.stringify([g.white, g.black, g.result]);
  const filesByKey = new Map<string, number[]>();
  files.forEach((f, j) => {
    const key = keyOf(f);
    const same = filesByKey.get(key);
    if (same) same.push(j);
    else filesByKey.set(key, [j]);
  });

  const groups = new Map<string, { rows: number[]; files: number[] }>();
  played.forEach((row, i) => {
    const key = keyOf(row);
    let group = groups.get(key);
    if (!group) {
      const fits = [...names.get(row.white)!].flatMap((white) =>
        [...names.get(row.black)!].flatMap(
          (black) => filesByKey.get(keyOf({ white, black, result: row.result })) ?? [],
        ),
      );
      group = { rows: [], files: fits.sort((a, b) => a - b) };
      groups.set(key, group);
    }
    group.rows.push(i);
  });

  const link: Array<number | null> = played.map(() => null);
  const used = new Set<number>();
  const assign = (row: number, file: number): void => {
    link[row] = file;
    used.add(file);
  };

  for (const group of groups.values()) {
    if (group.files.length === group.rows.length && !group.files.some((f) => used.has(f))) {
      group.rows.forEach((row, i) => assign(row, group.files[i]));
    }
  }

  const linkedRows = (): number[] => link.flatMap((f, row) => (f === null ? [] : [row]));
  // The nearest of the rows `at` on each side.
  const neighbours = (row: number, at: number[]) => [at.findLast((a) => a < row), at.find((a) => a > row)];

  // The certain links that agree on the order. An event the server listed in another order than it was
  // played has too few of them to say anything about the rows between.
  const anchors = (): { rows: number[]; ordered: boolean } => {
    const linked = linkedRows();
    const kept = longestIncreasing(linked.map((row) => link[row]!));
    return { rows: linked.filter((_, i) => kept.has(i)), ordered: kept.size >= linked.length * 0.9 };
  };

  // [first, last] file index a row can have: strictly between its neighbours; `tight` also leaves room for the rows between.
  const range = (row: number, at: number[], tight: boolean): [number, number] => {
    const [before, after] = neighbours(row, at);
    const lo = before === undefined ? 0 : link[before]! + (tight ? row - before : 1);
    const hi = after === undefined ? files.length - 1 : link[after]! - (tight ? after - row : 1);
    return [lo, hi];
  };

  const first = anchors();
  const { ordered } = first;
  let at = first.rows;
  if (ordered) {
    // A certain-looking link far from its neighbours is the pairing's other game: a removed one stands in for one never saved.
    const kept = new Set(at);
    link.forEach((file, row) => {
      if (file === null || kept.has(row)) return;
      const [lo, hi] = range(row, at, false);
      if (file < lo - MAX_DISORDER || file > hi + MAX_DISORDER) {
        link[row] = null;
        used.delete(file);
      }
    });

    for (let changed = true; changed;) {
      changed = false;
      for (const tight of [false, true]) {
        for (const group of groups.values()) {
          const open = group.rows.filter((row) => link[row] === null);
          if (!open.length) continue;

          const free = group.files.filter((f) => !used.has(f));
          const fits = open.map((row) => {
            const [lo, hi] = range(row, at, tight);
            return free.filter((f) => f >= lo && f <= hi);
          });
          const all = [...new Set(fits.flat())].sort((a, b) => a - b);

          if (all.length === open.length && open.every((_, i) => fits[i].includes(all[i]))) {
            open.forEach((row, i) => assign(row, all[i]));
            changed = true;
          } else {
            open.forEach((row, i) => {
              if (fits[i].length !== 1 || fits.some((other, j) => j !== i && other.includes(fits[i][0]))) return;
              assign(row, fits[i][0]);
              changed = true;
            });
          }
        }
        if (changed) break;
      }
      if (changed) at = anchors().rows;
    }
  }

  // Where the links on both sides of a row are shifted by the same number of games, so is the row. That
  // settles a pairing played several times and a result corrected after the game, and overrules a link
  // that jumps over its neighbours while the game in its place fits too.
  const settled = [...link];
  const settledRows = ordered ? at : linkedRows();
  const shift = (row: number): number => files[settled[row]!].number - played[row].gameNumber;
  played.forEach((row, i) => {
    const shifts = new Set(neighbours(i, settledRows).flatMap((r) => (r === undefined ? [] : [shift(r)])));
    if (shifts.size !== 1) return;

    const number = row.gameNumber + [...shifts][0];
    if (link[i] !== null && files[link[i]!].number === number) return;

    const [white, black] = [names.get(row.white)!, names.get(row.black)!];
    const fits = files.flatMap((f, j) =>
      f.number === number && !used.has(j) && white.has(f.white) && black.has(f.black) ? [j] : [],
    );
    if (fits.length !== 1 || (link[i] !== null && files[fits[0]].result !== row.result)) return;
    if (link[i] !== null) used.delete(link[i]!);
    assign(i, fits[0]);
  });

  const result: LinkResult = { links: new Map(), ties: [], missing: [] };
  for (const group of groups.values()) {
    for (const row of group.rows) {
      const { gameNumber } = played[row];
      if (link[row] !== null) result.links.set(gameNumber, files[link[row]].file);
      else if (group.files.some((f) => !used.has(f))) result.ties.push(gameNumber);
      else result.missing.push(gameNumber);
    }
  }
  return result;
}

/**
 * Splits a folder's games into the events that shared its name, oldest first. A new event starts
 * after days of silence, or where the numbering starts over and stays low.
 */
function splitEvents<T extends SavedGame>(saved: T[]): T[][] {
  const files = chronological(saved);
  const events: T[][] = [];

  files.forEach((file, i) => {
    const previous = files[i - 1];
    const startsOver =
      previous &&
      file.number <= 10 &&
      file.number < previous.number - 20 &&
      files.slice(i, i + 4).every((f) => f.number <= file.number + 30 && f.number < previous.number - 10);
    if (!previous || startsOver || file.savedAt - previous.savedAt > EVENT_GAP_MS) events.push([]);
    events[events.length - 1].push(file);
  });

  return events;
}

/**
 * The split of `saved` around the event a crosstable of `totalGames` games, last updated at `updated`, is for.
 * A numbering restart inside that event (ours, after a lost crosstable) is joined back up.
 */
export function findEvent<T extends SavedGame>(
  saved: T[],
  totalGames: number,
  updated: number,
): { current: T[]; others: T[][] } {
  const events = splitEvents(saved);
  let at = events.length - 1;
  while (at > 0 && events[at][0].savedAt > updated + EVENT_GAP_MS / 5) at--;
  if (at < 0) return { current: [], others: [] };

  let first = at;
  let current = events[at];
  while (first > 0 && current.length < totalGames * 0.9) {
    const before = events[first - 1];
    if (current[0].savedAt - before[before.length - 1].savedAt > EVENT_GAP_MS) break;
    if (current.length + before.length > totalGames * 1.2) break;
    current = [...before, ...current];
    first--;
  }

  return { current, others: [...events.slice(0, first), ...events.slice(at + 1)] };
}
