import type { IncomingMessage, Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import broadcasts, { Broadcast } from './broadcast.js';
import type BoardService from './board-service.js';
import { cleanText, logger, uniqueName } from './util/index.js';
import { AddressLimit } from './util/address-limit.js';
import { clientAddress } from './util/client-address.js';
import { rateLimited, spectatorJoins, spectatorLeaves, socketEmissions } from './metrics.js';
import { CHAT_MAX_LENGTH, EmitType, NICK_MAX_LENGTH } from '../shared/types.js';
import type { BroadcastDelta, GameDelta } from '../shared/types.js';

export { EmitType } from '../shared/types.js';

// A chat message arrives with its sender in front: "(nick) text" (`chatPayload` in web/src/lib/chat.ts).
const CHAT_PAYLOAD_MAX_LENGTH = NICK_MAX_LENGTH + CHAT_MAX_LENGTH + 3;

// Per address, over all its sockets. A message past the limit is dropped.
const EVENT_LIMITS: Record<string, AddressLimit> = {
  // Each join is answered with the whole state, so connecting again and again is the costly thing to do.
  join: new AddressLimit('join', 120, 60_000),
  chat: new AddressLimit('chat', 20, 60_000),
  nick: new AddressLimit('nick', 10, 60_000),
  'switch-board': new AddressLimit('switch-board', 60, 60_000),
};

// A site that follows every broadcast opens one socket for each, from one address.
const MAX_SOCKETS_PER_ADDRESS = 50;
const openSockets = new Map<string, number>();

const io = new Server({
  // Asked once per new connection, before there is a socket.
  allowRequest: (req, callback) => {
    const allowed = (openSockets.get(clientAddress(req)) ?? 0) < MAX_SOCKETS_PER_ADDRESS;
    if (!allowed) rateLimited.inc({ what: 'socket' });
    callback(allowed ? null : 'Too many connections', allowed);
  },
  // Browsers only send joins, board picks, names and chat. Socket.IO's default is 1 MB.
  maxHttpBufferSize: 16 * 1024,
  perMessageDeflate: {
    threshold: 256,
  },
});

// A socket joins two rooms: `<port>` for what every viewer of the broadcast shares (chat,
// spectators, menu, the board list) and `<port>:<board>` for that board's game deltas.
function boardRoom(port: number, board: number): string {
  return `${port}:${board}`;
}

export function attachSockets(server: HttpServer): void {
  io.attach(server);
  io.engine.on('connection', (connection: { request: IncomingMessage; on(event: 'close', fn: () => void): void }) => {
    const address = clientAddress(connection.request);
    openSockets.set(address, (openSockets.get(address) ?? 0) + 1);
    connection.on('close', () => {
      const left = openSockets.get(address)! - 1;
      if (left) openSockets.set(address, left);
      else openSockets.delete(address);
    });
  });
}

/** Adds a viewer to the spectators under a name no one else has. Without a usable name they aren't listed. */
function claimName(user: unknown, spectators: Set<string>): string | undefined {
  const name = cleanText(user, NICK_MAX_LENGTH);
  if (!name) return undefined;

  const unique = uniqueName(name, spectators);
  spectators.add(unique);
  return unique;
}

io.on('connection', (socket: Socket) => {
  let broadcast: Broadcast | undefined;
  let board: BoardService | undefined;
  let username: string | undefined;
  const address = clientAddress(socket.request);

  // Anyone can send anything here, so payloads are `unknown`. An error thrown from a Socket.IO listener
  // would end the process, and every viewer's connection with it.
  const on = (event: string, handler: (payload: unknown) => void): void => {
    socket.on(event, (payload: unknown) => {
      if (EVENT_LIMITS[event]?.hit(address)) return;
      try {
        handler(payload);
      } catch (error) {
        logger.warn(`Dropped a bad ${event} message - ${error}`, { port: broadcast?.port });
      }
    });
  };

  on('join', (payload) => {
    // One join per socket (boards change via `switch-board` on the same socket); a second would count it twice.
    if (broadcast || typeof payload !== 'object' || payload === null) return;

    const { port, user, board: requested } = payload as { port?: unknown; user?: unknown; board?: unknown };
    broadcast = broadcasts.get(port as number);
    if (!broadcast) return;

    // No board (a tab from before boards) or one that doesn't exist gets board 1; `state.board`
    // says which. Only existing boards: a client never creates one.
    board = broadcast.boards.get(requested as number) ?? broadcast.boards.get(1)!;
    board.browserCount++;
    broadcast.markSummariesDirty();
    spectatorJoins.inc({ port: String(broadcast.port) });

    username = claimName(user, broadcast.spectators);

    logger.info(`${username} joined board ${board.id} at port ${broadcast.port}!`, { port: broadcast.port });

    socket.join([String(broadcast.port), boardRoom(broadcast.port, board.id)]);
    socket.emit('state', broadcast.toJSON(board.id));
    emitSpectators(broadcast);
  });

  on('switch-board', (requested) => {
    if (!broadcast || !board) return;

    const next = broadcast.boards.get(requested as number) ?? broadcast.boards.get(1)!;
    // A re-pick of the selected board is a no-op; a fallback to the current board still answers, so the client
    // corrects `#board`.
    if (next === board && next.id === requested) return;

    if (next !== board) {
      socket.leave(boardRoom(broadcast.port, board.id));
      board.browserCount--;
      next.browserCount++;
      broadcast.markSummariesDirty();
      board = next;
      socket.join(boardRoom(broadcast.port, next.id));

      logger.info(`${username} switched to board ${next.id} at port ${broadcast.port}!`, { port: broadcast.port });
    }

    socket.emit('state', broadcast.toJSON(next.id));
  });

  on('chat', (payload) => {
    const msg = cleanText(payload, CHAT_PAYLOAD_MAX_LENGTH);
    if (broadcast && msg) broadcast.sendChat(msg);
  });

  on('nick', (user) => {
    if (!broadcast) return;

    const originalUsername = username;

    if (username) broadcast.spectators.delete(username);
    username = claimName(user, broadcast.spectators);

    logger.info(`${originalUsername} changed their name to ${username}!`, { port: broadcast.port });

    // A rename only changes the spectator list; emitSpectators pushes that to
    // the whole room (including this socket). Emitting full state here would
    // re-seed chat history from an empty payload and wipe the user's chat box.
    emitSpectators(broadcast);
  });

  on('disconnect', () => {
    if (!broadcast || !board) return;

    board.browserCount--;
    broadcast.markSummariesDirty();
    spectatorLeaves.inc({ port: String(broadcast.port) });

    if (username) broadcast.spectators.delete(username);

    logger.info(`${username} has left from port ${broadcast.port}!`, { port: broadcast.port });
    emitSpectators(broadcast);
  });
});

/** Broadcast-level changes (spectators, menu, boards), to every viewer of the port. */
export function emitUpdate(port: number, data: BroadcastDelta): void {
  socketEmissions.inc({ port: String(port), type: 'update' });
  io.to(String(port)).emit(EmitType.UPDATE, data);
}

/** One board's game delta, to the viewers of that board. */
export function emitGameUpdate(port: number, board: number, game: GameDelta): void {
  socketEmissions.inc({ port: String(port), type: 'update' });
  const delta: BroadcastDelta = { board, game };
  io.to(boardRoom(port, board)).emit(EmitType.UPDATE, delta);
}

// Broadcast the current spectator list to everyone in the room. Used after
// browser-driven changes (join/nick/disconnect) so already-connected clients
// see viewers come and go without refreshing.
function emitSpectators(broadcast: Broadcast): void {
  emitUpdate(broadcast.port, { spectators: Array.from(broadcast.spectators) });
}

export function emitChat(port: number, messages: string[]): void {
  socketEmissions.inc({ port: String(port), type: 'chat' });
  io.to(String(port)).emit(EmitType.CHAT, messages);
}
