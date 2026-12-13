import { ServiceUnavailableException } from '@nestjs/common';
import { ExportLimiter } from './export-limiter';

describe('ExportLimiter (security round 2, DS-5)', () => {
  it('shares one run per key, caps distinct runs, and frees the slot when done', async () => {
    const limiter = new ExportLimiter<number>(2);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const work = jest.fn(async () => {
      await gate;
      return 7;
    });
    const a = limiter.run('p1:OWNER', work);
    const b = limiter.run('p1:OWNER', work);
    expect(b).toBe(a);
    const c = limiter.run('p2:VIEW', work);
    expect(() => limiter.run('p3:OWNER', work)).toThrow(ServiceUnavailableException);
    release();
    await expect(Promise.all([a, b, c])).resolves.toEqual([7, 7, 7]);
    expect(work).toHaveBeenCalledTimes(2);
    await expect(limiter.run('p3:OWNER', async () => 1)).resolves.toBe(1);
  });
});
