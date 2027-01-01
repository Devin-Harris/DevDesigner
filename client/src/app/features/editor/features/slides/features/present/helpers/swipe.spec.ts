import { SlideTouch, type TouchAction } from './swipe';

const at = (x: number, y: number, timeStamp = 0, pointerType = 'touch'): PointerEvent =>
   ({ pointerId: 1, pointerType, isPrimary: true, clientX: x, clientY: y, timeStamp }) as unknown as PointerEvent;

const gesture = (from: [number, number], to: [number, number], type = 'touch'): TouchAction => {
   const touch = new SlideTouch();
   touch.down(at(...from, 0, type));
   return touch.up(at(...to, 100, type), 800);
};

describe('SlideTouch', () => {
   it('steps on sideways swipes', () => {
      expect(gesture([300, 300], [200, 310])).toBe('next');
      expect(gesture([200, 300], [300, 290])).toBe('prev');
   });

   it('shows the controls on a swipe up or a tap at the bottom edge', () => {
      expect(gesture([300, 600], [310, 500])).toBe('bar');
      expect(gesture([300, 780], [300, 780])).toBe('bar');
   });

   it('leaves plain taps, wobbles and the mouse alone', () => {
      expect(gesture([300, 300], [302, 301])).toBeNull();
      expect(gesture([300, 300], [330, 320])).toBeNull();
      expect(gesture([300, 300], [100, 300], 'mouse')).toBeNull();
   });

   it('recognises the click that ends a swipe', () => {
      const touch = new SlideTouch();
      touch.down(at(300, 300));
      touch.up(at(200, 300, 100), 800);
      expect(touch.handled(at(200, 300, 150))).toBe(true);
      expect(touch.handled(at(200, 300, 900))).toBe(false);
   });
});
