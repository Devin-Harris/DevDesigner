// Deterministic synthetic scenes for the render bench: the same SchemaModel for the
// real editor (loaded through the store) and for the canvas prototype.
export const CELL_W = 340;
export const CELL_H = 260;

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

const COLORS = ['#e5484d', '#f5a524', '#30a46c', '#0ea5e9', '#3e63dd', '#8e4ec6', '#d6409f', '#64748b'];
const WORDS = ['order', 'customer', 'invoice', 'payment', 'session', 'product', 'review', 'account', 'audit', 'shipment', 'catalog', 'ledger'];
const TYPES = [{ name: 'uuid' }, { name: 'varchar', length: 255 }, { name: 'int' }, { name: 'timestamp' }, { name: 'boolean' }, { name: 'text' }];

function uuid(r) {
  const h = () => Math.floor(r() * 16).toString(16);
  const part = (n) => Array.from({ length: n }, h).join('');
  return `${part(8)}-${part(4)}-4${part(3)}-a${part(3)}-${part(12)}`;
}

function base(r, id, type, x, y, w, h, z) {
  return {
    id, type, x, y, width: w, height: h, angle: 0,
    strokeColor: '#1e1e1e', fillStyle: 'none', strokeWidth: 2, strokeStyle: 'solid',
    opacity: 100, zIndex: z,
  };
}

/**
 * `n` items (elements + tables) on a grid of CELL_W x CELL_H cells. Mix: 15% tables
 * (5-8 columns, one relationship each to an earlier table), 35% labelled shapes,
 * 20% text, 20% arrows, 10% freehand strokes.
 */
export function makeScene(n, seed = 7) {
  const r = rng(seed);
  const cols = Math.ceil(Math.sqrt(n * 1.4));
  const elements = [];
  const tables = [];
  const relationships = [];
  for (let i = 0; i < n; i++) {
    const cx = (i % cols) * CELL_W + 20;
    const cy = Math.floor(i / cols) * CELL_H + 20;
    const id = uuid(r);
    const roll = r();
    const word = WORDS[Math.floor(r() * WORDS.length)];
    if (roll < 0.15) {
      const columns = Array.from({ length: 5 + Math.floor(r() * 4) }, (_, c) => ({
        id: uuid(r),
        name: c === 0 ? 'id' : `${WORDS[Math.floor(r() * WORDS.length)]}_${c}`,
        dataType: TYPES[c === 0 ? 0 : 1 + Math.floor(r() * (TYPES.length - 1))],
        isPrimaryKey: c === 0, isNullable: c > 2, isUnique: false, isAutoIncrement: false,
      }));
      const t = { id, name: `${word}_${i}`, columns, x: cx, y: cy, color: COLORS[i % COLORS.length] };
      if (tables.length) {
        const other = tables[Math.max(0, tables.length - 1 - Math.floor(r() * 3))];
        relationships.push({
          id: uuid(r), sourceColumnId: other.columns[0].id, targetColumnId: columns[1].id,
          type: 'ONE_TO_MANY', autoRoute: false, sourceSide: 'right', targetSide: 'left',
        });
      }
      tables.push(t);
    } else if (roll < 0.5) {
      const type = ['rectangle', 'ellipse', 'diamond'][Math.floor(r() * 3)];
      const e = base(r, id, type, cx, cy, 180 + r() * 100, 90 + r() * 80, i);
      e.backgroundColor = COLORS[i % COLORS.length];
      e.fillStyle = 'solid';
      e.fillOpacity = 25;
      e.text = `${word} ${i}`;
      e.fontSize = 18;
      elements.push(e);
    } else if (roll < 0.7) {
      const e = base(r, id, 'text', cx, cy, 240, 60, i);
      e.text = `The ${word} service\nhandles step ${i}`;
      e.fontSize = 20;
      e.strokeWidth = 1;
      elements.push(e);
    } else if (roll < 0.9) {
      const w = 120 + r() * 160, h = (r() - 0.5) * 160;
      const e = base(r, id, 'arrow', cx, cy + 80, Math.abs(w), Math.abs(h), i);
      e.points = [{ x: 0, y: 0 }, { x: w, y: h }];
      e.endArrowhead = 'arrow';
      elements.push(e);
    } else {
      const pts = [];
      let px = 0, py = 0;
      for (let k = 0; k < 40; k++) { px += 4 + r() * 6; py += (r() - 0.5) * 18; pts.push({ x: px, y: py }); }
      const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
      const e = base(r, id, 'freedraw', cx, cy + 100, Math.max(...xs), Math.max(...ys) - Math.min(...ys), i);
      e.points = pts;
      elements.push(e);
    }
  }
  const rows = Math.ceil(n / cols);
  return {
    schema: {
      tables, relationships, notes: [], elements,
      sequenceDiagrams: [], lifelines: [], sequenceMessages: [],
      viewport: { x: 0, y: 0, zoom: 1 }, home: null,
    },
    world: { w: cols * CELL_W, h: rows * CELL_H },
  };
}
