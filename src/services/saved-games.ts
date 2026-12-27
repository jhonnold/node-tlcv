import fs from 'fs/promises';
import { logger, parseGameFile } from '../util/index.js';
import type { SavedGame } from './game-links.js';
import { PGN_EXTENSION, pgnDir, pgnPath } from './pgn-storage.js';

/** A saved game with the players its PGN headers name, as broadcast (`white` and `black` are the filename's). */
export type ArchivedGame = SavedGame & { pgnWhite: string; pgnBlack: string };

const HEAD_BYTES = 1024;
const CONCURRENCY = 32;

const header = (pgn: string, tag: string): string => new RegExp(`^\\[${tag} "(.*)"\\]`, 'm').exec(pgn)?.[1] ?? '';

async function readGame(slug: string, name: string): Promise<ArchivedGame | null> {
  const file = name.slice(0, -PGN_EXTENSION.length);
  const parsed = parseGameFile(file);
  if (!parsed) return null;

  const handle = await fs.open(pgnPath(slug, name), 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
    const head = buffer.toString('utf-8', 0, bytesRead);
    return {
      ...parsed,
      file,
      result: header(head, 'Result'),
      savedAt: (await handle.stat()).mtimeMs,
      pgnWhite: header(head, 'White'),
      pgnBlack: header(head, 'Black'),
    };
  } finally {
    await handle.close();
  }
}

// One file that can't be read must not cost the tournament all the others.
const readOrSkip = (slug: string, name: string): Promise<ArchivedGame | null> =>
  readGame(slug, name).catch((error) => {
    logger.warn(`Unable to read ${pgnPath(slug, name)}, skipping it - ${error}`);
    return null;
  });

/** Every game saved in a tournament's folder, from the first bytes of each PGN. */
export async function readSavedGames(slug: string): Promise<ArchivedGame[]> {
  const names = (await fs.readdir(pgnDir(slug)).catch(() => [])).filter((name) =>
    name.toLowerCase().endsWith(PGN_EXTENSION),
  );
  const games: Array<ArchivedGame | null> = [];
  for (let i = 0; i < names.length; i += CONCURRENCY) {
    games.push(...(await Promise.all(names.slice(i, i + CONCURRENCY).map((name) => readOrSkip(slug, name)))));
  }
  return games.filter((game) => game !== null);
}
