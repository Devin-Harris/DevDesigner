import type { Signal } from '@angular/core';

/** Corner or side used to resize a shape's bounding box. */
export type ResizeHandle = 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w';

/** What a drawn element needs from the layer holding it (`CanvasShapesComponent` provides itself). */
export abstract class ShapeLayer {
   abstract readonly interactive$: Signal<boolean>;
   abstract readonly editingId$: Signal<string | null>;
   /** Click-through: a tool is drawing or a link is being dragged. */
   abstract readonly passive$: Signal<boolean>;
   abstract onBody(id: string, event: PointerEvent): void;
   abstract onResize(id: string, handle: ResizeHandle, event: PointerEvent): void;
   abstract onRotate(id: string, event: PointerEvent): void;
   abstract onBend(id: string, event: PointerEvent, segment?: number): void;
   abstract onBendReset(id: string, event: MouseEvent): void;
   abstract onEndpoint(id: string, which: 'start' | 'end', event: PointerEvent): void;
}
