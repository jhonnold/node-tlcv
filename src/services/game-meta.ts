import fs from 'fs/promises';
import type { ChessGame } from '../chess-game.js';
import type { StoredGameMeta } from '../../shared/types.js';
import { siteSlug as toSiteSlug } from '../util/index.js';
import { META_EXTENSION, pgnPath, writeArchiveFile } from './pgn-storage.js';
import { FileCache } from './file-cache.js';

const metaCache = new FileCache(/^(\d+)_.+\.meta\.json$/i);

export const loadAll = metaCache.loadAll.bind(metaCache);
export const invalidate = metaCache.invalidate.bind(metaCache);
export const getMetaFiles = metaCache.getFiles.bind(metaCache);

export async function getMetaFile(siteSlug: string, gameNumber: number): Promise<StoredGameMeta | null> {
  const files = await metaCache.getFiles(siteSlug);
  const filename = files.get(gameNumber);
  if (!filename) return null;

  try {
    const data = await fs.readFile(pgnPath(siteSlug, filename), 'utf-8');
    return JSON.parse(data) as StoredGameMeta;
  } catch {
    return null;
  }
}

export async function saveGameMeta(
  game: ChessGame,
  port: number,
  gameNumber: number,
  file: string,
  result: string,
): Promise<void> {
  const meta: StoredGameMeta = { ...game.toJSON(), result };

  const slug = toSiteSlug(game.site);
  const filename = `${file}${META_EXTENSION}`;

  if (await writeArchiveFile(slug, filename, JSON.stringify(meta), port)) {
    metaCache.addFile(slug, gameNumber, filename);
  }
}
