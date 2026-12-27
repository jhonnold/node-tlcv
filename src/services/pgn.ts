import { ChessGame } from '../chess-game.js';
import { siteSlug } from '../util/index.js';
import { PGN_EXTENSION, writeArchiveFile } from './pgn-storage.js';

/** `file` is the name it is saved under, without extension (`newGameFile`). */
export async function savePgn(game: ChessGame, port: number, file: string): Promise<void> {
  await writeArchiveFile(siteSlug(game.site), `${file}${PGN_EXTENSION}`, game.instance.pgn({ maxWidth: 80 }), port);
}
