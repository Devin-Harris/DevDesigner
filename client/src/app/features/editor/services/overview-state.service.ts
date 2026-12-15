import { Injectable, signal } from '@angular/core';

/**
 * What the canvas overview tells the canvas view (kept apart from OverviewService so the
 * canvas view can read it without depending on the overview, which reads the canvas view).
 */
@Injectable()
export class OverviewStateService {
   /**
    * While the overview's tiles cover the canvas: the items the DOM still draws (selected,
    * hovered, edited, moving, live frames, videos). Null when the DOM draws everything.
    */
   readonly domIds = signal<ReadonlySet<string> | null>(null);
}
