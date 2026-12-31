import type { RenderedSlide, SlideDrawing } from '../models/rendered-slide.model';
import { SlideShow } from './slide-show';

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

function drawing(size: number, order: number[]): SlideDrawing {
   const slide = (at: number, pending: boolean): RenderedSlide =>
      ({ id: `s${at}`, pending, svg: pending ? '' : `<svg id="${at}"/>` }) as unknown as RenderedSlide;
   return {
      size,
      loadPictures: () => Promise.resolve(),
      pending: (at) => slide(at, true),
      slide: (at) => {
         order.push(at);
         return at === 9 ? Promise.reject(new Error('broken')) : Promise.resolve(slide(at, false));
      },
   };
}

describe('SlideShow', () => {
   it('draws only what is asked for, once', async () => {
      const order: number[] = [];
      const show = new SlideShow(drawing(4, order), () => undefined);
      await Promise.all([show.ready(2), show.ready(2)]);
      await show.ready(2);
      expect(order).toEqual([2]);
      expect(show.slides().map((s) => !!s.pending)).toEqual([true, true, false, true]);
   });

   it('fills in the rest nearest first, ahead before behind', async () => {
      const order: number[] = [];
      const show = new SlideShow(drawing(5, order), (work) => setTimeout(work));
      await show.ready(2);
      show.fillFrom(2);
      for (let i = 0; i < 10; i += 1) await flush();
      expect(order).toEqual([2, 3, 1, 4, 0]);
      expect(show.slides().some((s) => s.pending)).toBe(false);
   });

   it('waits while a transition plays and stops when the show ends', async () => {
      const order: number[] = [];
      const show = new SlideShow(drawing(3, order), (work) => setTimeout(work));
      show.hold(true);
      show.fillFrom(0);
      await flush();
      expect(order).toEqual([]);
      show.hold(false);
      await flush();
      show.stop();
      for (let i = 0; i < 5; i += 1) await flush();
      expect(order).toEqual([0]);
   });

   it('goes on past a slide that cannot be drawn', async () => {
      const order: number[] = [];
      const show = new SlideShow(drawing(11, order), (work) => setTimeout(work));
      show.fillFrom(8);
      for (let i = 0; i < 30; i += 1) await flush();
      expect(new Set(order).size).toBe(11);
      expect(order.length).toBe(11);
   });
});
