import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { ApiClientService } from '../../../core/http/api-client.service';
import { ElementImagesService } from './element-images.service';

describe('ElementImagesService.stillDataUrl', () => {
   beforeAll(() => {
      URL.createObjectURL ??= () => 'blob:test';
   });

   function setup() {
      const http = { get: jest.fn(() => of(new Blob(['png-bytes'], { type: 'image/png' }))) };
      TestBed.configureTestingModule({
         providers: [
            { provide: HttpClient, useValue: http },
            { provide: ApiClientService, useValue: {} },
         ],
      });
      return { http, images: TestBed.inject(ElementImagesService) };
   }

   it('encodes each file once and reuses the data URL afterwards (P1.12)', async () => {
      const { http, images } = setup();
      const read = jest.spyOn(FileReader.prototype, 'readAsDataURL');

      const first = await images.stillDataUrl('f1');
      const again = await Promise.all([images.stillDataUrl('f1'), images.stillDataUrl('f1')]);

      expect(first).toMatch(/^data:image\/png;base64,/);
      expect(again).toEqual([first, first]);
      expect(read).toHaveBeenCalledTimes(1);
      expect(http.get).toHaveBeenCalledTimes(1);
      read.mockRestore();
   });
});

describe('ElementImagesService fetch retry (perf round 2, PN-12)', () => {
   beforeAll(() => {
      URL.createObjectURL ??= () => 'blob:test';
   });
   beforeEach(() => jest.useFakeTimers());
   afterEach(() => jest.useRealTimers());

   it('asks again after a failed fetch, with backoff, and shows the file once it arrives', async () => {
      let fail = true;
      const http = {
         get: jest.fn(() =>
            fail ? throwError(() => new Error('offline')) : of(new Blob(['png'], { type: 'image/png' }))
         ),
      };
      TestBed.configureTestingModule({
         providers: [
            { provide: HttpClient, useValue: http },
            { provide: ApiClientService, useValue: {} },
         ],
      });
      const images = TestBed.inject(ElementImagesService);

      expect(images.url('f1')).toBeNull();
      await jest.advanceTimersByTimeAsync(0);
      expect(images.url('f1')).toBeNull();
      expect(http.get).toHaveBeenCalledTimes(1);

      fail = false;
      await jest.advanceTimersByTimeAsync(1000);
      expect(images.url('f1')).toBeNull(); // the retry starts here
      await jest.advanceTimersByTimeAsync(0);
      expect(http.get).toHaveBeenCalledTimes(2);
      expect(images.url('f1')).toBe(URL.createObjectURL(new Blob()));
   });

   it('gives up after a few tries', async () => {
      const http = { get: jest.fn(() => throwError(() => new Error('gone'))) };
      TestBed.configureTestingModule({
         providers: [
            { provide: HttpClient, useValue: http },
            { provide: ApiClientService, useValue: {} },
         ],
      });
      const images = TestBed.inject(ElementImagesService);
      for (let i = 0; i < 10; i++) {
         images.url('f1');
         await jest.advanceTimersByTimeAsync(60_000);
      }
      expect(http.get).toHaveBeenCalledTimes(5);
   });
});
