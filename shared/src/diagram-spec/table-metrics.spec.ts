import { estimateTableWidth, NAME_CHAR_W } from './table-metrics';

const column = (name: string, type: string, isUnique = false) => ({ name, dataType: { name: type }, isUnique });

describe('estimateTableWidth', () => {
  it('leaves room for the whole name next to a VARCHAR and its length box', () => {
    // Measured in the browser: everything but the name in such a row takes 283px.
    const width = estimateTableWidth('t', [column('a_rather_long_column_name', 'VARCHAR')]);
    expect(width).toBeGreaterThanOrEqual(283 + 25 * NAME_CHAR_W);
  });

  it('makes room for the second key glyph of a unique column', () => {
    const name = 'a_rather_long_column_name';
    expect(estimateTableWidth('t', [column(name, 'VARCHAR', true)])).toBeGreaterThan(
      estimateTableWidth('t', [column(name, 'VARCHAR')]),
    );
  });

  it('never gets narrower for a short type than it was', () => {
    expect(estimateTableWidth('t', [column('a_rather_long_column_name', 'DATE')])).toBeGreaterThanOrEqual(
      220 + 25 * NAME_CHAR_W,
    );
  });
});
