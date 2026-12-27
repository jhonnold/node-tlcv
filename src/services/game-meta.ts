import fs from 'fs/promises';
import type { ChessGame } from '../chess-game.js';
import type { StoredGameMeta } from '../../shared/types.js';
import { siteSlug } from '../util/index.js';
import { META_EXTENSION, pgnPath, writeArchiveFile } from './pgn-storage.js';

/** `file` is a saved game's name without extension. */
export async function readGameMeta(slug: string, file: string): Promise<StoredGameMeta | null> {
  try {
    return JSON.parse(await fs.readFile(pgnPath(slug, `${file}${META_EXTENSION}`), 'utf-8')) as StoredGameMeta;
  } catch {
    return null;
  }
}

export async function saveGameMeta(game: ChessGame, port: number, file: string, result: string): Promise<void> {
  const meta: StoredGameMeta = { ...game.toJSON(), result };

  await writeArchiveFile(siteSlug(game.site), `${file}${META_EXTENSION}`, JSON.stringify(meta), port);
}
