import { Request, Response, NextFunction } from 'express';
import onFinished from 'on-finished';
import logger from './logger.js';

export default (req: Request, res: Response, next: NextFunction): void => {
  const start = new Date().getTime();

  const print = (): void => {
    // A missing file is ordinary, and AddressLimit logs who is over a limit, once.
    const expected = res.statusCode < 400 || res.statusCode === 404 || res.statusCode === 429;
    logger.log({
      message: `${req.method} ${req.originalUrl || req.url} ${req.body?.method || '--'} ${res.statusCode} - ${
        new Date().getTime() - start
      }ms`,
      level: expected ? 'info' : 'error',
    });
  };

  onFinished(res, print);
  next();
};
