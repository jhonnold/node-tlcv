import type { IncomingMessage } from 'http';

const LOOPBACK = /^(::ffff:)?127\.|^::1$/;

/**
 * What limits count a client by: its IPv4 address, or the /56 of its IPv6 address, because one connection often has
 * a whole /56 and could take a new address for each request.
 *
 * In production the peer is Caddy on this host, which puts the client's address at the end of X-Forwarded-For. From
 * any other peer the header is only a claim, so it isn't read.
 */
export function clientAddress(req: IncomingMessage): string {
  const peer = req.socket.remoteAddress ?? 'unknown';
  if (!LOOPBACK.test(peer)) return groupAddress(peer);

  const forwarded = [req.headers['x-forwarded-for'] ?? []].flat().join(',');
  return groupAddress(forwarded.split(',').at(-1)?.trim() || peer);
}

function groupAddress(address: string): string {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  if (mapped) return mapped[1];
  if (!address.includes(':')) return address;

  const [head, tail] = address.toLowerCase().split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const gap = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const prefix = [...left, ...Array<string>(gap).fill('0'), ...right].slice(0, 4).map((g) => parseInt(g, 16));
  prefix[3] &= 0xff00;
  return `${prefix.map((g) => g.toString(16)).join(':')}::/56`;
}
