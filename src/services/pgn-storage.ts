import { existsSync } from 'fs';
import fs from 'fs/promises';
import dayjs from 'dayjs';
import { mkdirp } from 'mkdirp';
import { env } from '../config/env.js';
import { gameFilenameSlug, logger } from '../util/index.js';

// Sole owner of the archive layout: every game's PGN and meta sidecar, plus the
// tournament roll-up, live in `<root>/<slug>/`. Readers, writers and the static
// mount in app.ts all go through here so the root stays configurable in one place.
export const PGNS_ROOT = env.pgnsDir;

export function pgnDir(slug: string): string {
  return `${PGNS_ROOT}/${slug}`;
}

export function pgnPath(slug: string, filename: string): string {
  return `${pgnDir(slug)}/${filename}`;
}

export const PGN_EXTENSION = '.pgn';
export const META_EXTENSION = '.meta.json';
export const RESULTS_FILENAME = 'tournament-results.json';

const earlierFilename = (day: string): string => `tournament-results.${day}.json`;
const EARLIER_FILENAME = /^tournament-results\.(\d{8})\.json$/;
const EARLIER_SLUG = /^(.+)__(\d{8})$/;

/**
 * An event whose name was used again: its results go next to the current event's, under the day it ended.
 * `withDay` tells two that ended in one month apart.
 */
export function earlierEvent(
  site: string,
  ended: string | number,
  withDay = false,
): { site: string; filename: string } {
  const day = dayjs(ended);
  return {
    site: `${site} (${day.format(withDay ? 'D MMM YYYY' : 'MMM YYYY')})`,
    filename: earlierFilename(day.format('YYYYMMDD')),
  };
}

/** The archive slug of an earlier event's results file, or null for any other file. */
export function earlierSlug(folder: string, filename: string): string | null {
  const match = EARLIER_FILENAME.exec(filename);
  return match && `${folder}__${match[1]}`;
}

/** Where an archive slug's results are: `Coda_Gauntlet__20260814` is an earlier event in `Coda_Gauntlet`. */
export function resultsLocation(slug: string): { folder: string; filename: string } {
  const match = EARLIER_SLUG.exec(slug);
  return match
    ? { folder: match[1], filename: earlierFilename(match[2]) }
    : { folder: slug, filename: RESULTS_FILENAME };
}

/**
 * The name, without extension, to save a game under. A number and pairing can come back in one folder (the
 * server renumbers, event names are reused), and the game that has the name keeps it.
 */
export function newGameFile(slug: string, gameNumber: number, white: string, black: string): string {
  const base = gameFilenameSlug(gameNumber, white, black);
  const taken = (file: string) =>
    [PGN_EXTENSION, META_EXTENSION].some((ext) => existsSync(pgnPath(slug, `${file}${ext}`)));

  let file = base;
  // Two underscores: slugify never leaves two, so it can't be part of the name.
  for (let i = 2; taken(file); i++) file = `${base}__${i}`;
  return file;
}

/** Public URL for an archived file — always `/pgns/...`, independent of the on-disk root. */
export function pgnUrl(slug: string, filename: string): string {
  return `/pgns/${slug}/${filename}`;
}

// The filenames in each tournament's archive folder, read once: a games list is checked against
// hundreds of them per request.
const filesCache = new Map<string, Promise<Set<string>>>();

async function readNames(slug: string): Promise<Set<string>> {
  try {
    return new Set(await fs.readdir(pgnDir(slug)));
  } catch {
    logger.info(`No PGN directory found for ${slug}`);
    return new Set();
  }
}

export function getFiles(slug: string): Promise<Set<string>> {
  let files = filesCache.get(slug);
  if (!files) {
    files = readNames(slug);
    filesCache.set(slug, files);
  }
  return files;
}

export function invalidateFiles(slug: string): void {
  filesCache.delete(slug);
}

/**
 * Writes one file into a tournament's archive folder, creating the folder if
 * needed. Callers are fire-and-forget from the message loop, so failures are
 * logged and reported as `false` rather than thrown. `wx` never replaces a file.
 */
export async function writeArchiveFile(
  slug: string,
  filename: string,
  contents: string,
  port: number | string,
  flag: 'w' | 'wx' = 'w',
): Promise<boolean> {
  const filepath = pgnPath(slug, filename);

  try {
    await mkdirp(pgnDir(slug));
    await fs.writeFile(filepath, contents, { flag });
    // A folder not read yet needs nothing: reading it will find the file.
    (await filesCache.get(slug))?.add(filename);
    return true;
  } catch (error) {
    logger.error(`Unable to write to ${filepath}! - ${error}`, { port });
    return false;
  }
}
