import { ElementRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { CanvasElementModel } from '@devdesigner/shared';
import { ProjectStore } from '../state/project/project.store';
import { EditorViewportService, type ViewportHost } from './editor-viewport.service';
import { FrameScrollService } from './frame-scroll.service';

describe('EditorViewportService', () => {
   const slide = {
      id: 's1',
      type: 'frame',
      x: 100,
      y: 100,
      width: 800,
      height: 400,
      slide: { presentation: 'Deck' },
   } as unknown as CanvasElementModel;
   const slideZoom = signal<Record<string, number>>({});
   const slidePan = signal<Record<string, { x: number; y: number }>>({});
   const viewport = signal({ x: 0, y: 0, zoom: 1 });
   const store = {
      viewport,
      slideZoom,
      slidePan,
      elements: signal([slide]),
      tables: signal([]),
      slideFrames: signal([slide]),
      shownByPresentation: signal(new Map([['Deck', 's1']])),
      setPointerSlide: jest.fn(),
      setViewport: jest.fn(),
      setSlideZoom: (name: string, scale: number, floor: number) =>
         slideZoom.set({ [name]: Math.min(1, Math.max(floor, scale)) }),
      setSlidePan: (name: string, pan: { x: number; y: number }) => slidePan.set({ [name]: pan }),
   };
   const frames = { frameAt: jest.fn((): string | null => null), scrollBy: jest.fn(), hover: jest.fn() };
   const host = {
      canvasRef: signal(new ElementRef(document.createElement('div'))),
      focusedDeck: signal<string | null>(null),
      focusScreen: signal('main'),
      presentation: signal<unknown>(null),
      slideViews: signal([]),
   };
   let service: EditorViewportService;

   const wheel = (init: WheelEventInit): void => {
      const event = new WheelEvent('wheel', { cancelable: true, ...init });
      service.onWheel(event);
      expect(event.defaultPrevented).toBe(true);
   };
   const onSlide = { clientX: 300, clientY: 300 };
   const beside = { clientX: 20, clientY: 20 };

   beforeEach(() => {
      jest.clearAllMocks();
      frames.frameAt.mockReturnValue(null);
      slideZoom.set({});
      slidePan.set({});
      host.focusedDeck.set('Deck');
      host.focusScreen.set('main');
      host.presentation.set(null);
      TestBed.configureTestingModule({
         providers: [
            EditorViewportService,
            { provide: ProjectStore, useValue: store },
            { provide: FrameScrollService, useValue: frames },
         ],
      });
      service = TestBed.inject(EditorViewportService);
      service.connect(host as unknown as ViewportHost);
   });

   describe('in focus mode', () => {
      afterEach(() => expect(store.setViewport).not.toHaveBeenCalled());

      it('zooms the slide with a plain mouse wheel, on the slide and beside it', () => {
         wheel({ deltaY: 100, ...onSlide });
         const once = slideZoom()['Deck'];
         expect(once).toBeLessThan(1);
         wheel({ deltaY: 100, ...beside });
         expect(slideZoom()['Deck']).toBeCloseTo(once * once);
         wheel({ deltaY: -100, ...beside });
         expect(slideZoom()['Deck']).toBeCloseTo(once);
      });

      it('moves around the slide with a trackpad, and with Shift and a mouse wheel', () => {
         wheel({ deltaX: 12, deltaY: 30, ...beside });
         expect(slidePan()['Deck']).toEqual({ x: 12, y: 30 });
         wheel({ deltaY: 100, shiftKey: true, ...onSlide });
         expect(slidePan()['Deck']).toEqual({ x: 112, y: 30 });
         expect(slideZoom()).toEqual({});
      });

      it('zooms and moves the slide by two fingers', () => {
         service.moveView({ x: 300, y: 300 }, { x: 320, y: 290 }, 0.5);
         expect(slideZoom()['Deck']).toBe(0.5);
         expect(slidePan()['Deck']).toEqual({ x: -40, y: 20 });
      });

      it('scrolls a scrollable frame on the slide, but not one hidden beside it', () => {
         frames.frameAt.mockReturnValue('f1');
         wheel({ deltaY: 100, ...onSlide });
         expect(frames.scrollBy).toHaveBeenCalledWith('f1', 0, 100);
         expect(slideZoom()).toEqual({});
         wheel({ deltaY: 100, ...beside });
         expect(frames.scrollBy).toHaveBeenCalledTimes(1);
         expect(slideZoom()['Deck']).toBeLessThan(1);
      });

      it('leaves the slide alone where something else covers it', () => {
         host.focusScreen.set('morph');
         wheel({ deltaY: 100, ...onSlide });
         host.focusScreen.set('main');
         host.presentation.set({});
         wheel({ deltaY: 100, ...onSlide });
         expect(slideZoom()).toEqual({});
      });
   });

   it('zooms the canvas outside focus mode, and a slide only with Ctrl', () => {
      host.focusedDeck.set(null);
      wheel({ deltaY: -100, ...onSlide });
      expect(store.setViewport).toHaveBeenCalledTimes(1);
      expect(slideZoom()).toEqual({});
      wheel({ deltaY: 100, ctrlKey: true, ...onSlide });
      expect(store.setViewport).toHaveBeenCalledTimes(1);
      expect(slideZoom()['Deck']).toBeLessThan(1);
   });
});
