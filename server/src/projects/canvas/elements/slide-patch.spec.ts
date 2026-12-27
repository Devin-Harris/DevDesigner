// Perf round 2, RP5.3 / PN-9: a slide frame update can carry only the keys it changes.
import { BadRequestException } from '@nestjs/common';
import { applyElementPatch, mergeSlidePatch } from './elements.service';
import type { ElementEntity } from './element.entity';
import type { UpdateElementDto } from './dto/update-element.dto';

const stored = JSON.stringify({ order: 3, presentation: 'Deck', notes: 'hi', hidden: true });

describe('slidePatch (RP5.3)', () => {
  it('changes only the keys it names, and null removes one', () => {
    expect(mergeSlidePatch(stored, { order: 7, hidden: null })).toEqual({ order: 7, presentation: 'Deck', notes: 'hi' });
  });

  it('checks the merged config like a full slide update', () => {
    expect(() => mergeSlidePatch(stored, { order: 'x' })).toThrow(BadRequestException);
    expect(() => mergeSlidePatch(stored, { evil: 1 })).toThrow(BadRequestException);
    // The patch cannot remove what a slide must have.
    expect(() => mergeSlidePatch(stored, { order: null })).toThrow(BadRequestException);
  });

  it('drops keys an older version stored, so the slide can still be changed', () => {
    const fade = { type: 'fade', duration: 300, easing: 'ease' };
    const old = JSON.stringify({ order: 3, stage: { left: 0 }, transition: { ...fade, gone: 1 } });
    expect(mergeSlidePatch(old, { notes: 'x' })).toEqual({ order: 3, notes: 'x', transition: fade });
    // A new key is still refused.
    expect(() => mergeSlidePatch(old, { stage: { left: 0 } })).toThrow(BadRequestException);
  });

  it('applies to slide frames only, and a full slide wins over a patch', () => {
    const frame = { type: 'frame', slideJson: stored } as ElementEntity;
    applyElementPatch(frame, { slidePatch: { notes: 'new' } } as UpdateElementDto);
    expect(JSON.parse(frame.slideJson!)).toEqual({ order: 3, presentation: 'Deck', notes: 'new', hidden: true });
    applyElementPatch(frame, { slide: { order: 1 }, slidePatch: { notes: 'x' } } as unknown as UpdateElementDto);
    expect(JSON.parse(frame.slideJson!)).toEqual({ order: 1 });
    const rect = { type: 'rectangle', slideJson: null } as ElementEntity;
    applyElementPatch(rect, { slidePatch: { order: 1 } } as UpdateElementDto);
    expect(rect.slideJson).toBeNull();
  });
});
