import type { NextFunction, Request, Response } from 'express';
import { rateLimited } from '../metrics.js';
import { clientAddress } from './client-address.js';
import logger from './logger.js';

// A new address past this drops the oldest one, so a flood of addresses can't use up the memory.
const MAX_ADDRESSES = 100_000;

type Window = { end: number; count: number; logged: boolean };

/**
 * How often one address may do something per window of time. The counts are in memory and start again with the
 * process. `what` is the label of `ccrl_rate_limited_total`.
 */
export class AddressLimit {
  // In the order the windows end: they all have one length, and a new window goes to the back.
  private readonly windows = new Map<string, Window>();

  constructor(
    private readonly what: string,
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Counts one. Returns 0, or how many ms to wait if that is over the limit. */
  hit(address: string): number {
    const now = performance.now();
    this.dropEnded(now);

    let window = this.windows.get(address);
    if (!window) {
      if (this.windows.size >= MAX_ADDRESSES) this.windows.delete(this.windows.keys().next().value!);
      window = { end: now + this.windowMs, count: 0, logged: false };
      this.windows.set(address, window);
    }

    window.count++;
    return window.count > this.limit ? this.refuse(address, window, now) : 0;
  }

  /** How many ms to wait if the limit is used up, else 0. Counts nothing. */
  check(address: string): number {
    const now = performance.now();
    this.dropEnded(now);

    const window = this.windows.get(address);
    return window && window.count >= this.limit ? this.refuse(address, window, now) : 0;
  }

  private dropEnded(now: number): void {
    for (const [address, window] of this.windows) {
      if (window.end > now) return;
      this.windows.delete(address);
    }
  }

  private refuse(address: string, window: Window, now: number): number {
    rateLimited.inc({ what: this.what });
    if (!window.logged) logger.warn(`${address} is over the ${this.what} limit`);
    window.logged = true;
    return window.end - now;
  }
}

export function tooManyRequests(res: Response, waitMs: number): void {
  res.set('Retry-After', String(Math.ceil(waitMs / 1000))).sendStatus(429);
}

/** Middleware that counts every request against `limit`, and answers 429 past it. */
export function limitRequests(limit: AddressLimit) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const waitMs = limit.hit(clientAddress(req));
    if (waitMs) tooManyRequests(res, waitMs);
    else next();
  };
}
