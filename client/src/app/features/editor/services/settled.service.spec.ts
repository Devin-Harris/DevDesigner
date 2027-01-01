import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PointerGestureService } from './pointer-gesture.service';
import { SettledService } from './settled.service';

describe('SettledService', () => {
   it('holds its value during a drag and catches up afterwards', () => {
      const gesture = { movingItems: signal(false) };
      TestBed.configureTestingModule({
         providers: [SettledService, { provide: PointerGestureService, useValue: gesture }],
      });
      const rows = signal(1);
      let runs = 0;
      const doubled = TestBed.inject(SettledService).settled(() => {
         runs++;
         return rows() * 2;
      });
      expect(doubled()).toBe(2);
      gesture.movingItems.set(true);
      rows.set(2);
      rows.set(3);
      expect(doubled()).toBe(2);
      expect(runs).toBe(1);
      gesture.movingItems.set(false);
      expect(doubled()).toBe(6);
   });
});
