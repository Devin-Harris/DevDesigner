/**
 * An id or animation part made safe for a quoted CSS attribute selector (security
 * round 2, CL-6): a newline or quote in a stored value used to throw a SyntaxError
 * from `querySelectorAll` and stop the whole deck from rendering.
 */
export function cssAttr(value: string): string {
   const css = (globalThis as { CSS?: { escape?: (v: string) => string } }).CSS;
   return css?.escape ? css.escape(value) : value.replace(/[^A-Za-z0-9_-]/g, '');
}
