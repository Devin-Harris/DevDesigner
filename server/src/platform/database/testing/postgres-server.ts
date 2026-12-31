import { spawn } from 'node:child_process';
import { join } from 'node:path';

/** Starts postgres-server.mjs: in a process of its own, because Jest cannot load it. */
export function startPostgres(): Promise<{ port: number; stop(): Promise<void> }> {
  const child = spawn(process.execPath, [join(__dirname, 'postgres-server.mjs')], { stdio: ['pipe', 'pipe', 'inherit'] });
  const gone = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`The test PostgreSQL ended with code ${code}.`)));
    child.stdout.once('data', (line: Buffer) => {
      const stop = (): Promise<void> => {
        child.stdin.end();
        return gone;
      };
      resolve({ port: Number(line.toString()), stop });
    });
  });
}
