/**
 * hcl-lite: a small, tolerant reader for Terraform's HCL that understands blocks,
 * attributes and LITERAL values only — strings, numbers, booleans, null, lists, objects,
 * heredocs and `jsonencode(<literal>)`. Anything else (var.x, local.x, module.x, data.x,
 * resource references, function calls, conditionals, `${…}` / `%{…}` templates, for
 * expressions, splats) is UNKNOWN: Athena does not evaluate Terraform.
 *
 * Linear time: a single-pass tokenizer, and a parser that never backtracks more than one
 * expression (a failed literal attempt is re-skipped once). Unexpected input is skipped
 * to the end of the line, so a partly invalid file still yields its readable parts.
 */

export type HclValue =
  | { k: 'str'; v: string; line: number; col: number; endCol: number }
  | { k: 'num'; v: number; line: number }
  | { k: 'bool'; v: boolean; line: number }
  | { k: 'null'; line: number }
  | { k: 'list'; items: HclValue[]; line: number }
  | { k: 'obj'; entries: Map<string, HclValue>; line: number }
  /** jsonencode(<literal>) */
  | { k: 'json'; v: HclValue; line: number }
  | { k: 'unknown'; line: number };

export interface HclAttr {
  name: string;
  line: number;
  value: HclValue;
}

export interface HclBlock {
  type: string;
  labels: string[];
  line: number;
  attrs: Map<string, HclAttr>;
  blocks: HclBlock[];
}

type TokKind = 'ident' | 'str' | 'num' | 'punct' | 'nl' | 'eof';
interface Tok {
  t: TokKind;
  v: string;
  line: number;
  /** 0-based column of the token start on `line`. */
  col: number;
  /** 0-based column just past the token on `line` (strings: past the closing quote). */
  endCol: number;
  /** Strings: contains `${` or `%{` (a template, so UNKNOWN). */
  interp?: boolean;
}

const MAX_NESTING = 64;

export function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  let line = 1;
  let lineStart = 0;
  const n = src.length;
  const push = (t: TokKind, v: string, start: number, end: number, extra: Partial<Tok> = {}) =>
    toks.push({ t, v, line, col: start - lineStart, endCol: end - lineStart, ...extra });

  /** Scan a quoted string starting at the opening quote. Returns [endIndex, decoded, interp]. */
  const scanString = (from: number, depth: number): [number, string, boolean] => {
    let j = from + 1;
    let out = '';
    let interp = false;
    while (j < n) {
      const c = src[j]!;
      if (c === '"') return [j + 1, out, interp];
      if (c === '\n') return [j, out, interp]; // unterminated: stop at end of line
      if (c === '\\' && j + 1 < n) {
        const e = src[j + 1]!;
        out += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'r' ? '\r' : e;
        j += 2;
        continue;
      }
      if ((c === '$' || c === '%') && src[j + 1] === c && src[j + 2] === '{') {
        // `$${` / `%%{` are escapes for a literal `${` / `%{`.
        out += `${c}{`;
        j += 3;
        continue;
      }
      if ((c === '$' || c === '%') && src[j + 1] === '{') {
        interp = true;
        j = skipTemplate(j + 2, depth + 1);
        continue;
      }
      out += c;
      j++;
    }
    return [j, out, interp];
  };

  /** Skip a `${ … }` body (balanced braces, nested strings). Returns the index after `}`. */
  const skipTemplate = (from: number, depth: number): number => {
    let j = from;
    let level = 1;
    while (j < n && level > 0) {
      const c = src[j]!;
      if (c === '\n') break;
      if (c === '"' && depth < MAX_NESTING) {
        j = scanString(j, depth)[0];
        continue;
      }
      if (c === '{') level++;
      else if (c === '}') level--;
      j++;
    }
    return j;
  };

  while (i < n) {
    const c = src[i]!;
    if (c === '\n') {
      push('nl', '\n', i, i + 1);
      i++;
      line++;
      lineStart = i;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      i++;
      continue;
    }
    if (c === '#' || (c === '/' && src[i + 1] === '/')) {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') {
          line++;
          lineStart = i + 1;
        }
        i++;
      }
      i += 2;
      continue;
    }
    if (c === '"') {
      const [end, v, interp] = scanString(i, 0);
      push('str', v, i, end, { interp });
      i = end;
      continue;
    }
    if (c === '<' && src[i + 1] === '<') {
      const m = /^<<(-?)([A-Za-z_][A-Za-z0-9_]*)[ \t\r]*\n/.exec(src.slice(i, i + 140));
      if (m) {
        const word = m[2]!;
        const startLine = line;
        const startCol = i - lineStart;
        let j = i + m[0].length;
        line++;
        lineStart = j;
        const body: string[] = [];
        let closed = false;
        while (j < n) {
          let e = src.indexOf('\n', j);
          if (e < 0) e = n;
          const l = src.slice(j, e);
          if (l.trim() === word) {
            j = e;
            closed = true;
            break;
          }
          body.push(l.endsWith('\r') ? l.slice(0, -1) : l);
          j = e + 1;
          if (e < n) {
            line++;
            lineStart = j;
          }
        }
        const v = body.join('\n');
        toks.push({ t: 'str', v, line: startLine, col: startCol, endCol: startCol + m[0].length - 1, interp: /[$%]\{/.test(v.replace(/([$%])\1\{/g, '')) });
        i = closed ? j : n;
        continue;
      }
    }
    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < n && /[0-9]/.test(src[j]!)) j++;
      if (src[j] === '.' && /[0-9]/.test(src[j + 1] ?? '')) {
        j++;
        while (j < n && /[0-9]/.test(src[j]!)) j++;
      }
      if ((src[j] === 'e' || src[j] === 'E') && /[0-9+-]/.test(src[j + 1] ?? '')) {
        j += 2;
        while (j < n && /[0-9]/.test(src[j]!)) j++;
      }
      push('num', src.slice(i, j), i, j);
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_-]/.test(src[j]!)) j++;
      push('ident', src.slice(i, j), i, j);
      i = j;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '=>' || two === '&&' || two === '||') {
      push('punct', two, i, i + 2);
      i += 2;
      continue;
    }
    push('punct', c, i, i + 1);
    i++;
  }
  toks.push({ t: 'eof', v: '', line, col: i - lineStart, endCol: i - lineStart });
  return toks;
}

class Parser {
  private p = 0;
  constructor(private readonly toks: Tok[]) {}

  private get tok(): Tok {
    return this.toks[this.p]!;
  }
  private peek(k = 1): Tok {
    return this.toks[Math.min(this.p + k, this.toks.length - 1)]!;
  }
  private next(): Tok {
    const t = this.tok;
    if (t.t !== 'eof') this.p++;
    return t;
  }
  private is(v: string): boolean {
    return this.tok.t === 'punct' && this.tok.v === v;
  }
  private skipNl(): void {
    while (this.tok.t === 'nl') this.p++;
  }

  /** Body of the file (inBlock=false) or of a block, up to its closing brace. */
  body(inBlock: boolean, depth: number): { attrs: Map<string, HclAttr>; blocks: HclBlock[] } {
    const attrs = new Map<string, HclAttr>();
    const blocks: HclBlock[] = [];
    for (;;) {
      this.skipNl();
      const t = this.tok;
      if (t.t === 'eof') return { attrs, blocks };
      if (this.is('}')) {
        this.next();
        if (inBlock) return { attrs, blocks };
        continue; // stray `}` at top level
      }
      if (t.t !== 'ident') {
        this.skipLine();
        continue;
      }
      if (this.peek().t === 'punct' && (this.peek().v === '=' || this.peek().v === ':')) {
        this.next();
        this.next();
        attrs.set(t.v, { name: t.v, line: t.line, value: this.attrValue(depth) });
        continue;
      }
      // Block: ident labels* {
      const save = this.p;
      this.next();
      const labels: string[] = [];
      while (this.tok.t === 'str' || this.tok.t === 'ident') labels.push(this.next().v);
      if (this.is('{') && depth < MAX_NESTING) {
        this.next();
        const b = this.body(true, depth + 1);
        blocks.push({ type: t.v, labels, line: t.line, ...b });
        continue;
      }
      this.p = save;
      this.skipLine();
    }
  }

  /** Skip to the end of the current line (bracket-aware); stops before a closing `}` at depth 0. */
  private skipLine(): void {
    let depth = 0;
    for (;;) {
      const t = this.tok;
      if (t.t === 'eof') return;
      // A `}` at depth 0 closes the enclosing block: leave it for body().
      if (depth === 0 && (t.t === 'nl' || (t.t === 'punct' && t.v === '}'))) return;
      if (t.t === 'punct' && (t.v === '(' || t.v === '[' || t.v === '{')) depth++;
      else if (t.t === 'punct' && (t.v === ')' || t.v === ']' || t.v === '}')) depth = Math.max(0, depth - 1);
      this.next();
    }
  }

  /** The value of `name = …`: a literal followed by end of line, or UNKNOWN. */
  private attrValue(depth: number): HclValue {
    const start = this.p;
    const line = this.tok.line;
    const v = this.literal(depth);
    if (v && this.atAttrEnd()) return v;
    this.p = start;
    this.skipLine();
    return { k: 'unknown', line };
  }

  private atAttrEnd(): boolean {
    const t = this.tok;
    return t.t === 'nl' || t.t === 'eof' || (t.t === 'punct' && t.v === '}');
  }

  /** A literal value, or null (the position is then unspecified; callers rewind). */
  private literal(depth: number): HclValue | null {
    if (depth > MAX_NESTING) return null;
    const t = this.tok;
    if (t.t === 'str') {
      if (t.interp) return null;
      this.next();
      return { k: 'str', v: t.v, line: t.line, col: t.col, endCol: t.endCol };
    }
    if (t.t === 'num') {
      this.next();
      return { k: 'num', v: Number(t.v), line: t.line };
    }
    if (t.t === 'punct' && t.v === '-' && this.peek().t === 'num') {
      this.next();
      const num = this.next();
      return { k: 'num', v: -Number(num.v), line: t.line };
    }
    if (t.t === 'ident') {
      // A keyword literal only if not followed by `.`, `(` or `[` (then it's a reference or call).
      const after = this.peek();
      const plain = !(after.t === 'punct' && (after.v === '.' || after.v === '(' || after.v === '['));
      if (plain && (t.v === 'true' || t.v === 'false')) {
        this.next();
        return { k: 'bool', v: t.v === 'true', line: t.line };
      }
      if (plain && t.v === 'null') {
        this.next();
        return { k: 'null', line: t.line };
      }
      if (t.v === 'jsonencode' && after.t === 'punct' && after.v === '(') {
        this.next();
        this.next();
        this.skipNl();
        const inner = this.literal(depth + 1);
        this.skipNl();
        if (!inner || !this.is(')')) return null;
        this.next();
        return { k: 'json', v: inner, line: t.line };
      }
      return null;
    }
    if (t.t === 'punct' && t.v === '[') return this.list(depth);
    if (t.t === 'punct' && t.v === '{') return this.object(depth);
    return null;
  }

  /** `[a, b, …]`. Non-literal elements become UNKNOWN elements; a `for` expression fails the list. */
  private list(depth: number): HclValue | null {
    const open = this.next();
    const items: HclValue[] = [];
    for (;;) {
      this.skipNl();
      if (this.is(']')) {
        this.next();
        return { k: 'list', items, line: open.line };
      }
      if (this.tok.t === 'eof') return null;
      if (this.tok.t === 'ident' && this.tok.v === 'for') return null;
      const line = this.tok.line;
      const start = this.p;
      const v = this.literal(depth + 1);
      this.skipNl();
      if (v && (this.is(',') || this.is(']'))) items.push(v);
      else {
        this.p = start;
        if (!this.skipItem([',', ']'])) return null;
        items.push({ k: 'unknown', line });
      }
      this.skipNl();
      if (this.is(',')) this.next();
    }
  }

  /** `{ key = value, … }` (keys are identifiers or strings; `=` or `:`). */
  private object(depth: number): HclValue | null {
    const open = this.next();
    const entries = new Map<string, HclValue>();
    for (;;) {
      this.skipNl();
      if (this.is('}')) {
        this.next();
        return { k: 'obj', entries, line: open.line };
      }
      const key = this.tok;
      if (key.t === 'ident' && key.v === 'for') return null;
      if (!(key.t === 'ident' || (key.t === 'str' && !key.interp))) return null;
      this.next();
      if (!(this.is('=') || this.is(':'))) return null;
      this.next();
      const line = this.tok.line;
      const start = this.p;
      const v = this.literal(depth + 1);
      if (v && (this.tok.t === 'nl' || this.is(',') || this.is('}'))) entries.set(key.v, v);
      else {
        this.p = start;
        if (!this.skipItem([',', '}'], true)) return null;
        entries.set(key.v, { k: 'unknown', line });
      }
      if (this.is(',')) this.next();
    }
  }

  /** Skip one element up to a stop token at depth 0 (newline too, when `nlStops`). False at EOF. */
  private skipItem(stops: string[], nlStops = false): boolean {
    let depth = 0;
    for (;;) {
      const t = this.tok;
      if (t.t === 'eof') return false;
      if (depth === 0 && ((t.t === 'punct' && stops.includes(t.v)) || (nlStops && t.t === 'nl'))) return true;
      if (t.t === 'punct' && (t.v === '(' || t.v === '[' || t.v === '{')) depth++;
      else if (t.t === 'punct' && (t.v === ')' || t.v === ']' || t.v === '}')) {
        if (depth === 0) return false;
        depth--;
      }
      this.next();
    }
  }
}

/** Parse a Terraform file into top-level blocks (tolerant; never throws on bad input). */
export function parseHcl(src: string): HclBlock[] {
  const p = new Parser(tokenize(src));
  return p.body(false, 0).blocks;
}

// --- Helpers for checks ------------------------------------------------------------------------

export const isUnknown = (v: HclValue | undefined): boolean => v?.k === 'unknown';

/** A literal string, or undefined. */
export const hclStr = (v: HclValue | undefined): string | undefined => (v?.k === 'str' ? v.v : undefined);

/** A literal number (also numeric strings such as "22"), or undefined. */
export function hclNum(v: HclValue | undefined): number | undefined {
  if (v?.k === 'num') return v.v;
  if (v?.k === 'str' && /^-?\d+$/.test(v.v.trim())) return Number(v.v);
  return undefined;
}

export const hclBool = (v: HclValue | undefined): boolean | undefined => (v?.k === 'bool' ? v.v : v?.k === 'str' && (v.v === 'true' || v.v === 'false') ? v.v === 'true' : undefined);

/** Convert a literal to plain JS; UNKNOWN parts become the UNKNOWN symbol. */
export const UNKNOWN = Symbol('unknown');
export function toJs(v: HclValue): unknown {
  switch (v.k) {
    case 'str':
    case 'num':
    case 'bool':
      return v.v;
    case 'null':
      return null;
    case 'list':
      return v.items.map(toJs);
    case 'obj':
      return Object.fromEntries([...v.entries].map(([k, x]) => [k, toJs(x)]));
    case 'json':
      return toJs(v.v);
    case 'unknown':
      return UNKNOWN;
  }
}
