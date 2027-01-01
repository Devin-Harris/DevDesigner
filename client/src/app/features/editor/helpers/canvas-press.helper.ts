/**
 * The drawing itself, and the cover around a slide in focus mode. Whatever lies over them (panels,
 * toolbars, a running presentation) has its own presses.
 */
const DRAWING = '.world, .focus-dim, .drag-shield, .smart-guides, .marquee, .laser-capture';

/** Whether a press landed on the drawing, not on something over it. */
export function onDrawing(event: Event, canvas: HTMLElement): boolean {
   return event.target === canvas || (event.target instanceof Element && !!event.target.closest(DRAWING));
}

/**
 * While Space is held, `beginPan` gets the presses on the drawing before anything under them does:
 * a drag that starts on an item moves the view, not the item. Returns the teardown.
 */
export function followSpacePan(
   canvas: HTMLElement,
   keys: { spaceDown: boolean },
   beginPan: (event: PointerEvent) => boolean
): () => void {
   const down = (event: PointerEvent): void => {
      if (keys.spaceDown && onDrawing(event, canvas) && beginPan(event)) event.stopPropagation();
   };
   // The release of a Space held while leaving the window never arrives.
   const release = (): void => void (keys.spaceDown = false);
   canvas.addEventListener('pointerdown', down, { capture: true });
   window.addEventListener('blur', release);
   return () => {
      canvas.removeEventListener('pointerdown', down, { capture: true });
      window.removeEventListener('blur', release);
   };
}
