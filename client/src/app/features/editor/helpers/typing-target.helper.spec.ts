import { isTypingTarget } from './typing-target.helper';

describe('isTypingTarget', () => {
   const input = (type: string): HTMLInputElement => Object.assign(document.createElement('input'), { type });

   it('treats text fields as typing', () => {
      expect(isTypingTarget(input('text'))).toBe(true);
      expect(isTypingTarget(input('number'))).toBe(true);
      expect(isTypingTarget(document.createElement('textarea'))).toBe(true);
   });

   it('lets sliders and checkboxes pass shortcuts through', () => {
      expect(isTypingTarget(input('range'))).toBe(false);
      expect(isTypingTarget(input('checkbox'))).toBe(false);
      expect(isTypingTarget(document.createElement('button'))).toBe(false);
      expect(isTypingTarget(null)).toBe(false);
   });
});
