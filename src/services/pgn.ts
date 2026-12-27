import { ChessGame } from '../chess-game.js';
import { siteSlug } from '../util/index.js';
import { PGN_EXTENSION, writeArchiveFile } from './pgn-storage.js';
import { addFile } from './pgn-cache.js';

/** `file` is the name it is saved under, without extension (`newGameFile`). */
export async function savePgn(game: ChessGame, port: number, gameNumber: number, file: string): Promise<void> {
  const slug = siteSlug(game.site);
  const filename = `${file}${PGN_EXTENSION}`;

  if (await writeArchiveFile(slug, filename, game.instance.pgn({ maxWidth: 80 }), port)) {
    addFile(slug, gameNumber, filename);
  }
}
