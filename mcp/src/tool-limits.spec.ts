import { tokenizeSql as tokenize } from '@devdesigner/shared';
import { MAX_PREVIEW_PIXELS, previewWidth } from './render';
import { MAX_PAIR_CHECKS, findOverlaps, forEachOverlappingPair, intersection, type LayoutItem } from './layout';

/** The regex tokenizer this replaced (kept here as the reference). */
function regexTokenize(sql: string): Array<{ t: string; v: string }> {
  const out: Array<{ t: string; v: string }> = [];
  const re =
    /\s+|--[^\n]*|\/\*[\s\S]*?\*\/|"((?:[^"]|"")*)"|`((?:[^`]|``)*)`|\[([^\]]*)\]|'((?:[^']|'')*)'|(\d+(?:\.\d+)?)|([A-Za-z_][A-Za-z0-9_$]*)|(::|[(),;.=+\-*/<>!%])|(\S)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql))) {
    if (m[1] !== undefined) out.push({ t: 'ident', v: m[1].replace(/""/g, '"') });
    else if (m[2] !== undefined) out.push({ t: 'ident', v: m[2].replace(/``/g, '`') });
    else if (m[3] !== undefined) out.push({ t: 'ident', v: m[3] });
    else if (m[4] !== undefined) out.push({ t: 'str', v: m[4].replace(/''/g, "'") });
    else if (m[5] !== undefined) out.push({ t: 'num', v: m[5] });
    else if (m[6] !== undefined) out.push({ t: 'word', v: m[6] });
    else if (m[7] !== undefined) out.push({ t: 'sym', v: m[7] });
    else if (m[8] !== undefined) out.push({ t: 'sym', v: m[8] });
  }
  return out;
}

describe('SQL tokenizer (security round 2, DS-6)', () => {
  it('gives the same tokens as the regex it replaced (fuzzed)', () => {
    const alphabet = ['"', '`', "'", '[', ']', '-', '/', '*', ':', '.', '1', '9', 'a', 'Z', '_', '$', ' ', '\n', '(', ')', ',', ';', '#', 'é'];
    let seed = 12345;
    const rand = (k: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % k;
    };
    for (let run = 0; run < 4000; run++) {
      let s = '';
      const len = 1 + rand(24);
      for (let i = 0; i < len; i++) s += alphabet[rand(alphabet.length)];
      expect({ s, toks: tokenize(s) }).toEqual({ s, toks: regexTokenize(s) });
    }
  });

  it('reads real DDL the same way', () => {
    const ddl = `CREATE TABLE "a""b" (id INT PRIMARY KEY, [na me] VARCHAR(20) DEFAULT 'x''y', \`c\` NUMERIC(10.5)); -- note
      /* block */ ALTER TABLE t ADD CONSTRAINT fk FOREIGN KEY (x) REFERENCES u(id); SELECT 1::int;`;
    expect(tokenize(ddl)).toEqual(regexTokenize(ddl));
  });

  it('stays linear on unterminated quotes, brackets and comments', () => {
    for (const unit of ['[', '"', '`', "'", '/*', '""', "''x"]) {
      const input = unit.repeat(Math.ceil(200_000 / unit.length));
      const start = performance.now();
      tokenize(input);
      expect(performance.now() - start).toBeLessThan(1500);
    }
  });
});


describe('render_preview size clamp (security round 2, DS-6)', () => {
  it('keeps the requested width for ordinary regions', () => {
    expect(previewWidth(1280, { w: 1600, h: 900 })).toBe(1280);
  });
  it('narrows a tall region so the picture stays under the pixel cap', () => {
    const w = previewWidth(2400, { w: 10, h: 400 });
    expect(w * (w * 40)).toBeLessThanOrEqual(MAX_PREVIEW_PIXELS);
    expect(w).toBeGreaterThan(0);
  });
});


describe('layout overlap sweep (security round 2, DS-6)', () => {
  let seed = 99;
  const rand = (k: number): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % k;
  };
  const rect = () => ({ x: rand(400) - 50, y: rand(400) - 50, w: rand(120), h: rand(120) });

  it('finds exactly the pairs the pairwise loop found', () => {
    for (let run = 0; run < 200; run++) {
      const rects = Array.from({ length: 1 + rand(40) }, rect);
      const brute: string[] = [];
      for (let i = 0; i < rects.length; i++)
        for (let j = i + 1; j < rects.length; j++) if (intersection(rects[i], rects[j])) brute.push(`${i}:${j}`);
      const swept: string[] = [];
      forEachOverlappingPair(rects, (i, j) => swept.push(`${i}:${j}`));
      expect(swept.sort()).toEqual(brute.sort());
    }
  });

  it('handles thousands of items quickly', () => {
    const items = Array.from({ length: 20_000 }, (_, i) => ({ key: `k${i}`, rect: { x: (i % 200) * 50, y: Math.floor(i / 200) * 50, w: 40, h: 40 } })) as unknown as LayoutItem[];
    const start = performance.now();
    expect(findOverlaps(items)).toHaveLength(0);
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

describe('overlap pass cap', () => {
  it('stops on a pile of identical items instead of comparing every pair', () => {
    const rects = Array.from({ length: 5000 }, () => ({ x: 0, y: 0, w: 10, h: 10 }));
    let pairs = 0;
    const complete = forEachOverlappingPair(rects, () => pairs++);
    expect(complete).toBe(false);
    // Every pair here overlaps, so each check is one visit: the pass stops at the cap
    // (counted, not timed: a wall-clock limit failed on slower CI runners).
    expect(pairs).toBe(MAX_PAIR_CHECKS);
    expect(MAX_PAIR_CHECKS).toBeLessThan((5000 * 4999) / 2);
  });
});
