/** Inputs that take no text: keyboard shortcuts and pastes still belong to the canvas while they have focus. */
const NON_TEXT_INPUTS = new Set(['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file', 'image']);

/**
 * Whether a key or paste event's target is somewhere the user types (text fields,
 * textareas, selects, contenteditable). A slider or checkbox that kept focus after a
 * click is not: Ctrl+Z, Ctrl+V and tool keys must still reach the editor.
 */
export function isTypingTarget(target: EventTarget | null): boolean {
   const el = target as HTMLElement | null;
   if (!el) return false;
   const tag = el.tagName;
   if (tag === 'INPUT') return !NON_TEXT_INPUTS.has(((el as HTMLInputElement).type || 'text').toLowerCase());
   return tag === 'TEXTAREA' || tag === 'SELECT' || !!el.isContentEditable;
}
