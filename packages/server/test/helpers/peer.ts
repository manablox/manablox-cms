/** The TCP peer of a test request, as `@hono/node-server` exposes it to `clientIp`. */
export const peer = (address: string) => ({ incoming: { socket: { remoteAddress: address } } });

let seq = 0;

/** A peer of its own per request, so per-address limits do not carry over between tests. */
export const freshPeer = (prefix = '198.51.100') => peer(`${prefix}.${(++seq % 250) + 1}`);
