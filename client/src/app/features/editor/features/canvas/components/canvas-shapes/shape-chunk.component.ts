import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import type { ShapeView } from '../../../../models/shape-view.model';
import { SVG_OFFSET } from '../../../../shared/constants/canvas.constants';
import { ShapeItemComponent } from './shape-item.component';
import { ShapeLayer } from './shape-layer';

/**
 * A run of neighbouring elements in an `<svg>` of its own. The browser repaints a changed
 * `<svg>` as a whole and keeps the picture of the others, so while one element moves, only
 * the few dozen drawn with it are painted again.
 */
@Component({
   // Attribute selector: the host has to be a real <svg>, which is what gets cached.
   // eslint-disable-next-line @angular-eslint/component-selector
   selector: 'svg[ddShapeChunk]',
   changeDetection: ChangeDetectionStrategy.OnPush,
   imports: [ShapeItemComponent],
   template: `
      <svg:g [attr.transform]="origin">
         @for (s of shapes$(); track s.id) {
            <g ddShapeItem [view]="s"></g>
         }
      </svg:g>
   `,
   host: {
      width: '10000',
      height: '10000',
      '[style.left.px]': '-offset',
      '[style.top.px]': '-offset',
      '[class.passive]': 'layer.passive$()',
   },
   styles: `
      :host {
         position: absolute;
         overflow: visible;
         pointer-events: none;
      }
   `,
})
export class ShapeChunkComponent {
   protected readonly layer = inject(ShapeLayer);
   readonly shapes$ = input.required<readonly ShapeView[]>({ alias: 'shapes' });
   protected readonly offset = SVG_OFFSET;
   protected readonly origin = `translate(${SVG_OFFSET},${SVG_OFFSET})`;
}
