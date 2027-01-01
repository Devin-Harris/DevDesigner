import { presentCommand, SlideNumber } from './present-keys';

describe('presentCommand', () => {
   it('knows the usual presenter keys in either case', () => {
      expect(presentCommand('PageDown')).toBe('next');
      expect(presentCommand('B')).toBe('black');
      expect(presentCommand('.')).toBe('black');
      expect(presentCommand('w')).toBe('white');
      expect(presentCommand('x')).toBeNull();
   });
});

describe('SlideNumber', () => {
   it('collects digits and hands them over once', () => {
      const seen: string[] = [];
      const number = new SlideNumber((t) => seen.push(t));
      expect(number.key('0')).toBe(false);
      expect(number.key('1')).toBe(true);
      expect(number.key('0')).toBe(true);
      expect(number.key('ArrowRight')).toBe(false);
      expect(number.take()).toBe(10);
      expect(number.take()).toBeNull();
      expect(seen).toEqual(['1', '10', '']);
   });

   it('forgets an unfinished number after a pause', () => {
      jest.useFakeTimers();
      const number = new SlideNumber(() => undefined, 100);
      number.key('7');
      jest.advanceTimersByTime(150);
      expect(number.take()).toBeNull();
      jest.useRealTimers();
   });
});
