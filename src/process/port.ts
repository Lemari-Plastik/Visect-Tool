import { createConnection, createServer } from 'node:net';

export function parseUrlPort(urlString: string): number {
  const parsed = new URL(urlString);
  if (parsed.port) {
    const num = Number.parseInt(parsed.port, 10);
    if (Number.isFinite(num) && num >= 0 && num <= 65535) {
      return num;
    }
  }
  return parsed.protocol === 'https:' ? 443 : 80;
}

export function replaceUrlPort(urlString: string, port: number): string {
  const parsed = new URL(urlString);
  parsed.port = String(port);
  return parsed.toString();
}

function canConnect(port: number, host: string, timeoutMs = 250): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host });
    let settled = false;

    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function canBind(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.unref();
    server.once('error', () => {
      resolve(false);
    });
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen({ port, host, exclusive: true });
  });
}

export async function isPortInUse(port: number): Promise<boolean> {
  if (port <= 0) {
    return false;
  }
  const [v4Connect, v6Connect] = await Promise.all([
    canConnect(port, '127.0.0.1'),
    canConnect(port, '::1'),
  ]);
  if (v4Connect || v6Connect) {
    return true;
  }
  const bindableV4 = await canBind(port, '127.0.0.1');
  return !bindableV4;
}

export function findFreePort(host = '127.0.0.1'): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, host, () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Failed to obtain an ephemeral port.')));
        return;
      }
      const { port } = addr;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

export async function waitForPortFree(port: number, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isPortInUse(port))) {
      return true;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return !(await isPortInUse(port));
}
