/**
 * The spell check dictionaries for the computer's language, or null to keep Electron's choice.
 *
 * Electron follows the language its own interface runs in. The installer ships only the English
 * interface texts (`electronLanguages` in electron-builder.yml), so everyone else would get the
 * English dictionary and see their own language underlined as misspelled.
 *
 * `preferred` is the computer's languages, best first; `available` the dictionaries Electron has.
 */
export function spellCheckLanguages(preferred: readonly string[], available: readonly string[]): string[] | null {
  // Linux may report "de_DE.UTF-8".
  const wanted = (preferred[0] ?? '').replace(/[.@].*$/, '').replace(/_/g, '-').toLowerCase();
  const base = wanted.split('-')[0];
  // "C" and "POSIX" are Linux's "no language set".
  if (!base || base === 'en' || base === 'c' || base === 'posix') return null;
  // macOS picks the language itself and lists none.
  if (!available.length) return null;
  const find = (match: (code: string) => boolean): string | undefined =>
    available.find((code) => match(code.toLowerCase()));
  const found =
    find((code) => code === wanted) ??
    find((code) => code === base) ??
    find((code) => code.startsWith(`${base}-`));
  // No dictionary for this language: check nothing rather than check it as English.
  return found ? [found] : [];
}
