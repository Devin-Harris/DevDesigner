import { TestBed } from '@angular/core/testing';
import { EmbedFrameComponent } from './embed-frame.component';

/** Security round 2, CL-3: other people's live frames load only on request. */
describe('EmbedFrameComponent', () => {
   const realFetch = globalThis.fetch;
   let fetchMock: jest.Mock;

   beforeEach(() => {
      fetchMock = jest.fn(() => new Promise(() => undefined));
      globalThis.fetch = fetchMock as unknown as typeof fetch;
   });
   afterEach(() => {
      globalThis.fetch = realFetch;
   });

   function render(url: string, askFirst: boolean) {
      const fixture = TestBed.createComponent(EmbedFrameComponent);
      fixture.componentRef.setInput('url', url);
      fixture.componentRef.setInput('askFirst', askFirst);
      fixture.detectChanges();
      return fixture;
   }

   it("loads the owner's own frame at once, with the trimmed sandbox", () => {
      const el = render('https://example.com/app', false).nativeElement as HTMLElement;
      const frame = el.querySelector('iframe')!;
      expect(frame).not.toBeNull();
      expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms allow-popups allow-same-origin');
      expect(frame.getAttribute('allow')).not.toContain('clipboard-read');
      expect(el.querySelector('.host-label')).toBeNull();
   });

   it("requests nothing from someone else's address until the viewer clicks Load", () => {
      const fixture = render('http://192.168.1.20:8080/', true);
      const el = fixture.nativeElement as HTMLElement;
      expect(el.querySelector('iframe')).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(el.textContent).toContain('192.168.1.20:8080');
      expect(el.querySelector('.warn')).not.toBeNull();

      (el.querySelector('.gate button') as HTMLButtonElement).click();
      fixture.detectChanges();
      expect(el.querySelector('iframe')).not.toBeNull();
      expect(el.querySelector('.host-label')?.textContent).toContain('192.168.1.20:8080');
   });

   it('asks again when the address changes', () => {
      const fixture = render('https://a.example/', true);
      const el = fixture.nativeElement as HTMLElement;
      (el.querySelector('.gate button') as HTMLButtonElement).click();
      fixture.detectChanges();
      fixture.componentRef.setInput('url', 'https://b.example/');
      fixture.detectChanges();
      expect(el.querySelector('iframe')).toBeNull();
      expect(el.querySelector('.gate')).not.toBeNull();
   });
});
