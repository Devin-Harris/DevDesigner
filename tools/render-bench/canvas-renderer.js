// An Excalidraw-style renderer for the bench: one static <canvas>, redrawn on every
// viewport or scene change, drawing only items whose box meets the view.
// mode 'direct': draw each item's paths every frame.
// mode 'cached': draw each item once into its own bitmap at the current zoom bucket
//   (quarter-octave steps) and blit it; a move reuses the bitmap, a zoom bucket change
//   redraws it (as Excalidraw's element canvas cache does).
// mode 'snapshot': draw the view plus a margin once into one bitmap and blit it while
//   panning; while zooming, scale the old bitmap until the zoom has moved 1.5x from it;
//   a dragged item is left out of the snapshot and drawn on top each frame.

const TABLE_W = 240, HEAD_H = 36, ROW_H = 26;
const FONT = '"Segoe UI", system-ui, sans-serif';

function tableBox(t) {
  return { x: t.x, y: t.y, w: TABLE_W, h: HEAD_H + ROW_H * t.columns.length };
}

function itemBox(e) {
  if (e.points) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of e.points) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    return { x: e.x + x0 - 10, y: e.y + y0 - 10, w: x1 - x0 + 20, h: y1 - y0 + 20 };
  }
  return { x: e.x - 4, y: e.y - 4, w: e.width + 8, h: e.height + 8 };
}

function alpha(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}

/** Draw one item in world coordinates (ctx already transformed). */
function drawElement(ctx, e) {
  ctx.lineWidth = e.strokeWidth;
  ctx.strokeStyle = e.strokeColor;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  switch (e.type) {
    case 'rectangle':
    case 'ellipse':
    case 'diamond': {
      ctx.beginPath();
      if (e.type === 'rectangle') ctx.roundRect(e.x, e.y, e.width, e.height, Math.min(12, 0.15 * Math.min(e.width, e.height)));
      else if (e.type === 'ellipse') ctx.ellipse(e.x + e.width / 2, e.y + e.height / 2, e.width / 2, e.height / 2, 0, 0, Math.PI * 2);
      else {
        ctx.moveTo(e.x + e.width / 2, e.y); ctx.lineTo(e.x + e.width, e.y + e.height / 2);
        ctx.lineTo(e.x + e.width / 2, e.y + e.height); ctx.lineTo(e.x, e.y + e.height / 2); ctx.closePath();
      }
      if (e.backgroundColor) { ctx.fillStyle = alpha(e.backgroundColor, (e.fillOpacity ?? 100) / 100); ctx.fill(); }
      ctx.stroke();
      if (e.text) {
        ctx.fillStyle = '#1e1e1e';
        ctx.font = `${e.fontSize ?? 18}px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(e.text, e.x + e.width / 2, e.y + e.height / 2);
      }
      break;
    }
    case 'text': {
      ctx.fillStyle = e.strokeColor;
      ctx.font = `${e.fontSize ?? 20}px ${FONT}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      const lh = (e.fontSize ?? 20) * 1.25;
      e.text.split('\n').forEach((line, i) => ctx.fillText(line, e.x, e.y + i * lh));
      break;
    }
    case 'arrow': {
      const [a, b] = [e.points[0], e.points[e.points.length - 1]];
      ctx.beginPath();
      ctx.moveTo(e.x + a.x, e.y + a.y);
      ctx.lineTo(e.x + b.x, e.y + b.y);
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      for (const s of [-0.45, 0.45]) {
        ctx.moveTo(e.x + b.x, e.y + b.y);
        ctx.lineTo(e.x + b.x - 18 * Math.cos(ang + s), e.y + b.y - 18 * Math.sin(ang + s));
      }
      ctx.stroke();
      break;
    }
    case 'freedraw': {
      ctx.beginPath();
      e.points.forEach((p, i) => (i ? ctx.lineTo(e.x + p.x, e.y + p.y) : ctx.moveTo(e.x + p.x, e.y + p.y)));
      ctx.stroke();
      break;
    }
  }
}

function drawTable(ctx, t) {
  const b = tableBox(t);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(b.x, b.y, b.w, b.h, 8);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.clip();
  ctx.fillStyle = t.color ?? '#3e63dd';
  ctx.fillRect(b.x, b.y, b.w, HEAD_H);
  ctx.fillStyle = '#ffffff';
  ctx.font = `600 15px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(t.name, b.x + 12, b.y + HEAD_H / 2);
  ctx.font = `13px ${FONT}`;
  t.columns.forEach((c, i) => {
    const y = b.y + HEAD_H + i * ROW_H;
    if (i % 2) { ctx.fillStyle = '#f4f5f7'; ctx.fillRect(b.x, y, b.w, ROW_H); }
    ctx.fillStyle = '#1e1e1e';
    ctx.textAlign = 'left';
    ctx.fillText((c.isPrimaryKey ? '🔑 ' : '') + c.name, b.x + 12, y + ROW_H / 2);
    ctx.fillStyle = '#6b7280';
    ctx.textAlign = 'right';
    ctx.fillText(c.dataType.name + (c.dataType.length ? `(${c.dataType.length})` : ''), b.x + b.w - 12, y + ROW_H / 2);
  });
  ctx.restore();
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#d0d4dc';
  ctx.beginPath();
  ctx.roundRect(b.x, b.y, b.w, b.h, 8);
  ctx.stroke();
}

function drawItem(ctx, it) {
  if (it.kind === 'table') drawTable(ctx, it.model);
  else drawElement(ctx, it.model);
}

export class CanvasRenderer {
  constructor(canvas, mode = 'direct') {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.mode = mode;
    this.dpr = window.devicePixelRatio || 1;
    this.view = { x: 0, y: 0, zoom: 1 };
    this.cache = new Map();
    this.lastDrawn = 0;
  }

  resize(w, h) {
    this.w = w; this.h = h;
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
  }

  load(schema) {
    this.schema = schema;
    this.cache.clear();
    this.snap = null;
    this.dragId = null;
    this.items = [
      ...schema.tables.map((t) => ({ kind: 'table', id: t.id, model: t, box: tableBox(t) })),
      ...schema.elements.map((e) => ({ kind: 'el', id: e.id, model: e, box: itemBox(e) })),
    ];
    this.byId = new Map(this.items.map((it) => [it.id, it]));
    this.colRow = new Map();
    for (const t of schema.tables) t.columns.forEach((c, i) => this.colRow.set(c.id, { t, i }));
  }

  move(id, x, y) {
    const it = this.byId.get(id);
    if (!it) return;
    if (this.dragId !== id) { this.dragId = id; this.snap = null; }
    it.model = { ...it.model, x, y };
    it.box = it.kind === 'table' ? tableBox(it.model) : itemBox(it.model);
  }

  bitmapFor(it, scale) {
    let c = this.cache.get(it.id);
    if (c && c.scale === scale) return c;
    const b = it.box;
    const pw = Math.max(1, Math.ceil(b.w * scale)), ph = Math.max(1, Math.ceil(b.h * scale));
    const canvas = c?.canvas ?? document.createElement('canvas');
    canvas.width = pw; canvas.height = ph;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(scale, 0, 0, scale, -b.x * scale, -b.y * scale);
    drawItem(ctx, it);
    // The bitmap is drawn relative to the item's own origin, so a move keeps it.
    c = { canvas, scale, dx: b.x - it.model.x, dy: b.y - it.model.y, w: b.w, h: b.h };
    this.cache.set(it.id, c);
    return c;
  }

  render() {
    const { ctx, dpr } = this;
    const { x, y, zoom } = this.view;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#fbfbfc';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const vx0 = -x / zoom, vy0 = -y / zoom, vx1 = vx0 + this.w / zoom, vy1 = vy0 + this.h / zoom;
    if (this.mode === 'snapshot') {
      let s = this.snap;
      const inside = s && vx0 >= s.x0 && vy0 >= s.y0 && vx1 <= s.x1 && vy1 <= s.y1;
      const ratio = s ? zoom / s.zoom : 0;
      if (!s || !inside || ratio > 1.5 || ratio < 1 / 1.5) s = this.snap = this.snapshot(vx0, vy0, vx1, vy1, zoom);
      ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * x, dpr * y);
      ctx.drawImage(s.canvas, s.x0, s.y0, s.x1 - s.x0, s.y1 - s.y0);
      const d = this.dragId && this.byId.get(this.dragId);
      if (d) drawItem(ctx, d);
      return;
    }
    ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * x, dpr * y);
    this.drawScene(ctx, vx0, vy0, vx1, vy1, zoom, null);
  }

  /** The view plus half its size on each side, drawn once at this zoom. */
  snapshot(vx0, vy0, vx1, vy1, zoom) {
    const mw = (vx1 - vx0) * 0.5, mh = (vy1 - vy0) * 0.5;
    const s = { x0: vx0 - mw, y0: vy0 - mh, x1: vx1 + mw, y1: vy1 + mh, zoom };
    const scale = zoom * this.dpr;
    s.canvas = this.snapCanvas ??= document.createElement('canvas');
    s.canvas.width = Math.ceil((s.x1 - s.x0) * scale);
    s.canvas.height = Math.ceil((s.y1 - s.y0) * scale);
    const c = s.canvas.getContext('2d');
    c.setTransform(scale, 0, 0, scale, -s.x0 * scale, -s.y0 * scale);
    this.drawScene(c, s.x0, s.y0, s.x1, s.y1, zoom, this.dragId);
    return s;
  }

  drawScene(ctx, vx0, vy0, vx1, vy1, zoom, exclude) {
    const { dpr } = this;
    const visible = this.items.filter(({ id, box: b }) => id !== exclude && b.x <= vx1 && b.x + b.w >= vx0 && b.y <= vy1 && b.y + b.h >= vy0);
    // Relationship lines under the tables, as in the editor.
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#8b93a1';
    ctx.beginPath();
    for (const r of this.schema.relationships) {
      const s = this.colRow.get(r.sourceColumnId), t = this.colRow.get(r.targetColumnId);
      if (!s || !t) continue;
      const st = this.byId.get(s.t.id).model, tt = this.byId.get(t.t.id).model;
      const sx = st.x + TABLE_W, sy = st.y + HEAD_H + (s.i + 0.5) * ROW_H;
      const tx = tt.x, ty = tt.y + HEAD_H + (t.i + 0.5) * ROW_H;
      if (Math.max(sx, tx) < vx0 || Math.min(sx, tx) > vx1 || Math.max(sy, ty) < vy0 || Math.min(sy, ty) > vy1) continue;
      const mx = (sx + tx) / 2;
      ctx.moveTo(sx, sy); ctx.lineTo(mx, sy); ctx.lineTo(mx, ty); ctx.lineTo(tx, ty);
    }
    ctx.stroke();
    if (this.mode === 'cached' || this.mode === 'snapshot-cached') {
      const scale = Math.pow(2, Math.round(Math.log2(zoom * dpr) * 4) / 4);
      for (const it of visible) {
        const c = this.bitmapFor(it, scale);
        ctx.drawImage(c.canvas, it.model.x + c.dx, it.model.y + c.dy, c.w, c.h);
      }
    } else {
      for (const it of visible) drawItem(ctx, it);
    }
    this.lastDrawn = visible.length;
  }

  cacheBytes() {
    let n = this.snapCanvas ? this.snapCanvas.width * this.snapCanvas.height * 4 : 0;
    for (const c of this.cache.values()) n += c.canvas.width * c.canvas.height * 4;
    return n;
  }
}
