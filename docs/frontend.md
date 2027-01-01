# Frontend Architecture

The frontend is a Svelte 5 single-page app (runes mode) in `web/`, bundled by Vite into `build/public/`. Express serves those static files plus one HTML shell for every page route (`src/routes/spa.ts`). All data comes from a JSON REST API and, for live games, Socket.IO.

## Build and layout

| Path | Role |
|------|------|
| `vite.config.ts` | Vite root `web/`, Svelte plugin, aliases `$lib` → `web/src/lib` and `$shared` → `shared/`, output `build/public` (emptied on every build) |
| `web/svelte.config.js` | `vitePreprocess`, `runes: true` |
| `web/tsconfig.json` | Bundler resolution, DOM libs, `noEmit`, includes `../shared`. Type-checked by `npm run check` (`svelte-check --fail-on-warnings`), not by `tsc` |
| `web/index.html` | Shell: `<div id="app">`, `/src/main.ts`. `main.ts` imports the fonts (Archivo, JetBrains Mono) from `@fontsource-variable/*` |
| `web/public/` | Copied as-is: `img/pieces/<set>/<piece>.svg`, `audio/Move.mp3`, `audio/Capture.mp3`, `favicon.ico` |
| `web/src/main.ts` | Imports `styles/tokens.css`, runs `initTheme()`, mounts `App.svelte` |

`npm run prebuild` is `vite build`; `npm run dev-public` is `vite build --watch`. There is no Vite dev server: Express always serves the app, so run `npm run dev-server` alongside.

## Pages and routing

| Path | Page | Server guard before the shell is sent |
|------|------|------|
| `/` | `pages/Lobby.svelte` | — |
| `/:port` | `pages/Viewer.svelte` (live; the board is `tlcv.board.<port>`, default 1) | redirect to `/` if no broadcast uses that port |
| `/:port/:board` | unknown port redirects to `/` (the `withBroadcast` guard runs first); a known port gets a 301 to `/:port` | (the board is no longer in the page URL) |
| `/archive/:slug` | `pages/Viewer.svelte` (archive) | redirect to `/` unless the slug matches `SAFE_SLUG` and the archive loads |
| `/privacy` | `pages/Privacy.svelte`: what the site stores. Change it together with the code | — |
| `/admin` | `pages/Admin.svelte` | 503 without `TLCV_PASSWORD`, then HTTP basic auth (user `admin`) |

- `lib/url.ts` `parsePath()` maps a pathname to a route. `lib/router.svelte.ts` keeps the route in `$state`, listens to `popstate`, and intercepts plain left-clicks on same-origin `<a>` elements (modified clicks, `target`, `download` and `#hash` links are left to the browser).
- Unknown paths: the client rewrites the URL to `/` and shows the lobby; the server's catch-all also redirects to `/`, but answers 404 when the path names a file (an extension or a dot file).
- Links to `/admin` are never intercepted: the browser always does a full load, so the basic-auth challenge runs.
- `App.svelte` keys `Viewer` by `pagePath(source)`, so switching broadcast or archive remounts the page. A board pick doesn't: `GameStore.switchBoard` moves the same socket to that board.
- Client-side navigation skips the server guards, so `Viewer` fetches its summary (`/broadcasts/:port` or `/archives/:slug`) and navigates home on a 404. A board that doesn't exist falls back to board 1 at join or reconnect; the socket's `state.board` is then the selection and is written to `tlcv.board.<port>`.
- TLCS-MG (`boards.length > 1`): the Boards tab (`panel/BoardsTab.svelte`, before Info, live only) picks the board in place through `GameStore.switchBoard` over the same socket (no URL change, no remount; the panel stays on Boards). Its rows come from `state.summaries` and the throttled `update.summaries` push. The headers show "Board N" for the live game instead of the CT-derived "Game N" (`HeaderInfo.board`, `gameText`); replays keep "Game N". The Moves/Info PGN links use `livePgnUrl` (the board's PGN; board 1 keeps `/broadcasts/:port/pgn`). A live header shows no game number until the socket `state` arrives, so a TLCS-MG page never flashes the CT-derived "Game N". The Games tab's live row is the viewed board (`B2`, no number; `GameRow.board`), and Standings mark only that board's pair as playing. Each board's result chat line (`[Server] - …`, whose format `shared/result-line.ts` shares between `BoardService.onResult` and the client; counted in `GameStore.resultLines`) also refreshes Games and Standings, because the pair-change refresh sees only the viewed board.
- `lib/http.ts` (`getJson`, `postJson`, `del`) throws `HttpError` with the status. A redirected GET (the catch-all) counts as a 404.

## State

| Module | Holds |
|--------|-------|
| `lib/game.svelte.ts` `GameStore` | One per Viewer (context `setGameStore` / `getGameStore`). Live data from Socket.IO (`connect(port)` starts on the stored board and returns the disconnect function; `switchBoard(n)` moves the socket to another board; `live.board` / `live.boards` are the joined board and the board list; `boardGen` bumps on a board change so the main board snaps), the replayed game, the navigation cursor and arrow-key handler, and derived views (players, engines, arrows, eval, FEN, position label). |
| `lib/tournament.svelte.ts` `TournamentStore` | One per Viewer (context `setTournament` / `getTournament`). Fetches `<base>/games` and `<base>/results` in its constructor; a 404 means "none yet" (`null`). `refreshSoon()` re-fetches 5 s later (Viewer calls it when a new live game starts and, on TLCS-MG, on any board's result chat line); `dispose()` aborts. |
| `lib/view.svelte.ts` `ViewState` | One per Viewer (context `setView` / `getView`). Breakpoint `bp` from two `MediaQuery` thresholds (768 / 1280 px): mobile, tablet, desktop. Fields `flipped`, `focus`, `themeOpen`, `boardPref`; only `boardPref` persists (`board-width`, written by `commitBoardPref()` when a resize drag ends). Helpers in the same file: `floor8`, `clamp`, `clampBoard` and `MIN_BOARD` (board sizing), `kibitzerView` (the kibitzer card's data) and `gameText` ("Game N", or "Board N" on a TLCS-MG live game). |
| `lib/theme/theme.svelte.ts` `theme` | Module singleton: preset, base preset, board palette, piece set, custom overrides. |
| `lib/sounds.svelte.ts` `sound` | Move sounds, off until enabled; `Capture.mp3` for SAN containing `x`, else `Move.mp3`. |
| `lib/router.svelte.ts` `router` | The current route. |

localStorage keys (`KEYS` in `lib/storage.ts`; every access is wrapped in try/catch): `theme`, `tlcv.themeBase`, `tlcv.customTheme`, `tlcv.pieceSet`, `tlcv.boardPalette`, `soundEnabled`, `tlcv.net-username`, `board-width`. `tlcv.board.<port>` (`boardKey()` in the same file) is the selected board per broadcast port, written on every socket `state`; other tabs aren't synced.

## Viewer layouts

One layout tree per breakpoint (`ViewState.bp`: mobile < 768 px, tablet 768–1279 px, desktop ≥ 1280 px); each has exactly one `Board` labelled "Main board". Focus mode replaces it.

- **Desktop (≥ 1280 px)**: `Header` (56 px: brand mark and "CCRL Live" wordmark; Focus, Flip, Sound, Theme) over `DesktopLayout`, a centred grid `meta board table` / `chat board table`. The meta cell is `EventCard`. The chat column is always `Panel tabs="chatOnly"`, which on archives and replays shows its empty-state line. The board column is a `PlayerBar`, the eval bar and board, and a `PlayerBar`. The table column is the top short engine card, `NavControls`, `Panel tabs="noChat"`, the kibitzer short card and the bottom short engine card. Sizing is fluid with t = clamp((w − 1440) / 480, 0, 1): page padding 20 → 24 px, eval bar 12 → 14 px, PV-end boards 72 → 80 px, chat column 240–400 px, table column ≤ 520 px. The board, table and meta/chat columns share one height.
- **Desktop board resize**: `ResizeHandle` reports `onresize(px, from)`, with `from` the board size at pointerdown. `DesktopLayout` maps the drag piecewise, so the handle stays under the pointer whether the grid is left-anchored or centred at the 520 px table cap. The size is clamped with `clampBoard(…, max)` and `MIN_BOARD`, and persisted as `board-width` on release.
- **Tablet (768–1279 px)**: `Header` with the event info (56 px: brand mark only, a 44 px link named "CCRL Live — all broadcasts"; the site `<h1>`, ellipsised, over `EventLine` — the LIVE/ARCHIVE badge and "Game N · M watching", as in `MobileHeader`; Focus, Flip, Sound, Theme at 44 px) over `TabletLayout`, a grid `board table` / `tabs tabs`. There is no `EventCard` on tablet: the opening is in the Moves header and the Info tab, the tablebase in the Info tab. The board is the largest multiple of 8 px that leaves the table column at least 304 px and keeps the board column (board and two player bars) inside the window under the header; the table column takes the rest up to 360 px, then the grid centres. The table column holds the top short card, then the kibitzer short card with `NavControls`, then the bottom short card. The short cards there have no PV-end board (`thumb` 0). `Panel tabs="chatFirst" touch` spans the full width below, 480–640 px tall (`clamp(480px, 100dvh − 88px, 640px)`). The page scrolls and there is no resize handle.
- **Mobile (< 768 px)**: `MobileHeader` (52 px: brand link, site, LIVE/ARCHIVE · Game N · M watching, Flip) over `MobileLayout`, a single scrolling column: short engine card for the top side, `PlayerBar`, the full-width board (8 px grid; on landscape phones no taller than the screen less header and nav bar), 6 px horizontal `EvalBar`, `PlayerBar`, short engine card for the bottom side, the kibitzer short card when the game has one, then `Panel tabs="chatFirst" touch` (`max(420px, 100svh − 56px)` tall, so it fills the screen above the nav bar). `MobileNavBar` sticks to the bottom (56 px): the ≡ "More options" menu (Focus mode, Move sounds, Theme & pieces, All broadcasts; opens upward), Start, Previous, a wide middle button (`Live · 20… Qb6` while following, `20… Qb6 · live` when behind; returns to live), Next, Latest. Every control is at least 44×44 px. There is no Engines tab.

## Components (`web/src/components/`)

| Component | Purpose |
|-----------|---------|
| `Board.svelte` | chessboardjs wrapper. Props `fen`, `size` (rendered at a multiple of 8 px), `flipped`, `coords`, `lastMove`, `arrows` (SVG overlay), `animate`, `label`, `jump` (bumped to place the next position without animation, e.g. a board switch). Used for the main board, PV thumbnails, lobby cards and the theme preview. |
| `EvalBar.svelte` | Vertical or horizontal eval bar; `score` is White's view. |
| `PlayerBar.svelte` | Name, status (Thinking / Last + duration) and clock (`role="timer"`); one 48 px look. |
| `EngineCard.svelte` | Single short card: row 1 colour square, score (`+M7`), WDL (`[214w, 774d, 12l]`, White's view, omitted when absent), then on the kibitzer card only the engine name (ellipsis) and a "Kibitzer" role label unless the name is that `Kibitzer` fallback (the White/Black names are in the player bars); row 2 stats `d34/51 · nodes · nps/s · hashfull · tbhits`, parts dropped when absent (`seldepth` after `/`, `hashfull` as a percent); no status or time, since the player bar and the board arrow carry those; the `aria-label` still gives role, name and score; the PV clamped to 2 lines (full PV in `title`), so the height is constant; an optional PV-end board (`thumb` px) whose click copies the FEN. |
| `BrandMark.svelte`, `SiteHeader.svelte` | Logo; the header of Lobby and Admin. |
| `ThemeDrawer.svelte` (+ `theme/drawer.ts`) | Native modal `<dialog>`: presets, piece set, board palettes, colour rows, Reset to preset, Done. |
| `panel/Panel.svelte` | Tab bar + `ReplayBanner`; starts and ends replays. Tab sets: `noChat` (Moves, Graphs, Standings, Games, Boards, Info); `chatFirst` (Chat first, opens on Chat when live); `chatOnly` (no tab bar or header; the panel is labelled "Chat"). In Chat, the spectator row sticks to the top of the scrolling body. `touch` gives 44 px controls through the `--p*` size variables, including `--pSegH` and `--pBtnH`. Chat is hidden on archives and during replays; archives open on Games. Boards shows only on live broadcasts with more than one board (TLCS-MG), replays included, since a pick leaves the replay. A switch keeps the picked tab. |
| `panel/*Tab.svelte` | Moves, Chat, Graphs (Chart.js), Standings, Games, Boards, Info. |
| `panel/BoardRow.svelte` | One TLCS-MG board in the Boards tab: a `<button>` (`aria-pressed`, the selected row in `--sel` with a `--link` edge) holding a mini `Board` (88 px, no coords, no animation), "Board N" and the watching count, both players with clocks, a horizontal `EvalBar` with `formatScore`, the opening and "Move N". Fed by `BoardSummary` (`shared/types.ts`); the mini boards mount only while the tab is open. |
| `panel/StandingsTab.svelte` (+ `StandingsTable.svelte`, `StandingsDialog.svelte`) | Rail: compact table (# · Engine · G · Pts · Score). Round robins add a Crosstable view (sticky engine column). The expand button opens a native modal with W/D/L and, on a round robin, the numbered crosstable. A gauntlet (`gauntletHost`: one row has played all others and they have played only it) shows game pairs instead: one square per two consecutive CT characters, oldest first, scored from the opponent's side; a trailing game or a game in progress is a dashed live square. The table's `--pRowH` and the `--pSegH`/`--pIconBtn` sizes follow `touch`. |
| `panel/ReplayBanner.svelte` | "Replaying game N"; Back to live on live pages only. |
| `lobby/*` | `LiveCard` (links to `/:port`, `pagePath`, so the page opens on the stored board, not the card's; a grey "N boards" badge after the site on TLCS-MG, and the `aria-label` names the board), `SiteFooter`; helpers in `lobby.ts` (30 s poll). |
| `admin/*` | `BroadcastsSection`, `KibitzersSection`, `WebhooksSection`; helpers in `forms.ts`; styles in `admin.css`. |
| `viewer/Header.svelte` | Tablet/desktop header (56 px, 20 px padding). Desktop: brand mark and wordmark; Focus, Flip, Sound, Theme. Tablet: brand mark only, site `<h1>` (ellipsis) over `EventLine`, then the same buttons at 44 px. |
| `viewer/EventCard.svelte` | Desktop meta box (`section[aria-label="Event"]`): LIVE badge + N watching, or ARCHIVE; site `<h1>`; Game N (Board N on a TLCS-MG live game); opening (bold ECO) · Tablebase. |
| `viewer/MobileHeader.svelte` | Mobile header (52 px): brand link, site over `EventLine`, Flip. |
| `viewer/EventLine.svelte` | The headers' second line, shared by `MobileHeader` and the tablet `Header`: LIVE badge (ARCHIVE on archives and replays), then "Game N · M watching" ("Board N" on a TLCS-MG live game; no watching count on archives and replays). `tablet` widens the gap to 8 px. |
| `viewer/MobileNavBar.svelte` | Mobile sticky bottom bar (56 px): ≡ "More options" menu (Focus mode, Move sounds, Theme & pieces, All broadcasts; opens upward, roving focus, Esc returns to the button), Start / Previous / Live / Next / Latest. |
| `viewer/DesktopLayout.svelte` | Desktop grid (≥ 1280 px); see "Viewer layouts". |
| `viewer/TabletLayout.svelte` | Tablet grid (768–1279 px); see "Viewer layouts". |
| `viewer/MobileLayout.svelte` | Mobile column (< 768 px); see "Viewer layouts". |
| `viewer/NavControls.svelte` | Desktop/tablet table-column nav block: four equal buttons (40/44 px) over a position label and Following live / Back to live. |
| `viewer/ResizeHandle.svelte` | Desktop board-size drag handle (pointer only); reports `onresize(px, from)`; stored in `board-width`. |
| `viewer/FocusView.svelte` | Focus mode (Esc exits) |
| `viewer/Icon.svelte` | Inline SVG icon set (`IconName`) used by the viewer headers and nav |

Plain-TS logic in `web/src/lib/`: `arrows.ts` (PV arrows), `chat.ts` (line parsing, markdown + DOMPurify), `chessboard.ts` + `jquery-global.ts` (chessboardjs bootstrap), `clocks.ts`, `color.ts` (arrow colour blending), `delta.ts` (Socket.IO delta merge), `engines.ts` (engine card views), `fen.ts`, `format.ts` (scores, counts, times), `games.ts` (Games tab rows), `graphs.ts` (series + Chart.js config), `moves.ts` (move grid), `positions.ts` (SAN → FEN list), `pv.ts`, `replay.ts`, `standings.ts` (crosstable, W/D/L, gauntlet detection, pairs), `storage.ts`, `url.ts`.

## Theming

- Tokens (`TOKEN_KEYS`, `lib/theme/presets.ts`): `bg`, `surface`, `surface2`, `line`, `line2`, `text`, `muted`, `faint`, `invBg`, `invText`, `liveBg`, `liveText`, `engW`, `engB`, `engK`, `evalW`, `evalB`, `link`, `sel`, `tabSel`, `posBg`, `hostBg`, `win`, `win2`, `loss`, `loss2`, `even` (Standings), `boardLight`, `boardDark`, `boardHl`, `arrowW`, `arrowB`, `arrowK`. Presets: `PRESETS.dark` (Nord) and `PRESETS.light`.
- Board palettes (`BOARD_PALETTES`: nord, steel, walnut, green) and piece sets (`lib/theme/piece-sets.ts`: classic, livius, meridian, meridian_shaded) are chosen independently of the preset.
- `theme.svelte.ts` writes every token as `--<key>` on `<html>` and sets `color-scheme`. `styles/tokens.css` holds the dark preset and the nord board as the pre-JS fallback and **must stay in sync** with `PRESETS.dark` and `BOARD_PALETTES.nord`.
- Components use scoped `<style>` blocks that read only `var(--token)` (except deliberately theme-invariant colours: player discs, text on live-coloured badges and buttons, PV arrow outline, which say so in a comment), plus `var(--fontUi)` / `var(--fontMono)`. A new colour needs a token in `TOKEN_KEYS`, both presets, and (for dark) `tokens.css`.
- With nothing stored, the preset follows `prefers-color-scheme` and is not persisted. Editing a colour switches to `custom`: overrides go to `tlcv.customTheme` (written 150 ms after the last change) and the preset they derive from to `tlcv.themeBase`. A stored custom theme with unknown keys (pre-Svelte themes) is dropped along with `tlcv.themeBase`.

## REST API

Public (`src/routes/index.ts`). Missing resources answer `404 {"error": …}`.

| Route | Returns |
|-------|---------|
| `GET /broadcasts` | `LobbyBroadcast[]`, most viewers first |
| `GET /broadcasts/:port` | `BroadcastSummary` |
| `GET /broadcasts/:port/results` | `ParsedResults` (404 until the first results arrive) |
| `GET /broadcasts/:port/games` | `GameRecord[]` (404 until known). `pgnUrl` / `metaUrl` only on rows linked to a saved game |
| `GET /broadcasts/:port/games/:n` | `StoredGameMeta` |
| `GET /broadcasts/:port/pgn` | board 1's current game PGN, `text/plain` |
| `GET /broadcasts/:port/boards/:board/pgn` | that board's current game PGN, `text/plain` (404 for a board the broadcast doesn't have) |
| `GET /archives` | `ArchiveSummary[]`, excluding tournaments that are live |
| `GET /archives/:slug` | `ArchiveInfo` |
| `GET /archives/:slug/results`, `/games`, `/games/:n` | as for broadcasts, except `/games` always answers 200. An earlier event of a reused name has the slug `<slug>__<YYYYMMDD>` (the day it ended) and is listed while the name is live |

`BroadcastSummary.boards` lists the broadcast's boards (`[1]` for classic TLCS). A `LobbyBroadcast` card shows the broadcast's most-watched board (`board`, ties to the lowest id; `boardCount` boards in all): its game fields are that board's, `viewerCount` is the total over boards, and `score` is null unless `board` is 1 (the kibitzer follows board 1 only).

Kept for external links: `GET /:port/pgn` (board 1), `GET /:port/:board/pgn` and `GET /:port/result-table` (`text/plain`; an unknown port or board redirects to `/`), and `GET /pgns/` (static files plus a directory listing of `PGNS_DIR`).

Admin (`src/routes/admin.ts`; 503 without `TLCV_PASSWORD`, then basic auth). Mutations answer 200, or 400 on failure. The UI's "Edit" is delete + add.

| Route | Purpose |
|-------|---------|
| `GET /admin/broadcasts` | `AdminBroadcast[]` (with `viewerCount`) |
| `POST /admin/broadcasts` | `{ connection: "host:port", ephemeral? }` |
| `DELETE /admin/broadcasts/:connection` | URL-encoded `host:port` |
| `GET` / `POST /admin/kibitzers`, `DELETE /admin/kibitzers/:id` | `KibitzerStatus[]`; local or SSH transport |
| `GET` / `POST /admin/webhooks`, `DELETE /admin/webhooks/:id` | `WebhookStatus[]`; Discord only |
| `GET /admin/connection-history` | previously used connections that are not active |
| `GET /admin/metrics` | Prometheus exposition |

A `POST` or `DELETE` under `/admin` that another site's page sends gets 403 (`util/same-origin.ts`).

## Socket.IO

A socket joins two rooms: `<port>` (chat, spectators, menu, the board list) and `<port>:<board>` (that board's game deltas, the kibitzer's included). One `join` per socket (a second is ignored); `switch-board` moves that socket to another board's room. `BoardService.browserCount` counts each board's sockets; `Broadcast.browserCount` (lobby, admin, metrics, kibitzer ranking) is their sum.

| Event | Direction | Payload |
|-------|-----------|---------|
| `join` | client → server | `{ port, user, board? }`; no `board`, or one that doesn't exist, gets board 1. The server answers with `state` |
| `switch-board` | client → server | board number. Ignored before `join`; an unknown board gets board 1. Moves the socket's board room and counts; spectators aren't touched. The server answers with `state` for that board, except for a re-pick of the board already selected |
| `state` | server → client | `SerializedBroadcast`: `board` (the one joined), `boards` (all, ascending; `[1]` for classic TLCS), `summaries` (a `BoardSummary` per board), that board's game, spectators, chat history, menu |
| `update` | server → client | `BroadcastDelta`: `{ board, game }` from the board room (a new game arrives as a game delta with `resetMoves`), or `spectators` / `menu` / `boards` / `summaries` from the port room. `summaries` is the full list, pushed at most once a second on TLCS-MG. One batch can send both, as separate events |
| `new-chat` | server → client | `string[]` |
| `chat` | client → server | `(nick) text`; relayed to TLCS as `CHAT: …`, on one line and cut to `CHAT_MAX_LENGTH` |
| `nick` | client → server | new name, cut to `NICK_MAX_LENGTH`; stays in node-tlcv (spectator list only) |

Anyone can send anything, so client payloads are `unknown` in `socket-io-adapter.ts`: register listeners through its `on()`, which drops a message whose handler throws (an error thrown from a Socket.IO listener ends the process), and pass text through `cleanText()`. A message over 16 KB disconnects the socket.

## Gotchas

- **The content security policy blocks everything from another site, and inline `<script>` and `<style>`.** It is in `src/util/security-headers.ts`, and a new origin must be added there. Style attributes are allowed, because chessboardjs needs them. The listing pages under `/pgns` have a looser one, in `app.ts`.
- **chessboardjs needs a global `$`.** `lib/jquery-global.ts` sets `window.$` / `window.jQuery` and must load before chessboardjs; `lib/chessboard.ts` (the only module importing chessboardjs) does this.
- **Board leaks without `createBoard()`.** chessboardjs's `destroy()` leaves un-namespaced `$(window)` / `$('body')` handlers. `createBoard()` diffs jQuery's handler registry around the build and removes the added handlers on destroy. Always build boards through it (`Board.svelte` does).
- **Score orientation.** TLCS engine scores (`MoveMetaData.score`, `liveData.score`) are from the side to move's view; `whiteScore()` in `lib/format.ts` is the one place they become White's view. Kibitzer scores are already White's: never pass them through `whiteScore()`. `formatScore(score)` shows `+M` / `-M` from |score| ≥ 990 (`MATE_SCORE_THRESHOLD`), with the distance appended when the score encodes one (`+M7`: TLCS mate is ±(100000 − moves)/100 pawns, i.e. ±999.9x, so 1000 would miss it; kibitzer mates are ±10000 and read plain).
- **Graph tabs.** `graphs.ts` `GRAPH_TYPES`: Eval, Depth, Nodes, NPS, Time, WDL (expected score, White's view, fixed 0–100 with a dashed 50 midline) and TB hits. The Depth graph adds a dotted seldepth dataset per side (dataset order: white, black, kibitzer, whiteSel, blackSel; `Series.plies`/`raw` index the same order). Stored WINFO fields are read only by these graphs and `EngineCard`.
- **Replay generations.** `GameStore.beginReplay()` returns a generation; `loadReplay(meta, ref, gen)` applies only if no `beginReplay()` / `exitReplay()` happened since. Start every replay fetch with `beginReplay()`, so a slow response can't override a newer Replay, Back to live or Watch.
- **A replay is its `metaUrl`, not its number.** The server renumbers games while a page is open (see [protocol.md](./protocol.md#protocol-gotchas)), so fetch, compare and highlight by `metaUrl` / `GameStore.replayUrl`.
- **Chat trim.** The server keeps 2000 lines and sends the last 1000 on join (`src/broadcast.ts`). The client trims to the last 2000 once it holds more than 2200, so the keyed list isn't re-indexed on every message. The client reseeds chat only from a join's `state`; a `switch-board` answer's chat is ignored.
- **Chat is real.** Only the `chat` event reaches TLCS; `join` and `nick` stay local. Tests must never send chat to a real broadcast.
- **Keyboard.** ←/→/↑/↓ move through the game (`GameStore.onKeydown`); ignored while an input, textarea, select or contenteditable has focus, and with Alt/Ctrl/Meta. Panel tabs have no arrow-key handling on purpose, so the arrows always drive the board.
- **`{@html}`** appears only in `ChatTab.svelte`, for HTML sanitised by DOMPurify with a tag allowlist (`lib/chat.ts`).
