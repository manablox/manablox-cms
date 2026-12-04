import { createECDH, randomBytes } from 'node:crypto';
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createPusher, generatePushKeys } from '../../src/notify/push.js';

const logger = { debug: () => undefined } as never;

/** A browser's subscription keys, real enough for web-push to encrypt with. */
function browserKeys() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: randomBytes(16).toString('base64url'),
  };
}

/** A TCP listener on loopback that only counts connections. */
async function listener(): Promise<{
  port: number;
  connections: () => number;
  close: () => Promise<void>;
}> {
  const sockets: Socket[] = [];
  const server: Server = createServer((socket) => {
    sockets.push(socket);
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    connections: () => sockets.length,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('SEC-P1-6 push delivery', () => {
  it('never connects to a push endpoint whose name resolves to a private address', async () => {
    const server = await listener();
    try {
      const keys = generatePushKeys();
      const pusher = createPusher(
        { vapidPublicKey: keys.publicKey, vapidPrivateKey: keys.privateKey },
        logger,
        {
          allowPrivateNetwork: false,
          resolve: async () => ['127.0.0.1'],
        },
      );
      await expect(
        pusher?.send(
          { endpoint: `https://localhost:${server.port}/push`, keys: browserKeys() },
          { title: 't', body: 'b', url: null },
        ),
      ).rejects.toMatchObject({ key: 'net.blocked' });
      expect(server.connections()).toBe(0);
    } finally {
      await server.close();
    }
  });
});
