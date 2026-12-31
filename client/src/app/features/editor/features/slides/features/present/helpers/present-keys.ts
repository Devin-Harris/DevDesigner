/** What a key does while presenting. */
export type PresentCommand =
   | 'next'
   | 'prev'
   | 'first'
   | 'last'
   | 'notes'
   | 'laser'
   | 'grid'
   | 'black'
   | 'white'
   | 'presenter'
   | 'fullscreen'
   | 'exit';

const KEYS: Readonly<Record<string, PresentCommand>> = {
   ArrowRight: 'next',
   ArrowDown: 'next',
   PageDown: 'next',
   ' ': 'next',
   Enter: 'next',
   ArrowLeft: 'prev',
   ArrowUp: 'prev',
   PageUp: 'prev',
   Backspace: 'prev',
   Home: 'first',
   End: 'last',
   n: 'notes',
   k: 'laser',
   g: 'grid',
   b: 'black',
   '.': 'black',
   w: 'white',
   ',': 'white',
   p: 'presenter',
   f: 'fullscreen',
   Escape: 'exit',
};

/** The command for a pressed key (letters work in either case), or null. */
export function presentCommand(key: string): PresentCommand | null {
   return KEYS[key] ?? KEYS[key.toLowerCase()] ?? null;
}

/** A slide number being typed: what is typed so far, cleared after a pause. */
export class SlideNumber {
   private timer: ReturnType<typeof setTimeout> | null = null;

   constructor(
      private readonly show: (typed: string) => void,
      private readonly forgetAfter = 3000
   ) {}

   private typed = '';

   /** Takes a digit (and says so); anything else is not for us. */
   key(key: string): boolean {
      if (!/^\d$/.test(key) || (key === '0' && !this.typed)) return false;
      this.set((this.typed + key).slice(-4));
      return true;
   }

   /** The number typed so far, forgetting it; null when there is none. */
   take(): number | null {
      const n = this.typed ? Number(this.typed) : null;
      this.set('');
      return n;
   }

   private set(typed: string): void {
      if (this.timer) clearTimeout(this.timer);
      this.timer = typed ? setTimeout(() => this.set(''), this.forgetAfter) : null;
      if (typed === this.typed) return;
      this.typed = typed;
      this.show(typed);
   }
}
