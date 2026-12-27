/**
 * One-off repair of the archive: links every crosstable row to its saved game (services/game-links.ts),
 * gives earlier events that shared a name their own results file, and corrects PGN player headers.
 * Reads PGNS_DIR. Saved games are never renamed or removed.
 *
 *   relink.js --out <dir> [--only a,b] [--live a,b] [--pause ms]    dry run: writes <dir>/plan.json and report.md
 *   relink.js --apply <plan.json> --backup <dir> [--only a,b] [--approve a,b|all]
 *   relink.js --revert <backup dir> [--only a,b]
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { parseArgs } from 'util';
import { setTimeout as sleep } from 'timers/promises';
import dayjs from 'dayjs';
import type { GameRecord, StoredTournamentResults } from '../../shared/types.js';
import { gameFilenameSlug, parseGameFile } from '../util/index.js';
import { MIN_EVENT_GAMES, family, findEvent, linkGames } from '../services/game-links.js';
import { readSavedGames } from '../services/saved-games.js';
import type { ArchivedGame as Game } from '../services/saved-games.js';
import {
  META_EXTENSION,
  PGNS_ROOT,
  PGN_EXTENSION,
  RESULTS_FILENAME,
  earlierEvent,
  pgnPath,
} from '../services/pgn-storage.js';

type Change = { path: string; before: string | null; after: string; content: string };
type Tournament = { slug: string; summary: string; flags: string[]; changes: Change[] };
type Backup = { slug: string; path: string; before: string | null; after: string };

const LIVE_WITHIN_MS = 2 * 24 * 60 * 60 * 1000;

const sha = (content: string | Buffer): string => crypto.createHash('sha256').update(content).digest('hex');
const list = (value?: string): Set<string> => new Set(value?.split(',').filter(Boolean));

const named = (game: Game, white: string, black: string): boolean =>
  gameFilenameSlug(game.number, white, black) === `${game.number}_${game.white}_vs_${game.black}`.toLowerCase();

/** Players as broadcast. The filename was made from them; the PGN's headers can still be the game before's. */
function players(slug: string, game: Game): { white: string; black: string } | null {
  if (named(game, game.pgnWhite, game.pgnBlack)) return { white: game.pgnWhite, black: game.pgnBlack };
  try {
    const meta = JSON.parse(fs.readFileSync(pgnPath(slug, `${game.file}${META_EXTENSION}`), 'utf-8'));
    const [white, black] = [meta.white.name, meta.black.name];
    return named(game, white, black) ? { white, black } : null;
  } catch {
    return null;
  }
}

/** The same engine, maybe spelled another way: `OliThink 5.11.9` and `OliThink 5.11.9 64-bit`. */
function sameEngine(a: string, b: string): boolean {
  const [x, y] = [family(a), family(b)];
  return x.startsWith(y) || y.startsWith(x);
}

/** Only headers naming another engine than the one that played. */
function headerChanges(slug: string, games: Game[]): Change[] {
  return games.flatMap((game) => {
    if (named(game, game.pgnWhite, game.pgnBlack)) return [];
    const real = players(slug, game);
    if (!real || (sameEngine(real.white, game.pgnWhite) && sameEngine(real.black, game.pgnBlack))) return [];

    const relative = path.join(slug, `${game.file}${PGN_EXTENSION}`);
    const before = fs.readFileSync(path.join(PGNS_ROOT, relative), 'utf-8');
    const content = before
      .replace(/^\[White ".*"\]/m, () => `[White "${real.white}"]`)
      .replace(/^\[Black ".*"\]/m, () => `[Black "${real.black}"]`);
    return content === before ? [] : [{ path: relative, before: sha(before), after: sha(content), content }];
  });
}

/** The games list of an event (oldest first, as `findEvent` gives it) with no crosstable left. Its own numbers, unless it never got real ones. */
function rowsFromGames(slug: string, games: Game[]): GameRecord[] {
  const unique = new Set(games.map((g) => g.number)).size === games.length;
  return games
    .map((game, i) => {
      const { white, black } = players(slug, game) ?? game;
      return { gameNumber: unique ? game.number : i + 1, white, black, result: game.result, file: game.file };
    })
    .sort((a, b) => b.gameNumber - a.gameNumber);
}

async function planTournament(slug: string, live: Set<string>): Promise<Tournament> {
  const games = await readSavedGames(slug);
  const changes = headerChanges(slug, games);
  const flags: string[] = [];
  const notes: string[] = changes.length ? [`${changes.length} PGN headers`] : [];

  const resultsPath = path.join(slug, RESULTS_FILENAME);
  const absolute = path.join(PGNS_ROOT, resultsPath);
  const before = fs.existsSync(absolute) ? fs.readFileSync(absolute, 'utf-8') : null;
  const stored = before === null ? null : (JSON.parse(before) as StoredTournamentResults);
  // Without a results file the games list is built from the saved games, so it is right by construction.
  if (!before || !stored?.parsedGames.length) return { slug, summary: notes.join(', '), flags, changes };

  const updated = Date.parse(stored.updated);
  const isLive = live.has(slug) || Date.now() - Math.max(updated, ...games.map((g) => g.savedAt)) < LIVE_WITHIN_MS;
  const totalGames = stored.parsedResults?.totalGames || stored.parsedGames.length;
  let { current, others } = findEvent(games, totalGames, updated);
  let next: StoredTournamentResults = stored;
  let rows = stored.parsedGames.filter((row) => row.gameNumber <= totalGames);

  if (totalGames < MIN_EVENT_GAMES && stored.parsedGames.length > MIN_EVENT_GAMES * totalGames && others.length) {
    flags.push(`${totalGames} games of another event under this name: keeping the event before`);
    current = others[others.length - 1];
    others = others.slice(0, -1);
    const kept = stored.parsedGames.filter((row) => row.gameNumber > totalGames);
    const first = rowsFromGames(slug, current).filter((row) => row.gameNumber <= totalGames);
    rows = [...kept, ...first];
    next = { ...stored, results: '', parsedResults: null };
  }

  const { links, ties, missing } = linkGames(rows, current);
  // An undefined `file` is left out by JSON.stringify.
  const parsedGames = rows.map((row) => ({ ...row, file: links.get(row.gameNumber) }));
  const moved = [...links].filter(([number, file]) => parseGameFile(file)!.number !== number).length;
  const stale = stored.parsedGames.length - rows.length;
  notes.unshift(`${links.size}/${rows.length} rows linked, ${moved} to another number`);
  if (stale) flags.push(`${stale} rows of an earlier event dropped`);
  if (ties.length) flags.push(`${ties.length} rows fit several games: ${ties.join(' ')}`);
  if (missing.length) flags.push(`${missing.length} rows have no saved game: ${missing.join(' ')}`);

  if (isLive) {
    notes.unshift('LIVE, results left to the app');
  } else {
    const content = JSON.stringify({ ...next, parsedGames });
    if (content !== before) changes.push({ path: resultsPath, before: sha(before), after: sha(content), content });
  }

  const months = others.map((event) => dayjs(event[event.length - 1].savedAt).format('MMM YYYY'));
  others.forEach((event, i) => {
    const ended = event[event.length - 1].savedAt;
    if (event.length < MIN_EVENT_GAMES) {
      flags.push(`${event.length} stray games ending ${dayjs(ended).format('YYYY-MM-DD')} left out`);
      return;
    }
    const { site, filename } = earlierEvent(stored.site, ended, months.filter((m) => m === months[i]).length > 1);
    const results: StoredTournamentResults = {
      site,
      port: stored.port,
      updated: new Date(ended).toISOString(),
      results: '',
      parsedResults: null,
      parsedGames: rowsFromGames(slug, event),
    };
    const relative = path.join(slug, filename);
    const content = JSON.stringify(results);
    notes.push(`"${results.site}" ${event.length} games`);
    if (fs.existsSync(path.join(PGNS_ROOT, relative))) {
      if (fs.readFileSync(path.join(PGNS_ROOT, relative), 'utf-8') !== content) flags.push(`${relative} exists, left`);
    } else {
      changes.push({ path: relative, before: null, after: sha(content), content });
    }
  });

  return { slug, summary: notes.join(', '), flags, changes };
}

async function dryRun(out: string, only: Set<string>, live: Set<string>, pause: number): Promise<void> {
  if (!path.relative(PGNS_ROOT, out).startsWith('..')) throw new Error('--out must be outside the archive');
  fs.mkdirSync(out, { recursive: true });

  const plan: Tournament[] = [];
  const folders = fs.readdirSync(PGNS_ROOT, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  for (const { name } of folders.filter((f) => !only.size || only.has(f.name))) {
    plan.push(await planTournament(name, live));
    if (pause) await sleep(pause);
  }

  const line = (t: Tournament): string =>
    [`- **${t.slug}** (${t.changes.length} files): ${t.summary}`, ...t.flags.map((f) => `  - ${f}`)].join('\n');
  const changed = plan.filter((t) => t.changes.length);
  const flagged = changed.filter((t) => t.flags.length);
  const report = [
    `# Relink dry run, ${new Date().toISOString()}`,
    `${plan.length} folders, ${changed.length} to change, ${flagged.length} of them flagged (need --approve).`,
    `## Flagged\n${flagged.map(line).join('\n')}`,
    `## Clean\n${changed
      .filter((t) => !t.flags.length)
      .map(line)
      .join('\n')}`,
  ].join('\n\n');
  fs.writeFileSync(path.join(out, 'plan.json'), JSON.stringify(plan));
  fs.writeFileSync(path.join(out, 'report.md'), `${report}\n`);
  console.log(report.split('\n\n').slice(0, 2).join('\n'));
}

const currentSha = (file: string): string | null => (fs.existsSync(file) ? sha(fs.readFileSync(file)) : null);

/** Replaces a file in one step. Keeps its mtime: that is when the game was saved, which linking relies on. */
function replace(file: string, content: string | Buffer): void {
  const stat = fs.existsSync(file) ? fs.statSync(file) : null;
  const temporary = `${file}.relink-tmp`;
  fs.writeFileSync(temporary, content);
  if (stat) fs.utimesSync(temporary, stat.atime, stat.mtime);
  fs.renameSync(temporary, file);
}

function apply(planFile: string, backup: string, only: Set<string>, approve: Set<string>): void {
  if (fs.existsSync(backup)) throw new Error(`${backup} exists; a backup is never written over`);
  const plan = JSON.parse(fs.readFileSync(planFile, 'utf-8')) as Tournament[];
  const manifest: Backup[] = [];
  fs.mkdirSync(backup, { recursive: true });

  for (const { slug, flags, changes } of plan) {
    if (!changes.length || (only.size && !only.has(slug))) continue;
    if (flags.length && !approve.has('all') && !approve.has(slug)) {
      console.log(`SKIP ${slug}: flagged, not approved`);
      continue;
    }
    const stale = changes.find((c) => currentSha(path.join(PGNS_ROOT, c.path)) !== c.before);
    if (stale) {
      console.log(`SKIP ${slug}: ${stale.path} changed since the dry run`);
      continue;
    }

    for (const { path: relative, before } of changes) {
      if (before === null) continue;
      fs.mkdirSync(path.dirname(path.join(backup, relative)), { recursive: true });
      fs.copyFileSync(path.join(PGNS_ROOT, relative), path.join(backup, relative));
      if (currentSha(path.join(backup, relative)) !== before) throw new Error(`Bad backup of ${relative}`);
    }
    // On disk before the first write, so an interrupted run can be reverted too.
    manifest.push(...changes.map(({ path: p, before, after }) => ({ slug, path: p, before, after })));
    fs.writeFileSync(path.join(backup, 'manifest.json'), JSON.stringify(manifest, null, 1));

    for (const { path: relative, content } of changes) replace(path.join(PGNS_ROOT, relative), content);
    console.log(`OK ${slug}: ${changes.length} files`);
  }
}

function revert(backup: string, only: Set<string>): void {
  const manifest = JSON.parse(fs.readFileSync(path.join(backup, 'manifest.json'), 'utf-8')) as Backup[];
  for (const { slug, path: relative, before, after } of manifest) {
    if (only.size && !only.has(slug)) continue;
    const file = path.join(PGNS_ROOT, relative);
    const now = currentSha(file);
    if (now === before) continue;
    if (now !== after) {
      console.log(`SKIP ${relative}: changed since it was applied`);
      process.exitCode = 1;
      continue;
    }
    if (before === null) fs.unlinkSync(file);
    else replace(file, fs.readFileSync(path.join(backup, relative)));
    console.log(`REVERTED ${relative}`);
  }
}

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    apply: { type: 'string' },
    backup: { type: 'string' },
    revert: { type: 'string' },
    only: { type: 'string' },
    live: { type: 'string' },
    approve: { type: 'string' },
    pause: { type: 'string' },
  },
});

if (values.out) await dryRun(path.resolve(values.out), list(values.only), list(values.live), Number(values.pause ?? 0));
else if (values.apply && values.backup) apply(values.apply, values.backup, list(values.only), list(values.approve));
else if (values.revert) revert(values.revert, list(values.only));
else throw new Error('Give --out, --apply with --backup, or --revert');
