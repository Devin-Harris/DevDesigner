import { ANIMATION_PART_PATTERN, isAnimationPart } from '../slides/animations';
import { cleanCellStyle, gridTextError, parseGrid } from './index';

/** Security round 2, CL-6 / CL-7. */
describe('grid cell styles', () => {
  it('keeps only known keys with valid values', () => {
    expect(cleanCellStyle({ align: 'center', bold: true, fill: '#ff0000', color: 'blue', extra: 1 })).toEqual({
      align: 'center',
      bold: true,
      fill: '#ff0000',
      color: 'blue',
    });
    expect(cleanCellStyle({ fill: 'url(https://evil.example/x)', align: 'sideways' })).toBeNull();
  });

  it('drops bad styles when a grid is read', () => {
    const grid = parseGrid(
      JSON.stringify({
        cols: [100],
        rows: [30],
        cells: [['a']],
        styles: { '0,0': { fill: 'red;background:url(x)' }, '9,9': { bold: true } },
      }),
    );
    expect(grid.styles).toEqual({ '9,9': { bold: true } });
  });

  it('reports a grid whose stored colors the server must refuse', () => {
    expect(gridTextError(JSON.stringify({ styles: { '0,0': { color: 'expression(alert(1))' } } }))).toMatch(/0,0/);
    expect(gridTextError(JSON.stringify({ styles: { '0,0': { color: '#abc', fill: 'amber-soft' } } }))).toBeNull();
    expect(gridTextError('not json')).toBeNull();
  });
});

describe('animation parts', () => {
  it('accepts paragraphs, the diff and ids, nothing that could break a selector', () => {
    for (const ok of ['p0', 'p12', 'diff', '3f2a9c1e-1b2c-4d5e-8f90-1234567890ab']) expect(isAnimationPart(ok)).toBe(true);
    for (const bad of ['a"b', 'x\ny', 'p1] , *', '', 'a'.repeat(65)]) expect(isAnimationPart(bad)).toBe(false);
    expect(ANIMATION_PART_PATTERN.test('diff')).toBe(true);
  });
});
