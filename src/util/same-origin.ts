import type { NextFunction, Request, Response } from 'express';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Whether one of our own pages sent the request, or no browser at all. Browsers send Sec-Fetch-Site with every
 * request, and older ones at least Origin with a cross-origin POST.
 */
function isSameOrigin(req: Request): boolean {
  const site = req.get('Sec-Fetch-Site');
  if (site) return site === 'same-origin' || site === 'none';

  const origin = req.get('Origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === req.get('Host');
  } catch {
    return false; // "null" and other opaque origins
  }
}

/** Refuses changes sent from another site's page: the browser would add the admin's saved password to them. */
export function sameOriginOnly(req: Request, res: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(req.method) || isSameOrigin(req)) next();
  else res.sendStatus(403);
}
