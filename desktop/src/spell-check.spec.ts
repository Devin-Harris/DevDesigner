import { spellCheckLanguages } from './spell-check';

const AVAILABLE = ['de', 'en-AU', 'en-GB', 'en-US', 'es', 'es-MX', 'fr', 'nb', 'pt-BR', 'pt-PT'];
const pick = (...preferred: string[]): string[] | null => spellCheckLanguages(preferred, AVAILABLE);

describe('spellCheckLanguages', () => {
  it("uses the computer's language, not the English the interface is in", () => {
    expect(pick('de-DE', 'en-US')).toEqual(['de']);
    expect(pick('es-MX')).toEqual(['es-MX']);
    expect(pick('pt-PT')).toEqual(['pt-PT']);
    expect(pick('pt')).toEqual(['pt-BR']);
    expect(pick('nb-NO')).toEqual(['nb']);
  });

  it('reads the way Linux writes a language', () => {
    expect(pick('fr_FR.UTF-8')).toEqual(['fr']);
    expect(pick('de_DE@euro')).toEqual(['de']);
  });

  it("keeps Electron's choice for English, no language, and on macOS", () => {
    expect(pick('en-GB', 'de-DE')).toBeNull();
    expect(pick('C.UTF-8')).toBeNull();
    expect(pick()).toBeNull();
    expect(spellCheckLanguages(['de-DE'], [])).toBeNull();
  });

  it('checks nothing when the language has no dictionary', () => {
    expect(pick('ja-JP', 'en-US')).toEqual([]);
  });
});
