import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ProjectStore } from '../state/project/project.store';
import { EditorToolService } from './editor-tool.service';
import { EditorViewportService } from './editor-viewport.service';
import { FrameScrollService } from './frame-scroll.service';
import { TouchGesturesService } from './touch-gestures.service';

describe('TouchGesturesService', () => {
   const store = { canEdit: signal(true), viewport: signal({ x: 0, y: 0, zoom: 2 }), clearSelection: jest.fn() };
   const tools = { activeTool$: signal('select') };
   const viewport = {
      screenPoint: (x: number, y: number) => ({ x, y }),
      toWorld: (x: number, y: number) => ({ x, y }),
      canvasRect: () => ({ left: 0, top: 0 }),
      moveView: jest.fn(),
   };
   const frames = { frameAt: jest.fn((): string | null => null), scrollBy: jest.fn() };
   const letGo = jest.fn();
   let canvas: HTMLElement;
   let service: TouchGesturesService;
   let detach: () => void;

   const touch = (target: EventTarget, type: string, pointerId: number, clientX: number, clientY: number): Event => {
      const event = new Event(type, { bubbles: true });
      Object.assign(event, { pointerType: 'touch', pointerId, isPrimary: pointerId === 1, clientX, clientY });
      target.dispatchEvent(event);
      return event;
   };

   beforeEach(() => {
      jest.useFakeTimers();
      jest.clearAllMocks();
      store.canEdit.set(true);
      tools.activeTool$.set('select');
      frames.frameAt.mockReturnValue(null);
      TestBed.configureTestingModule({
         providers: [
            TouchGesturesService,
            { provide: ProjectStore, useValue: store },
            { provide: EditorToolService, useValue: tools },
            { provide: EditorViewportService, useValue: viewport },
            { provide: FrameScrollService, useValue: frames },
         ],
      });
      service = TestBed.inject(TouchGesturesService);
      canvas = document.body.appendChild(document.createElement('div'));
      // What the editor does with a press on empty canvas.
      canvas.addEventListener('pointerdown', (e) => void service.takes(e));
      detach = service.attach(canvas, letGo);
   });

   afterEach(() => {
      detach();
      canvas.remove();
      jest.useRealTimers();
   });

   it('zooms and moves by two fingers, and ends what the first one had begun', () => {
      tools.activeTool$.set('rectangle');
      touch(canvas, 'pointerdown', 1, 100, 100);
      expect(letGo).not.toHaveBeenCalled();
      touch(canvas, 'pointerdown', 2, 200, 100);
      expect(letGo).toHaveBeenCalledTimes(1);
      touch(window, 'pointermove', 1, 50, 110);
      touch(window, 'pointermove', 2, 250, 110);
      jest.advanceTimersByTime(20);
      // Both moves in one step: 100px apart became 200px, and the middle went down by 10px.
      expect(viewport.moveView).toHaveBeenCalledTimes(1);
      expect(viewport.moveView).toHaveBeenCalledWith({ x: 150, y: 100 }, { x: 150, y: 110 }, 2);
   });

   it('goes on with the finger that stays, from where it is', () => {
      touch(canvas, 'pointerdown', 1, 100, 100);
      touch(canvas, 'pointerdown', 2, 200, 100);
      touch(window, 'pointerup', 2, 200, 100);
      touch(window, 'pointermove', 1, 130, 100);
      jest.advanceTimersByTime(20);
      expect(viewport.moveView).toHaveBeenCalledTimes(1);
      expect(viewport.moveView).toHaveBeenCalledWith({ x: 100, y: 100 }, { x: 130, y: 100 }, 1);
   });

   it('clears the selection on a tap, not after moving the view', () => {
      touch(canvas, 'pointerdown', 1, 100, 100);
      touch(window, 'pointermove', 1, 160, 100);
      touch(window, 'pointerup', 1, 160, 100);
      expect(store.clearSelection).not.toHaveBeenCalled();
      touch(canvas, 'pointerdown', 1, 100, 100);
      touch(window, 'pointerup', 1, 100, 100);
      expect(store.clearSelection).toHaveBeenCalledTimes(1);
   });

   it('moves the view from any item in a project that can only be looked at', () => {
      const item = canvas.appendChild(document.createElement('div'));
      const pressed = jest.fn();
      item.addEventListener('pointerdown', pressed);
      store.canEdit.set(false);
      touch(item, 'pointerdown', 1, 0, 0);
      expect(pressed).not.toHaveBeenCalled();
      touch(window, 'pointermove', 1, 30, 0);
      touch(window, 'pointerup', 1, 30, 0);
      expect(viewport.moveView).toHaveBeenCalledWith({ x: 0, y: 0 }, { x: 30, y: 0 }, 1);

      const button = canvas.appendChild(document.createElement('button'));
      button.addEventListener('pointerdown', pressed);
      touch(button, 'pointerdown', 1, 0, 0);
      expect(pressed).toHaveBeenCalledTimes(1);
   });

   it('scrolls a frame that has more to show', () => {
      frames.frameAt.mockReturnValue('f1');
      touch(canvas, 'pointerdown', 1, 100, 100);
      touch(window, 'pointermove', 1, 100, 60);
      jest.advanceTimersByTime(20);
      expect(frames.scrollBy).toHaveBeenCalledWith('f1', -0, 20);
      expect(viewport.moveView).not.toHaveBeenCalled();
   });
});
