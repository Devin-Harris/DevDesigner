import { TestBed } from '@angular/core/testing';
import { RealtimeService } from '../../../core/realtime/realtime.service';
import { ProjectStore } from '../state/project/project.store';
import { EditorViewportService } from './editor-viewport.service';
import { PointerGestureService } from './pointer-gesture.service';

describe('PointerGestureService.broadcastCursor (perf round 2, PN-17)', () => {
   beforeEach(() => jest.useFakeTimers());
   afterEach(() => jest.useRealTimers());

   function setup() {
      const realtime = { hasPeers: () => true, sendCursor: jest.fn() };
      TestBed.configureTestingModule({
         providers: [
            PointerGestureService,
            { provide: RealtimeService, useValue: realtime },
            { provide: ProjectStore, useValue: {} },
            { provide: EditorViewportService, useValue: { toWorld: (x: number, y: number) => ({ x, y }) } },
         ],
      });
      return { realtime, gestures: TestBed.inject(PointerGestureService) };
   }
   const at = (x: number, y: number) => ({ clientX: x, clientY: y }) as PointerEvent;

   it('skips sub-pixel moves', () => {
      const { realtime, gestures } = setup();
      gestures.broadcastCursor(at(10, 10));
      jest.advanceTimersByTime(100);
      gestures.broadcastCursor(at(10.4, 10.3));
      jest.advanceTimersByTime(100);
      expect(realtime.sendCursor).toHaveBeenCalledTimes(1);
   });

   it('sends where the cursor stopped at the end of a throttle window', () => {
      const { realtime, gestures } = setup();
      gestures.broadcastCursor(at(0, 0));
      gestures.broadcastCursor(at(5, 5));
      gestures.broadcastCursor(at(9, 9));
      expect(realtime.sendCursor).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(40);
      expect(realtime.sendCursor).toHaveBeenCalledTimes(2);
      expect(realtime.sendCursor).toHaveBeenLastCalledWith(9, 9);
   });
});
