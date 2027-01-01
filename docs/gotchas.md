# General Gotchas

Project-wide pitfalls and constraints that don't fit a single subsystem.

## UDP Networking

- **UDP local bind = broadcast port (default mode)**: by default `UdpTransport` binds the local socket to the broadcast port. This is required for classic TLCS: the server streams the broadcast to `clientIP:<broadcast port>` and ignores the source port of our `LOGONv15`. Consequences: you cannot bind an ephemeral local port and still receive data; two instances on the same host cannot watch the *same* broadcast (both need that port → `EADDRINUSE`). To run multiple worktrees against classic TLCS, point each `config/config.json` at a **different** broadcast port.
- **Ephemeral mode (opt-in per connection)**: the optional `ephemeral` flag on a `connections` entry calls `socket.bind()` (OS-assigned local port) instead of `socket.bind(<broadcast port>)`. The remote send destination is unchanged (still `host:<broadcast port>`) — only the source port differs. This only works against a server that replies to our source port (e.g. the sibling `uci-to-tlcs` broadcaster); classic TLCS (Graham's) still replies to the broadcast port, so ephemeral mode would receive nothing there. Because the broadcast port is not bound, multiple instances on one host **can** watch the same ephemeral broadcast. The broadcast port remains the identity everywhere (Map key, `/:port` route, the `<port>` and `<port>:<board>` Socket.IO rooms, metrics) regardless of mode; the flag is threaded `UdpTransport` ← `Connection` ← `Broadcast`.

## Limits per address

Counted in memory by `AddressLimit` (`src/util/address-limit.ts`), so they start again with the process. Past a limit, HTTP answers 429 with `Retry-After`, a socket message is dropped, and a new connection is refused. The values are estimates: raise one when `ccrl_rate_limited_total` rises for real viewers. The first refusal of an address per window is logged at `warn` (not for `socket`).

| `what` | Limit | Where |
|---|---|---|
| `request` | 600 a minute: pages and API. Static files and PGNs don't count | `app.ts` |
| `listing` | 20 a minute: folder listings under `/pgns/` | `app.ts` |
| `login` | 20 wrong admin passwords in 15 minutes; then the right one is refused too | `routes/admin.ts` |
| `join`, `chat`, `nick`, `switch-board` | 120, 20, 10 and 60 a minute, over all sockets of the address | `socket-io-adapter.ts` |
| `socket` | 50 open at once | `socket-io-adapter.ts` |

- **The address comes from `X-Forwarded-For` only when the peer is this host** (Caddy, in production): its last entry, which the proxy added (`src/util/client-address.ts`). Behind a proxy on another machine, all viewers would share the proxy's limits.
- **IPv6 counts by /56.**

## Configuration

- **Connections format**: Each `connections` entry is either a bare `"host:port"` string (default mode) or an object `{ "connection": "host:port", "ephemeral": true }`. Both forms are accepted on read; the admin "Add broadcast" form writes a bare string unless the "Ephemeral local port" checkbox is set.
- **Connection history**: Optional `connectionHistory` array of bare `"host:port"` strings, newest first, capped at 50. Seeded from `connections` at boot and prepended on every add; **not** pruned when a connection is closed — it backs the `<datalist>` autocomplete on the admin "Add broadcast" form, whose whole purpose is remembering closed broadcasts. Absent in older configs (treated as empty).
- **Kibitzer config**: Optional. Each entry has an `id` (auto-assigned if missing), `type` (`"local"` or `"ssh"`), `priority` (higher = assigned to more-viewed broadcasts), and type-specific fields. Both types accept optional `threads` (default 1) and `hash` (default 256).
- **Webhook config**: Optional. Each entry has an `id` (auto-assigned if missing), `type` (`"discord"` only), `url`, optional `name`, optional `ports` array (empty = all broadcasts), and optional `events` array of `"game-started"` / `"game-finished"` (empty = both).

## Archive

- **Layout**: `<PGNS_DIR>/<slug>/` holds each game's `<file>.pgn` and `<file>.meta.json`, and `tournament-results.json`, whose `parsedGames[].file` says which saved game each row is. `<file>` starts with the number the game had when it was saved, which may no longer be its number.
- **Reused event names** share a folder. When a new event starts under the name, the old one's results move to `tournament-results.<YYYYMMDD>.json`.
- **Repairing links**: `build/src/tools/relink.js` (dry run, apply with backup, revert) rebuilds them from the saved games.

## External Dependencies

- **Lichess API**: Uses Bearer auth token (`LICHESS_OAUTH_TOKEN`). Openings explorer and tablebase endpoints have rate limits.

## Tooling

- **Node version**: `.node-version` is what CI and production run. Production has the nodejs.org build of it, pinned in the homelab repo, so nothing updates it by itself: to take a Node security release, change it there and here. A change here holds the deploy (see [deploy.md](./deploy.md#what-happens-after-a-merge)).
- **Advisories**: the Audit workflow fails on a high or critical one in `package-lock.json`, on pull requests and once a day.

## Verification

- **No test infrastructure**: This project has no test runner or test files. Verification is `npm run build` (Vite + `tsc`), `npm run check` (svelte-check, warnings fail) and `npm run lint`, plus manual testing.