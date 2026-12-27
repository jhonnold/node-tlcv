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
    filename: `tournament-results.${day.format('YYYYMMDD')}.json`,
  };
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
    return true;
  } catch (error) {
    logger.error(`Unable to write to ${filepath}! - ${error}`, { port });
    return false;
  }
}
