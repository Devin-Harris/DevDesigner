import { effectiveTransition, planAnimations, type CanvasElementModel } from '@devdesigner/shared';
import type { RenderedSlide } from '../models/rendered-slide.model';

/** Slides are named by their place in the sequence. */
export function frameName(frame: CanvasElementModel, at: number): string {
   return frame.slide ? `Slide ${at + 1}` : frame.text?.trim() || 'Untitled frame';
}

/** Everything about a rendered slide but its picture, for renders that only want that. */
export function pictureOnly(
   frame: CanvasElementModel,
   at: number
): Omit<RenderedSlide, 'width' | 'height' | 'svg' | 'background' | 'pageColor' | 'imageData'> {
   return {
      id: frame.id,
      name: frameName(frame, at),
      originX: frame.x,
      originY: frame.y,
      maxStep: 0,
      stepSvgs: [],
      mixSvgs: [''],
      hiddenByStep: [],
      plan: planAnimations([], new Set()),
      relationshipEnds: new Map(),
      notes: frame.slide?.notes ?? '',
      transition: effectiveTransition(frame.slide),
      items: [],
      relationships: [],
      sequences: { diagrams: [], lifelines: [], messages: [] },
      media: [],
      scrolls: [],
   };
}
