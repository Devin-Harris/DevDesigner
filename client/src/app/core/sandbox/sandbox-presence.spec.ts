import { LazyCodeBlockSizer } from './code-block-sizer';

describe('sandbox startup split (perf round 2, PN-10)', () => {
   beforeEach(() => jest.resetModules());

   it('routes only sandbox paths until a sandbox exists, then everything', async () => {
      const { sandboxMayHandle, markSandboxActive } = await import('./sandbox-presence');
      expect(sandboxMayHandle('/projects/sandbox-guide-1234')).toBe(true);
      expect(sandboxMayHandle('/projects/0b7e/batch')).toBe(false);
      expect(sandboxMayHandle('/elements/abc')).toBe(false);
      markSandboxActive();
      expect(sandboxMayHandle('/elements/abc')).toBe(true);
   });

   it('the lazy code sizer loads once and refuses to measure before ready()', async () => {
      const impl = { ready: async () => undefined, size: () => ({ width: 3, height: 4 }) };
      const load = jest.fn(async () => impl);
      const sizer = new LazyCodeBlockSizer(load);
      expect(() => sizer.size({} as never)).toThrow(/before ready/);
      await Promise.all([sizer.ready(), sizer.ready()]);
      expect(load).toHaveBeenCalledTimes(1);
      expect(sizer.size({} as never)).toEqual({ width: 3, height: 4 });
   });
});
