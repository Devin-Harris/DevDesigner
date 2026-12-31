import { followSpacePan } from './canvas-press.helper';

describe('followSpacePan', () => {
   it('takes a press on an item while Space is held, and leaves panels alone', () => {
      const canvas = document.createElement('div');
      canvas.innerHTML = '<div class="world"><i></i></div><aside></aside>';
      const heard = jest.fn();
      canvas.querySelectorAll('i, aside').forEach((el) => el.addEventListener('pointerdown', heard));
      const press = (selector: string): void =>
         void canvas.querySelector(selector)?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      const keys = { spaceDown: false };
      const beginPan = jest.fn(() => true);
      const stop = followSpacePan(canvas, keys, beginPan);

      press('i');
      expect(heard).toHaveBeenCalledTimes(1);
      keys.spaceDown = true;
      press('i');
      expect(beginPan).toHaveBeenCalledTimes(1);
      expect(heard).toHaveBeenCalledTimes(1);
      press('aside');
      expect(beginPan).toHaveBeenCalledTimes(1);
      expect(heard).toHaveBeenCalledTimes(2);

      window.dispatchEvent(new Event('blur'));
      expect(keys.spaceDown).toBe(false);
      stop();
   });
});
