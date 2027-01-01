import express from 'express';
import cors from 'cors';
import compression from 'compression';
import serveIndex from 'serve-index';
import routes from './routes/index.js';
import adminRoutes from './routes/admin.js';
import { PGNS_ROOT } from './services/pgn-storage.js';
import { logging, httpMetrics } from './util/index.js';
import { securityHeaders } from './util/security-headers.js';
import { AddressLimit, limitRequests } from './util/address-limit.js';

const MINUTE = 60_000;

/** A name with an extension, or a dot file. No page of ours has one. */
const asksForFile = (pathname: string): boolean =>
  pathname.includes('/.') || pathname.includes('.', pathname.lastIndexOf('/'));

export const app = express();

app.disable('x-powered-by');
app.use(logging);
app.use(httpMetrics);
app.use(securityHeaders);
app.use(cors());
app.use(compression());

// TODO: Run static assets through a script for
// production readiness
// Directory requests don't fall back to index.html; page routes send the shell via
// sendApp (`/index.html` itself is still served directly).
// Vite puts a hash of the content into the names in assets/, so those files never change.
app.use('/assets', express.static('build/public/assets', { index: false, immutable: true, maxAge: '365d' }));
app.use(express.static('build/public', { index: false }));

// Serve a folder of PGNs. A listing reads the whole folder (the largest makes a 3 MB page), so it has its own limit.
// Its path always ends in a slash: express.static redirects a folder to that.
const limitListings = limitRequests(new AddressLimit('listing', 20, MINUTE));
app.use(
  '/pgns',
  express.static(PGNS_ROOT),
  (req, res, next) => (req.path.endsWith('/') ? limitListings(req, res, next) : next()),
  (_, res, next) => {
    // serve-index writes its script and styles into the page, which the policy of our own pages blocks.
    res.set('Content-Security-Policy', "frame-ancestors 'none'");
    next();
  },
  serveIndex(PGNS_ROOT, { icons: true }),
);

// Everything below is made for each request.
app.use(limitRequests(new AddressLimit('request', 600, MINUTE)));

// SPA shell: GET /, GET /privacy, GET /:port, GET /:port/:board, GET /archive/:slug
// JSON API: GET /broadcasts[/…], GET /archives[/…]
// Legacy text: GET /:port/pgn, GET /:port/:board/pgn, GET /:port/result-table
app.use(routes);

// SPA shell: GET /admin
// JSON API: GET|POST|DELETE /admin/broadcasts, /admin/kibitzers, /admin/webhooks,
//           GET /admin/connection-history, GET /admin/metrics
app.use('/admin', adminRoutes);

// Unknown pages go home. A missing file is a 404: scripts and images can't use the home page.
app.use((req, res) => {
  if (asksForFile(req.path)) res.sendStatus(404);
  else res.redirect('/');
});
