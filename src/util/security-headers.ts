import type { NextFunction, Request, Response } from 'express';

const PAGE_POLICY = [
  "default-src 'self'",
  // chessboardjs builds its squares and pieces from HTML with style attributes.
  "style-src-attr 'unsafe-inline'",
  // Vite puts small files into the bundle as data: URLs.
  "font-src 'self' data:",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const HEADERS = {
  'Content-Security-Policy': PAGE_POLICY,
  // For browsers that don't know frame-ancestors.
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  // Browsers ignore this one over http, so it changes nothing on localhost.
  'Strict-Transport-Security': 'max-age=31536000',
};

/** Tells browsers how to protect the site, on every response. The folder listings in app.ts have a policy of their own. */
export function securityHeaders(_: Request, res: Response, next: NextFunction): void {
  res.set(HEADERS);
  next();
}
