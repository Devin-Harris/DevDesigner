// A real PostgreSQL that runs inside Node (WebAssembly), reachable over TCP, for tests.
// Prints its port when it is ready and stops when whoever started it does (stdin closes).
import { createServer } from 'node:net';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

const port = await new Promise((resolve, reject) => {
  const probe = createServer().once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port: free } = probe.address();
    probe.close(() => resolve(free));
  });
});
const db = await PGlite.create();
await new PGLiteSocketServer({ db, port, host: '127.0.0.1', maxConnections: 20 }).start();
process.stdout.write(`${port}\n`);
process.stdin.on('close', () => process.exit(0)).resume();
