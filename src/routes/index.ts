import { Router, Request, Response, NextFunction } from 'express';
import broadcasts, { Broadcast } from '../broadcast.js';
import type BoardService from '../board-service.js';
import { siteSlug } from '../util/index.js';
import { boardSummary } from '../board-summary.js';
import { readGameMeta } from '../services/game-meta.js';
import { META_EXTENSION, PGN_EXTENSION, getFiles, pgnUrl, resultsLocation } from '../services/pgn-storage.js';
import { listArchivedTournaments, loadOrReconstructArchive } from '../services/tournament-results.js';
import type {
  ArchiveInfo,
  BroadcastSummary,
  GameRecord,
  LobbyBroadcast,
  ParsedResults,
  StoredTournamentResults,
} from '../../shared/types.js';
import { sendApp } from './spa.js';

interface RequestWithBroadcast extends Request {
  broadcast: Broadcast;
}

interface RequestWithBoard extends RequestWithBroadcast {
  board: BoardService;
}

interface RequestWithArchive extends Request {
  archive: StoredTournamentResults;
  archiveSlug: string;
  /** The folder with its games; not the slug for an earlier event of a reused name. */
  archiveFolder: string;
}

const router = Router();

// Slugs are produced by `siteSlug` (slugify with `_`), so a safe slug is lowercase
// alphanumerics + underscores. Reject anything else to keep the value out of the
// `pgns/{slug}/...` path (defense against traversal).
const SAFE_SLUG = /^[a-z0-9_]+$/i;

// Enriches stored game records with on-disk PGN/meta URLs. Shared by the live
// (`/broadcasts/:port/games`) and archive (`/archives/:slug/games`) routes. Only a row's own link
// counts: the server renumbers games, so a saved game with the row's number can be another one.
async function enrichGames(folder: string, parsedGames: GameRecord[]): Promise<GameRecord[]> {
  const files = await getFiles(folder);
  const urlOf = (filename: string) => (files.has(filename) ? pgnUrl(folder, filename) : undefined);

  // `file` stays here: the URLs already say it.
  return parsedGames.map(({ file, ...g }) =>
    file ? { ...g, pgnUrl: urlOf(`${file}${PGN_EXTENSION}`), metaUrl: urlOf(`${file}${META_EXTENSION}`) } : g,
  );
}

// The live and archive routes serve the same two payloads off different sources.
async function sendGameMeta(folder: string, games: GameRecord[], number: string, res: Response): Promise<void> {
  const file = games.find((g) => g.gameNumber === parseInt(number, 10))?.file;
  const meta = file ? await readGameMeta(folder, file) : null;

  if (!meta) {
    res.status(404).json({ error: 'No metadata available for this game' });
    return;
  }

  res.status(200).json(meta);
}

function sendParsedResults(parsedResults: ParsedResults | null, res: Response): void {
  if (!parsedResults) {
    res.status(404).json({ error: 'No results available' });
    return;
  }

  res.status(200).json(parsedResults);
}

type OnMissing = (res: Response) => void;
const redirectHome: OnMissing = (res) => res.redirect('/');
const notFound =
  (what: string): OnMissing =>
  (res) => {
    res.status(404).json({ error: `${what} not found` });
  };

// Page routes redirect home on a miss (unchanged behaviour); API routes answer 404 JSON.
function withBroadcast(onMissing: OnMissing) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const broadcast = broadcasts.get(parseInt(req.params.port, 10));
    if (!broadcast) {
      onMissing(res);
      return;
    }
    (req as RequestWithBroadcast).broadcast = broadcast;
    next();
  };
}

// A TLCS-MG board of the request's broadcast; routes without `:board` mean board 1 (the pre-multigame URLs).
// Mounted per route, after withBroadcast, so a miss is still labelled with its route in the HTTP metrics.
function withBoard(onMissing: OnMissing) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const board = (req as RequestWithBroadcast).broadcast.boards.get(parseInt(req.params.board ?? '1', 10));
    if (!board) {
      onMissing(res);
      return;
    }
    (req as RequestWithBoard).board = board;
    next();
  };
}

function withArchive(onMissing: OnMissing) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const { slug } = req.params;
    const archive = SAFE_SLUG.test(slug) ? await loadOrReconstructArchive(slug) : null;
    if (!archive) {
      onMissing(res);
      return;
    }
    (req as RequestWithArchive).archive = archive;
    (req as RequestWithArchive).archiveSlug = slug;
    (req as RequestWithArchive).archiveFolder = resultsLocation(slug).folder;
    next();
  };
}

function sendPgn(req: Request, res: Response): void {
  const { board } = req as RequestWithBoard;
  res
    .status(200)
    .contentType('text/plain')
    .send(board.game.instance.pgn({ maxWidth: 80 }));
}

function lobbyBroadcasts(): LobbyBroadcast[] {
  return Array.from(broadcasts.values())
    .map((b): LobbyBroadcast => {
      // The card shows the most-watched board, ties to the lowest id (boardIds is ascending).
      const board = b.boardIds
        .map((id) => b.boards.get(id)!)
        .reduce((best, next) => (next.browserCount > best.browserCount ? next : best));
      // Only the score is shown here; getLiveData() would replay the whole PV per card.
      // The kibitzer follows board 1 only.
      const kibitzerScore = board.id === 1 ? (b.kibitzerManager?.getScore(b.port) ?? null) : null;
      return {
        ...boardSummary(board, kibitzerScore),
        port: b.port,
        boardCount: b.boards.size,
        site: b.site,
        viewerCount: b.browserCount,
      };
    })
    .sort((a, b) => b.viewerCount - a.viewerCount);
}

router.get('/', sendApp);

router.get('/privacy', sendApp);

router.get('/broadcasts', (_: Request, res: Response): void => {
  res.json(lobbyBroadcasts());
});

router.use('/broadcasts/:port([0-9]+)', withBroadcast(notFound('Broadcast')));

router.get('/broadcasts/:port([0-9]+)', (req: Request, res: Response): void => {
  const { port, site, game, boardIds } = (req as RequestWithBroadcast).broadcast;
  res.json({ port, site, white: game.white.name, black: game.black.name, boards: boardIds } satisfies BroadcastSummary);
});

router.get('/broadcasts/:port([0-9]+)/results', (req: Request, res: Response): void => {
  const { broadcast } = req as RequestWithBroadcast;
  sendParsedResults(broadcast.parsedResults, res);
});

router.get('/broadcasts/:port([0-9]+)/games', async (req: Request, res: Response): Promise<void> => {
  const { broadcast } = req as RequestWithBroadcast;

  if (!broadcast.parsedGames) {
    res.status(404).json({ error: 'No games available' });
    return;
  }

  const slug = siteSlug(broadcast.site);
  const games = await enrichGames(slug, broadcast.parsedGames);

  res.status(200).json(games);
});

router.get(
  '/broadcasts/:port([0-9]+)/games/:gameNumber([0-9]+)',
  async (req: Request, res: Response): Promise<void> => {
    const { broadcast } = req as RequestWithBroadcast;
    await sendGameMeta(siteSlug(broadcast.site), broadcast.parsedGames ?? [], req.params.gameNumber, res);
  },
);

router.get('/broadcasts/:port([0-9]+)/pgn', withBoard(notFound('Board')), sendPgn);

router.get('/broadcasts/:port([0-9]+)/boards/:board([0-9]+)/pgn', withBoard(notFound('Board')), sendPgn);

router.get('/archives', async (_: Request, res: Response): Promise<void> => {
  // "Previous Broadcasts": archived tournaments excluding currently-live ones (those
  // already appear in the lobby). listArchivedTournaments() is cached — the disk scan only
  // re-runs on a live->archived transition (see tournament-results.ts), so this route
  // does no per-request disk I/O when warm. The liveSlugs filter stays per-request
  // because the live set changes independently of the cached scan; it's a cheap
  // in-memory Set lookup over the broadcasts map.
  const liveSlugs = new Set(Array.from(broadcasts.values()).map((b) => siteSlug(b.site)));
  const archived = (await listArchivedTournaments()).filter((t) => !liveSlugs.has(t.slug));

  res.json(archived);
});

router.use('/archives/:slug', withArchive(notFound('Archive')));

router.get('/archives/:slug', (req: Request, res: Response): void => {
  const { archive, archiveSlug } = req as RequestWithArchive;
  res.json({ site: archive.site, slug: archiveSlug } satisfies ArchiveInfo);
});

router.get('/archives/:slug/results', (req: Request, res: Response): void => {
  sendParsedResults((req as RequestWithArchive).archive.parsedResults, res);
});

router.get('/archives/:slug/games', async (req: Request, res: Response): Promise<void> => {
  const { archive, archiveFolder } = req as RequestWithArchive;
  const games = await enrichGames(archiveFolder, archive.parsedGames);
  res.status(200).json(games);
});

router.get('/archives/:slug/games/:gameNumber([0-9]+)', async (req: Request, res: Response): Promise<void> => {
  const { archive, archiveFolder } = req as RequestWithArchive;
  await sendGameMeta(archiveFolder, archive.parsedGames, req.params.gameNumber, res);
});

router.use('/:port([0-9]+)', withBroadcast(redirectHome));

router.get('/:port([0-9]+)', sendApp);

router.get('/:port([0-9]+)/pgn', withBoard(redirectHome), sendPgn);

router.get('/:port([0-9]+)/result-table', (req: Request, res: Response): void => {
  const { broadcast } = req as RequestWithBroadcast;

  res.status(200).contentType('text/plain').send(broadcast.results);
});

// The board is no longer in the page URL (the viewer remembers the selected board per port),
// so old `/:port/:board` links redirect to `/:port`.
router.get('/:port([0-9]+)/:board([0-9]+)', (req, res) => res.redirect(301, `/${req.params.port}`));

router.get('/:port([0-9]+)/:board([0-9]+)/pgn', withBoard(redirectHome), sendPgn);

router.use('/archive/:slug', withArchive(redirectHome));

router.get('/archive/:slug', sendApp);

export default router;
