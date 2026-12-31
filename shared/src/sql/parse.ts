// A forgiving SQL DDL reader: CREATE TABLE / INDEX / TYPE ... AS ENUM, ALTER TABLE ... ADD
// (column | key | FOREIGN KEY) and COMMENT ON from PostgreSQL, MySQL, SQLite or SQL Server
// dumps, turned into a DiagramSpec. It only needs to understand structure (tables, columns,
// keys, indexes, references), so anything else (data, views, CHECKs, storage options) is
// skipped and counted. Used by the app's Import SQL and by the MCP server.

import type { DiagramSpec, SpecColumn, SpecRelationship, SpecTable } from '../diagram-spec';

export interface ParsedSql {
  spec: Required<Pick<DiagramSpec, 'tables' | 'relationships'>>;
  /** Statements that do not describe tables (first words). */
  skipped: string[];
  warnings: string[];
}

type Tok = { t: 'word' | 'ident' | 'str' | 'num' | 'sym'; v: string };

/**
 * Take out what is not DDL and would confuse the reader, line by line: the rows of PostgreSQL's
 * COPY, MySQL routines between DELIMITER lines, function bodies ($$ ... $$). SQL Server's GO ends
 * a statement, and MySQL's \\' becomes the '' every dialect knows.
 */
function onlyStatements(sql: string): string {
  let src = sql;
  if (src.includes('\\') && /`|\bENGINE\s*=|\bAUTO_INCREMENT\b/i.test(src)) {
    src = src.replace(/\\([\s\S])/g, (_m, c: string) => (c === "'" ? "''" : c === '"' ? '' : c));
  }
  const kept: string[] = [];
  let until: ((line: string) => boolean) | null = null;
  for (const line of src.split('\n')) {
    if (until) {
      if (until(line)) until = null;
      continue;
    }
    if (/^\s*COPY\s.*\sFROM\s+stdin\b/i.test(line)) until = (l) => l.trimEnd() === '\\.' || l.trimEnd() === '.';
    else if (/^\s*DELIMITER\s+(?!;\s*$)\S/i.test(line)) until = (l) => /^\s*DELIMITER\s+;\s*$/i.test(l);
    else kept.push(/^\s*GO(\s+\d+)?\s*$/i.test(line) ? ';' : line);
  }
  const text = kept.join('\n');
  // $$ ... $$ and $tag$ ... $tag$
  const open = /\$[A-Za-z_]*\$/g;
  let out = '';
  let from = 0;
  for (let m = open.exec(text); m; m = open.exec(text)) {
    const close = text.indexOf(m[0], m.index + m[0].length);
    if (close < 0) break;
    out += `${text.slice(from, m.index)}''`;
    from = close + m[0].length;
    open.lastIndex = from;
  }
  return out + text.slice(from);
}

const isSpace = (c: string): boolean => /\s/.test(c);
const isDigit = (c: string | undefined): boolean => c !== undefined && c >= '0' && c <= '9';
const isWordStart = (c: string): boolean => /[A-Za-z_]/.test(c);
const isWordChar = (c: string | undefined): boolean => c !== undefined && /[A-Za-z0-9_$]/.test(c);

/**
 * Split into tokens; quoted identifiers ("x", `x`, [x]) keep their exact text.
 *
 * A linear scan (security round 2, DS-6): the regex this replaces rescanned to the end
 * of the input for every unterminated quote, bracket or comment, so `[[[[...` took
 * O(n^2) (about a minute at the 500k cap). A closer that is missing once is missing
 * for every later start, so each kind of closer is searched for at most once past the
 * last one found. The tokens are the same as the regex's (a spec fuzzes both).
 */
export function tokenizeSql(sql: string): Tok[] {
  const out: Tok[] = [];
  const n = sql.length;
  /** Closers with no occurrence at or after this index: never search past it again. */
  const missingFrom = new Map<string, number>();
  const find = (closer: string, from: number): number => {
    const missing = missingFrom.get(closer);
    if (missing !== undefined && from >= missing) return -1;
    const at = sql.indexOf(closer, from);
    if (at < 0) missingFrom.set(closer, Math.min(from, missing ?? from));
    return at;
  };
  /**
   * A quoted run where the quote is escaped by doubling it. Mirrors the regex
   * `q((?:[^q]|qq)*)q`: greedy over doubled quotes, and when no lone closing quote
   * follows, it backtracks to the first quote of the last doubled pair.
   */
  const quoted = (q: string, open: number): { text: string; end: number } | null => {
    let from = open + 1;
    let lastPair = -1;
    for (;;) {
      const at = find(q, from);
      if (at < 0) {
        if (lastPair < 0) return null;
        return { text: sql.slice(open + 1, lastPair), end: lastPair + 1 };
      }
      if (sql[at + 1] === q) {
        lastPair = at;
        from = at + 2;
        continue;
      }
      return { text: sql.slice(open + 1, at), end: at + 1 };
    }
  };

  let i = 0;
  while (i < n) {
    const c = sql[i];
    if (isSpace(c)) {
      i++;
      continue;
    }
    if (c === '-' && sql[i + 1] === '-') {
      const eol = sql.indexOf('\n', i);
      i = eol < 0 ? n : eol;
      continue;
    }
    if (c === '/' && sql[i + 1] === '*') {
      const close = find('*/', i + 2);
      if (close >= 0) {
        i = close + 2;
        continue;
      }
    } else if (c === '"' || c === '`' || c === "'") {
      const run = quoted(c, i);
      if (run) {
        const text = run.text.split(c + c).join(c);
        out.push({ t: c === "'" ? 'str' : 'ident', v: text });
        i = run.end;
        continue;
      }
    } else if (c === '[') {
      const close = find(']', i + 1);
      if (close >= 0) {
        out.push({ t: 'ident', v: sql.slice(i + 1, close) });
        i = close + 1;
        continue;
      }
    } else if (isDigit(c)) {
      let j = i + 1;
      while (isDigit(sql[j])) j++;
      if (sql[j] === '.' && isDigit(sql[j + 1])) {
        j += 2;
        while (isDigit(sql[j])) j++;
      }
      out.push({ t: 'num', v: sql.slice(i, j) });
      i = j;
      continue;
    } else if (isWordStart(c)) {
      let j = i + 1;
      while (isWordChar(sql[j])) j++;
      out.push({ t: 'word', v: sql.slice(i, j) });
      i = j;
      continue;
    } else if (c === ':' && sql[i + 1] === ':') {
      out.push({ t: 'sym', v: '::' });
      i += 2;
      continue;
    }
    // An unterminated opener, a punctuation mark or any other character: one symbol.
    out.push({ t: 'sym', v: c });
    i++;
  }
  return out;
}

const up = (t: Tok | undefined): string => (t && t.t === 'word' ? t.v.toUpperCase() : '');
const isName = (t: Tok | undefined): boolean => !!t && (t.t === 'word' || t.t === 'ident');

/** Split a token list on a symbol at paren depth 0. */
function splitTop(toks: Tok[], sym: string): Tok[][] {
  const parts: Tok[][] = [];
  let cur: Tok[] = [];
  let depth = 0;
  for (const tk of toks) {
    if (tk.t === 'sym' && tk.v === '(') depth += 1;
    if (tk.t === 'sym' && tk.v === ')') depth -= 1;
    if (depth === 0 && tk.t === 'sym' && tk.v === sym) {
      if (cur.length) parts.push(cur);
      cur = [];
    } else cur.push(tk);
  }
  if (cur.length) parts.push(cur);
  return parts;
}

/** Read a possibly schema-qualified name at `i`; returns the last part. */
function readName(toks: Tok[], i: number): { name: string; next: number } | null {
  if (!isName(toks[i])) return null;
  let name = toks[i].v;
  let j = i + 1;
  while (toks[j]?.t === 'sym' && toks[j].v === '.' && isName(toks[j + 1])) {
    name = toks[j + 1].v;
    j += 2;
  }
  return { name, next: j };
}

/** Index of the matching ')' for the '(' at `i`. */
function closeParen(toks: Tok[], i: number): number {
  let depth = 0;
  for (let j = i; j < toks.length; j += 1) {
    if (toks[j].t === 'sym' && toks[j].v === '(') depth += 1;
    if (toks[j].t === 'sym' && toks[j].v === ')') {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return toks.length - 1;
}

/** Names inside "( a, b )" starting at the '(' at `i`. */
function nameList(toks: Tok[], i: number): { names: string[]; next: number } {
  if (!(toks[i]?.t === 'sym' && toks[i].v === '(')) return { names: [], next: i };
  const end = closeParen(toks, i);
  const names = splitTop(toks.slice(i + 1, end), ',')
    .map((p) => p.find(isName)?.v)
    .filter((v): v is string => !!v);
  return { names, next: end + 1 };
}

/** Render tokens back to compact SQL text (for types and defaults). */
function text(toks: Tok[]): string {
  let s = '';
  for (const tk of toks) {
    const v = tk.t === 'str' ? `'${tk.v.replace(/'/g, "''")}'` : tk.v;
    const tight = tk.t === 'sym' && (tk.v === '(' || tk.v === ')' || tk.v === ',' || tk.v === '.' || tk.v === '::');
    const prevTight = s.endsWith('(') || s.endsWith('.') || s.endsWith('::') || s.endsWith(',');
    s += !s || tight || prevTight ? v : ` ${v}`;
  }
  return s;
}

const CONSTRAINT_WORDS = new Set([
  'NOT', 'NULL', 'PRIMARY', 'UNIQUE', 'DEFAULT', 'REFERENCES', 'CHECK', 'CONSTRAINT', 'AUTO_INCREMENT',
  'AUTOINCREMENT', 'IDENTITY', 'GENERATED', 'COMMENT', 'COLLATE', 'ON', 'CHARACTER', 'CHARSET', 'UNSIGNED',
]);

/** Types the app has under another name. The rest keep theirs. */
const TYPE_NAMES: Record<string, string> = {
  INTEGER: 'INT',
  INT4: 'INT',
  INT2: 'SMALLINT',
  INT8: 'BIGINT',
  NUMERIC: 'DECIMAL',
  DEC: 'DECIMAL',
  MONEY: 'DECIMAL(19,4)',
  SMALLMONEY: 'DECIMAL(10,4)',
  'DOUBLE PRECISION': 'DOUBLE',
  FLOAT8: 'DOUBLE',
  FLOAT4: 'FLOAT',
  REAL: 'FLOAT',
  BOOL: 'BOOLEAN',
  BIT: 'BOOLEAN',
  NVARCHAR: 'VARCHAR',
  VARCHAR2: 'VARCHAR',
  NCHAR: 'CHAR',
  CHARACTER: 'CHAR',
  BPCHAR: 'CHAR',
  NTEXT: 'TEXT',
  CLOB: 'TEXT',
  BYTEA: 'BLOB',
  IMAGE: 'BLOB',
  JSONB: 'JSON',
  UNIQUEIDENTIFIER: 'UUID',
  TIMESTAMPTZ: 'TIMESTAMP',
  DATETIMEOFFSET: 'TIMESTAMP',
  DATETIME2: 'DATETIME',
  SMALLDATETIME: 'DATETIME',
};
/** Their (n) is a display width or a fraction of a second, not a size. */
const NO_SIZE = /^(TINYINT|SMALLINT|MEDIUMINT|INT|BIGINT|BOOLEAN|DOUBLE|FLOAT|TIMESTAMP|DATETIME|TIME|JSON|UUID|TEXT|BLOB)$/;

/** Normalise a raw SQL type to what DevDesigner's parseDataType understands. */
function normalizeType(raw: string): { type: string; serial: boolean } {
  let t = raw.trim().replace(/\s+/g, ' ');
  const upper = t.toUpperCase();
  const serial = /^(SMALL|BIG)?SERIAL\d?$/.test(upper);
  if (serial) t = upper.startsWith('BIG') ? 'BIGINT' : upper.startsWith('SMALL') ? 'SMALLINT' : 'INT';
  t = t.replace(/^(NATIONAL )?(CHARACTER|CHAR) VARYING/i, 'VARCHAR');
  // MySQL's boolean, and types without a size limit.
  if (/^TINYINT ?\(1\)$/i.test(t)) t = 'BOOLEAN';
  if (/^N?VARCHAR ?\(MAX\)$/i.test(t)) t = 'TEXT';
  if (/^VARBINARY ?\(MAX\)$/i.test(t)) t = 'BLOB';
  // A timestamp says whether it has a zone in PostgreSQL; without one it is a DATETIME.
  if (/^TIMESTAMP( ?\(\d\))? WITHOUT TIME ZONE$/i.test(t)) t = 'DATETIME';
  t = t.replace(/ WITH(OUT)? TIME ZONE$/i, '');
  const m = /^([A-Za-z_][\w ]*?) ?(\(.*\))?$/s.exec(t);
  if (m) {
    const name = TYPE_NAMES[m[1].toUpperCase()] ?? m[1];
    const size = NO_SIZE.test(name.toUpperCase()) || name.endsWith(')') ? '' : (m[2] ?? '');
    t = name + size;
  }
  return { type: t || 'VARCHAR(255)', serial };
}

/** What the statements read so far have to say about each other. */
interface Context {
  fks: Fk[];
  /** ENUM types by lower-cased name: "ENUM('a','b')". */
  enums: Map<string, string>;
}

interface Fk {
  table: string;
  columns: string[];
  refTable: string;
  refColumns: string[];
  onDelete?: string;
  onUpdate?: string;
}

/** Parse "REFERENCES t (c) [ON DELETE x] [ON UPDATE y]" starting at the REFERENCES token. */
function readReferences(toks: Tok[], i: number): { refTable: string; refColumns: string[]; onDelete?: string; onUpdate?: string; next: number } | null {
  const n = readName(toks, i + 1);
  if (!n) return null;
  const list = nameList(toks, n.next);
  let j = list.next;
  let onDelete: string | undefined;
  let onUpdate: string | undefined;
  while (up(toks[j]) === 'ON' || up(toks[j]) === 'MATCH' || up(toks[j]) === 'DEFERRABLE' || up(toks[j]) === 'INITIALLY') {
    if (up(toks[j]) === 'ON') {
      const which = up(toks[j + 1]);
      let k = j + 2;
      const words: string[] = [];
      while (k < toks.length && ['CASCADE', 'RESTRICT', 'SET', 'NULL', 'DEFAULT', 'NO', 'ACTION'].includes(up(toks[k]))) {
        words.push(up(toks[k]));
        k += 1;
      }
      if (which === 'DELETE') onDelete = words.join(' ');
      if (which === 'UPDATE') onUpdate = words.join(' ');
      j = k;
    } else j += 2;
  }
  return { refTable: n.name, refColumns: list.names, onDelete, onUpdate, next: j };
}

/** A default as the app keeps it: without quotes, casts and the brackets SQL Server adds. */
function defaultValue(raw: string): string {
  let v = raw.trim();
  while (v.startsWith('(') && enclosed(v)) v = v.slice(1, -1).trim();
  v = v.replace(/^((?:'(?:[^']|'')*'|[^:']+))::.*$/s, '$1').replace(/^N\s*(?=')/, '');
  return v.replace(/^'(.*)'$/s, '$1').replace(/''/g, "'");
}

/** Whether the opening bracket at the start is closed by the last character. */
function enclosed(v: string): boolean {
  let depth = 0;
  for (let i = 0; i < v.length; i++) {
    if (v[i] === '(') depth++;
    else if (v[i] === ')' && --depth === 0) return i === v.length - 1;
  }
  return false;
}

/** One column definition inside CREATE TABLE / ALTER TABLE ADD COLUMN. */
function readColumn(def: Tok[], table: string, { fks, enums }: Context): SpecColumn | null {
  if (!isName(def[0])) return null;
  const col: SpecColumn = { name: def[0].v };
  let i = 1;
  const typeToks: Tok[] = [];
  // CHARACTER VARYING is a type, CHARACTER SET x comes after one.
  const ends = (k: number): boolean =>
    CONSTRAINT_WORDS.has(up(def[k])) && !(up(def[k]) === 'CHARACTER' && up(def[k + 1]) !== 'SET');
  while (i < def.length && !ends(i)) {
    if (def[i].t === 'sym' && def[i].v === '(') {
      const end = closeParen(def, i);
      typeToks.push(...def.slice(i, end + 1));
      i = end + 1;
    } else {
      typeToks.push(def[i]);
      i += 1;
    }
  }
  // A PostgreSQL enum type goes by its (possibly schema-qualified) name.
  const known = enums.get(typeToks.filter(isName).at(-1)?.v.toLowerCase() ?? '');
  const { type, serial } = known ? { type: known, serial: false } : normalizeType(text(typeToks));
  col.type = type;
  if (serial) col.autoIncrement = true;
  while (i < def.length) {
    const w = up(def[i]);
    if (w === 'NOT' && up(def[i + 1]) === 'NULL') {
      col.nullable = false;
      i += 2;
    } else if (w === 'NULL') {
      col.nullable = true;
      i += 1;
    } else if (w === 'UNSIGNED') {
      // Kept on the type string; buildSpec turns it into the column's isUnsigned flag.
      col.type = `${col.type} UNSIGNED`;
      i += 1;
    } else if (w === 'PRIMARY') {
      col.primaryKey = true;
      i += 2;
    } else if (w === 'UNIQUE') {
      col.unique = true;
      i += 1;
    } else if (w === 'AUTO_INCREMENT' || w === 'AUTOINCREMENT') {
      col.autoIncrement = true;
      i += 1;
    } else if (w === 'IDENTITY') {
      col.autoIncrement = true;
      i += 1;
      if (def[i]?.t === 'sym' && def[i].v === '(') i = closeParen(def, i) + 1;
    } else if (w === 'GENERATED') {
      // GENERATED { ALWAYS | BY DEFAULT } AS IDENTITY [(...)] | AS (expr) STORED
      let j = i + 1;
      while (j < def.length && up(def[j]) !== 'AS') j += 1;
      if (up(def[j + 1]) === 'IDENTITY') col.autoIncrement = true;
      j += 2;
      if (def[j]?.t === 'sym' && def[j].v === '(') j = closeParen(def, j) + 1;
      i = j;
    } else if (w === 'DEFAULT') {
      let j = i + 1;
      const start = j;
      if (def[j]?.t === 'sym' && def[j].v === '(') j = closeParen(def, j) + 1;
      else {
        j += 1;
        // function call / cast: now(), 'x'::text, nextval('seq')
        while (j < def.length && ((def[j].t === 'sym' && (def[j].v === '(' || def[j].v === '::')) || def[j - 1]?.v === '::')) {
          j = def[j].t === 'sym' && def[j].v === '(' ? closeParen(def, j) + 1 : j + 1;
        }
      }
      const value = text(def.slice(start, j));
      if (/^nextval\(/i.test(value)) col.autoIncrement = true;
      else if (value.toUpperCase() !== 'NULL') col.default = defaultValue(value);
      i = j;
    } else if (w === 'REFERENCES') {
      const r = readReferences(def, i);
      if (!r) break;
      fks.push({ table, columns: [col.name], refTable: r.refTable, refColumns: r.refColumns, onDelete: r.onDelete, onUpdate: r.onUpdate });
      i = r.next;
    } else if (w === 'COMMENT' && def[i + 1]?.t === 'str') {
      col.note = def[i + 1].v;
      i += 2;
    } else if (w === 'CHECK') {
      i = def[i + 1]?.t === 'sym' ? closeParen(def, i + 1) + 1 : i + 1;
    } else i += 1;
  }
  if (col.primaryKey) delete col.nullable;
  return col;
}

/** A table-level constraint (PRIMARY KEY / UNIQUE / FOREIGN KEY ...); false when `def` is not one. */
function readTableConstraint(def: Tok[], table: SpecTable, { fks }: Context): boolean {
  let i = 0;
  const constraint = up(def[0]) === 'CONSTRAINT' && isName(def[1]) ? def[1].v : undefined;
  if (up(def[0]) === 'CONSTRAINT') i = 2;
  /** The bracketed column list, past words such as KEY, a name, or CLUSTERED. */
  const list = (from: number): number => def.findIndex((tk, k) => k >= from && tk.t === 'sym' && tk.v === '(');
  const w = up(def[i]);
  if (w === 'PRIMARY' && up(def[i + 1]) === 'KEY') {
    for (const n of nameList(def, list(i + 2)).names) {
      const c = table.columns.find((x) => x.name.toLowerCase() === n.toLowerCase());
      if (c) {
        c.primaryKey = true;
        delete c.nullable;
      }
    }
    return true;
  }
  if (w === 'UNIQUE') {
    // UNIQUE [KEY | INDEX] [name] (cols)
    const open = list(i + 1);
    const names = open >= 0 ? nameList(def, open).names : [];
    if (names.length === 1) {
      const c = table.columns.find((x) => x.name.toLowerCase() === names[0].toLowerCase());
      if (c) c.unique = true;
    } else addIndex(table, indexName(def, i + 1, open) ?? constraint, names, true);
    return true;
  }
  if (w === 'KEY' || w === 'INDEX') {
    // MySQL: KEY name (cols)
    const open = list(i + 1);
    if (open >= 0) addIndex(table, indexName(def, i, open), nameList(def, open).names, false);
    return true;
  }
  if (w === 'DEFAULT') {
    // SQL Server: ADD [CONSTRAINT x] DEFAULT (value) FOR column
    const at = def.findIndex((tk) => up(tk) === 'FOR');
    const c = at < 0 ? undefined : table.columns.find((x) => x.name.toLowerCase() === def[at + 1]?.v.toLowerCase());
    if (c) c.default = defaultValue(text(def.slice(i + 1, at)));
    return true;
  }
  if (w === 'FOREIGN' && up(def[i + 1]) === 'KEY') {
    const own = nameList(def, list(i + 2));
    if (up(def[own.next]) === 'REFERENCES') {
      const r = readReferences(def, own.next);
      if (r) fks.push({ table: table.name, columns: own.names, refTable: r.refTable, refColumns: r.refColumns, onDelete: r.onDelete, onUpdate: r.onUpdate });
    }
    return true;
  }
  return ['CHECK', 'FULLTEXT', 'SPATIAL', 'EXCLUDE'].includes(w) || up(def[0]) === 'CONSTRAINT';
}

/** The name between KEY / INDEX and its column list, if there is one. */
function indexName(def: Tok[], from: number, open: number): string | undefined {
  return def.slice(from, open).find((tk) => isName(tk) && !['KEY', 'INDEX', 'USING', 'BTREE', 'HASH'].includes(up(tk)))?.v;
}

/** An index over columns the table has; one over expressions says nothing the app can show. */
function addIndex(table: SpecTable, name: string | undefined, columns: string[], unique: boolean): boolean {
  const own = columns.map((n) => table.columns.find((c) => c.name.toLowerCase() === n.toLowerCase())?.name);
  if (!own.length || own.some((c) => c === undefined)) return false;
  const list = (table.indexes ??= []);
  const called = name ?? `${unique ? 'uq' : 'idx'}_${table.name}_${own.join('_')}`;
  if (!list.some((x) => x.name === called)) list.push({ name: called, columns: own as string[], unique });
  return true;
}

type FindTable = (name: string) => SpecTable | undefined;

/** CREATE [UNIQUE] INDEX name ON table [USING method] (columns); `i` is at UNIQUE or INDEX. */
function readIndex(st: Tok[], i: number, tableNamed: FindTable): boolean {
  const on = st.findIndex((tk) => up(tk) === 'ON');
  const n = on < 0 ? null : readName(st, up(st[on + 1]) === 'ONLY' ? on + 2 : on + 1);
  const table = n ? tableNamed(n.name) : undefined;
  if (!n || !table) return false;
  const open = st.findIndex((tk, k) => k >= n.next && tk.t === 'sym' && tk.v === '(');
  if (open < 0) return false;
  const at = st.findIndex((tk) => up(tk) === 'INDEX') + 1;
  const words = ['CONCURRENTLY', 'IF', 'NOT', 'EXISTS'];
  const name = st.slice(at, on).filter((tk) => isName(tk) && !words.includes(up(tk))).at(-1)?.v;
  // An expression such as lower(email) is no column: a list of plain names has no inner brackets.
  const close = closeParen(st, open);
  if (st.slice(open + 1, close).some((tk) => tk.t === 'sym' && tk.v === '(')) return false;
  return addIndex(table, name, nameList(st, open).names, up(st[i]) === 'UNIQUE');
}

/** pg_dump sets defaults and identity afterwards: ALTER [COLUMN] c SET DEFAULT x | ADD GENERATED ... */
function readAlterColumn(action: Tok[], table: SpecTable): boolean {
  const at = up(action[1]) === 'COLUMN' ? 2 : 1;
  const col = table.columns.find((c) => c.name.toLowerCase() === action[at]?.v.toLowerCase());
  if (!col) return false;
  const what = up(action[at + 1]);
  if (what === 'ADD' && up(action[at + 2]) === 'GENERATED') {
    col.autoIncrement = true;
    return true;
  }
  if (what === 'SET' && up(action[at + 2]) === 'NOT') {
    col.nullable = false;
    return true;
  }
  if (what !== 'SET' || up(action[at + 2]) !== 'DEFAULT') return false;
  const value = text(action.slice(at + 3));
  if (/^nextval\(/i.test(value)) col.autoIncrement = true;
  else col.default = defaultValue(value);
  return true;
}

/** COMMENT ON TABLE t IS 'x' / COMMENT ON COLUMN t.c IS 'x' */
function readComment(st: Tok[], tableNamed: FindTable): boolean {
  const note = st.at(-1);
  const is = st.findIndex((tk) => up(tk) === 'IS');
  const names = st.slice(3, is).filter(isName);
  if (note?.t !== 'str' || !names.length) return false;
  if (up(st[2]) === 'TABLE') {
    const table = tableNamed(names.at(-1)?.v ?? '');
    if (table) table.note = note.v;
    return !!table;
  }
  if (up(st[2]) !== 'COLUMN' || names.length < 2) return false;
  const name = names.at(-1)?.v.toLowerCase();
  const col = tableNamed(names.at(-2)?.v ?? '')?.columns.find((c) => c.name.toLowerCase() === name);
  if (col) col.note = note.v;
  return !!col;
}

export function parseSqlDdl(sql: string): ParsedSql {
  const statements = splitTop(tokenizeSql(onlyStatements(sql)), ';');
  const tables: SpecTable[] = [];
  const fks: Fk[] = [];
  const ctx: Context = { fks, enums: new Map() };
  const skipped: string[] = [];
  const warnings: string[] = [];
  const tableNamed = (name: string): SpecTable | undefined =>
    tables.find((t) => t.name.toLowerCase() === name.toLowerCase());

  for (const st of statements) {
    const w0 = up(st[0]);
    if (w0 === 'CREATE') {
      let i = 1;
      while (['TEMPORARY', 'TEMP', 'UNLOGGED', 'GLOBAL', 'LOCAL', 'OR', 'REPLACE'].includes(up(st[i]))) i += 1;
      if (up(st[i]) === 'TYPE') {
        const n = readName(st, i + 1);
        const values = n && up(st[n.next + 1]) === 'ENUM' ? st.slice(n.next + 2).filter((tk) => tk.t === 'str') : [];
        if (n && values.length) ctx.enums.set(n.name.toLowerCase(), `ENUM(${text(values).replace(/' '/g, "','")})`);
        else skipped.push('CREATE TYPE');
        continue;
      }
      if (['UNIQUE', 'INDEX', 'CLUSTERED', 'NONCLUSTERED'].includes(up(st[i]))) {
        if (!readIndex(st, i, tableNamed)) skipped.push('CREATE INDEX');
        continue;
      }
      if (up(st[i]) !== 'TABLE') {
        skipped.push(`CREATE ${up(st[i]) || '?'}`);
        continue;
      }
      i += 1;
      if (up(st[i]) === 'IF') i += 3;
      const n = readName(st, i);
      if (!n || !(st[n.next]?.t === 'sym' && st[n.next].v === '(')) {
        skipped.push('CREATE TABLE (unreadable)');
        continue;
      }
      const end = closeParen(st, n.next);
      const table: SpecTable = { name: n.name, columns: [] };
      const defs = splitTop(st.slice(n.next + 1, end), ',');
      const constraints: Tok[][] = [];
      for (const def of defs) {
        const first = up(def[0]);
        if (['CONSTRAINT', 'PRIMARY', 'FOREIGN', 'UNIQUE', 'KEY', 'INDEX', 'CHECK', 'FULLTEXT', 'SPATIAL', 'EXCLUDE'].includes(first) && def[0].t === 'word') {
          constraints.push(def);
          continue;
        }
        const col = readColumn(def, table.name, ctx);
        if (col) table.columns.push(col);
      }
      for (const def of constraints) readTableConstraint(def, table, ctx);
      // Table comment (MySQL): ... ) COMMENT='x'
      const tail = st.slice(end + 1);
      const ci = tail.findIndex((tk) => up(tk) === 'COMMENT');
      if (ci >= 0) {
        const s = tail.slice(ci + 1).find((tk) => tk.t === 'str');
        if (s) table.note = s.v;
      }
      if (tableNamed(table.name)) warnings.push(`Table "${table.name}" is defined twice; the last definition wins.`);
      const at = tables.findIndex((t) => t.name.toLowerCase() === table.name.toLowerCase());
      if (at >= 0) tables.splice(at, 1, table);
      else tables.push(table);
    } else if (w0 === 'ALTER' && up(st[1]) === 'TABLE') {
      let i = 2;
      if (up(st[i]) === 'ONLY') i += 1;
      if (up(st[i]) === 'IF') i += 2;
      const n = readName(st, i);
      const table = n ? tableNamed(n.name) : undefined;
      if (!n || !table) {
        if (n) warnings.push(`ALTER TABLE ${n.name}: table not defined in this script; skipped.`);
        continue;
      }
      let body = st.slice(n.next);
      // SQL Server: ALTER TABLE t WITH CHECK ADD CONSTRAINT ...
      if (up(body[0]) === 'WITH') body = body.slice(2);
      for (const action of splitTop(body, ',')) {
        if (up(action[0]) === 'ALTER' && readAlterColumn(action, table)) continue;
        // Turning a constraint on or off changes nothing about the tables.
        if (['CHECK', 'NOCHECK', 'OWNER', 'ENABLE', 'DISABLE', 'REPLICA', 'ATTACH'].includes(up(action[0]))) continue;
        if (up(action[0]) !== 'ADD') {
          skipped.push(`ALTER TABLE ... ${up(action[0])}`);
          continue;
        }
        let rest = action.slice(1);
        if (up(rest[0]) === 'COLUMN') rest = rest.slice(1);
        if (up(rest[0]) === 'IF') rest = rest.slice(3);
        if (!readTableConstraint(rest, table, ctx)) {
          const col = readColumn(rest, table.name, ctx);
          if (col) table.columns.push(col);
        }
      }
    } else if (w0 === 'COMMENT' && up(st[1]) === 'ON' && readComment(st, tableNamed)) {
      continue;
    } else if (st.length) {
      skipped.push(up(st[0]) || st[0].v);
    }
  }

  // Foreign keys become relationships (single-column; composite keys pair column by column).
  const relationships: SpecRelationship[] = [];
  for (const fk of fks) {
    const ref = tableNamed(fk.refTable);
    const refCols = fk.refColumns.length ? fk.refColumns : (ref?.columns.filter((c) => c.primaryKey).map((c) => c.name) ?? []);
    fk.columns.forEach((c, k) => {
      const rc = refCols[k];
      if (!rc) {
        warnings.push(`${fk.table}.${c} references ${fk.refTable} without a column; skipped.`);
        return;
      }
      relationships.push({
        from: `${fk.refTable}.${rc}`,
        to: `${fk.table}.${c}`,
        type: 'ONE_TO_MANY',
        ...(fk.onDelete ? { onDelete: fk.onDelete } : {}),
        ...(fk.onUpdate ? { onUpdate: fk.onUpdate } : {}),
      });
    });
  }
  return { spec: { tables, relationships }, skipped, warnings };
}
