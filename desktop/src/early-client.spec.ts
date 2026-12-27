import { join } from 'node:path';
import { clientFile, isServerPath, whenRead } from './early-client';

const dir = join(__dirname, 'client');

describe('early client', () => {
  it('tells server requests from client files', () => {
    expect(['/api', '/api/projects', '/socket.io/?EIO=4'].map(isServerPath)).toEqual([true, true, true]);
    expect(['/', '/apidocs', '/projects/1', '/main-ABCDEFGH.js'].some(isServerPath)).toBe(false);
  });

  it('only names files inside the client folder', () => {
    expect(clientFile(dir, '/assets/logo%20x.svg')).toBe(join(dir, 'assets', 'logo x.svg'));
    for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%5csecret.txt', '/a/../../b.js', '/%00.js', '/%E0%A4%A']) {
      const file = clientFile(dir, path);
      expect(file === null || file.startsWith(dir)).toBe(true);
    }
    expect(clientFile(dir, '/%2e%2e/secret.txt')).toBeNull();
  });

  it('reports a body read to its end, failed or cancelled, once', async () => {
    const chunks = (n: number, fail = false): ReadableStream<Uint8Array> =>
      new ReadableStream({
        pull(c) {
          if (n-- > 0) c.enqueue(new Uint8Array([n]));
          else if (fail) c.error(new Error('gone'));
          else c.close();
        },
      });
    const done = jest.fn();
    const read = await new Response(whenRead(chunks(3), done)).arrayBuffer();
    expect([...new Uint8Array(read)]).toEqual([2, 1, 0]);
    expect(done).toHaveBeenCalledTimes(1);
    await expect(new Response(whenRead(chunks(1, true), done)).arrayBuffer()).rejects.toThrow();
    expect(done).toHaveBeenCalledTimes(2);
    await whenRead(chunks(5), done).cancel();
    expect(done).toHaveBeenCalledTimes(3);
  });
});
