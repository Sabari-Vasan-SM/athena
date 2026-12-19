import type { SastLanguage } from '../rule.js';

/**
 * Mask comments and the contents of string literals so pattern rules don't match inside
 * them. The output has exactly the same length and line breaks as the input (masked
 * characters become spaces; string delimiters are kept), so positions stay valid.
 *
 * Hand-written single-pass scanners, linear in the input. They are best effort, not full
 * parsers: an ambiguous construct (a Ruby `/` that might be a regex, a `%` that might be a
 * percent literal) is resolved with a local heuristic, and an unterminated string or
 * comment simply runs to its natural end (end of line or end of file) without throwing.
 *
 * Interpolations stay visible so rules can see what flows into a string:
 * Python f-strings `{expr}`, PHP `$var` / `{$expr}` / `${expr}`, Ruby `#{expr}`.
 * Strings nested inside an interpolation are masked in turn.
 *
 * Go import paths are left visible (`import "crypto/md5"`), so rules can tell which
 * package an identifier refers to. Everything else in a Go string is masked.
 *
 * JavaScript and TypeScript are returned unchanged (their rules use an AST).
 */
export function maskSource(text: string, language: SastLanguage): string {
  switch (language) {
    case 'python':
      return maskPython(text);
    case 'go':
      return maskCLike(text, 'go');
    case 'java':
      return maskCLike(text, 'java');
    case 'php':
      return maskPhp(text);
    case 'ruby':
      return maskRuby(text);
    default:
      return text;
  }
}

/** Interpolations nested deeper than this are treated as plain string content. */
const MAX_DEPTH = 16;

/** Accumulates the output: unmasked slices of the input interleaved with blanked ranges. */
class Out {
  private readonly parts: string[] = [];
  private last = 0;
  constructor(private readonly text: string) {}

  /** Blank [a, b) (newlines kept). Ranges must be issued left to right. */
  mask(a: number, b: number): void {
    if (a < this.last) a = this.last;
    if (b > this.text.length) b = this.text.length;
    if (b <= a) return;
    this.parts.push(this.text.slice(this.last, a), this.text.slice(a, b).replace(/[^\r\n]/g, ' '));
    this.last = b;
  }

  private eolFrom = 0;
  private eolAt = -1;

  /** End of the line containing i (cached: scanners ask repeatedly within one line). */
  eol(i: number): number {
    if (i >= this.eolFrom && i <= this.eolAt) return this.eolAt;
    const e = this.text.indexOf('\n', i);
    this.eolFrom = i;
    this.eolAt = e < 0 ? this.text.length : e;
    return this.eolAt;
  }

  done(): string {
    this.parts.push(this.text.slice(this.last));
    return this.parts.join('');
  }
}

function isWord(c: string): boolean {
  if (c === '') return false;
  const k = c.charCodeAt(0);
  return (k >= 97 && k <= 122) || (k >= 65 && k <= 90) || (k >= 48 && k <= 57) || k === 95 || k >= 128;
}
const isSpace = (c: string): boolean => c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v';

function blockComment(o: Out, text: string, i: number, close: string, openLen: number): number {
  const e = text.indexOf(close, i + openLen);
  const end = e < 0 ? text.length : e + close.length;
  o.mask(i, end);
  return end;
}

// ---------------------------------------------------------------- Python

const PY_PREFIX = /^(?:[rRbBuUfFtT]|[rR][bBfFtT]|[bBfFtT][rR])$/;

function maskPython(text: string): string {
  const o = new Out(text);
  const n = text.length;

  /** Code from i. In an f-string expression (`untilBrace`), stops after the matching `}`. */
  function code(i: number, untilBrace: boolean, stopAtNewline: boolean, depth: number): number {
    let braces = 0;
    while (i < n) {
      const c = text.charAt(i);
      if (c === '\n' && stopAtNewline) return i;
      if (c === '#' && !untilBrace) {
        const e = o.eol(i);
        o.mask(i, e);
        i = e;
        continue;
      }
      if (c === '"' || c === "'") {
        i = str(i, '', depth);
        continue;
      }
      if (isWord(c)) {
        let j = i + 1;
        while (j < n && isWord(text.charAt(j))) j++;
        const q = text.charAt(j);
        if ((q === '"' || q === "'") && j - i <= 2 && PY_PREFIX.test(text.slice(i, j))) {
          i = str(j, text.slice(i, j), depth);
          continue;
        }
        i = j;
        continue;
      }
      if (untilBrace) {
        if (c === '{' || c === '[' || c === '(') braces++;
        else if (c === ']' || c === ')') braces = Math.max(0, braces - 1);
        else if (c === '}') {
          if (braces === 0) return i + 1;
          braces--;
        }
      }
      i++;
    }
    return n;
  }

  /** String whose opening quote is at q. Returns the index after the closing quote. */
  function str(q: number, prefix: string, depth: number): number {
    const quote = text.charAt(q);
    const triple = text.charAt(q + 1) === quote && text.charAt(q + 2) === quote;
    const dl = triple ? 3 : 1;
    const interpolates = /[fFtT]/.test(prefix) && depth < MAX_DEPTH;
    let i = q + dl;
    let seg = i;
    while (i < n) {
      const c = text.charAt(i);
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '\n' && !triple) break;
      if (c === quote && (!triple || (text.charAt(i + 1) === quote && text.charAt(i + 2) === quote))) {
        o.mask(seg, i);
        return i + dl;
      }
      if (interpolates && c === '{') {
        if (text.charAt(i + 1) === '{') {
          i += 2;
          continue;
        }
        o.mask(seg, i);
        i = code(i + 1, true, !triple, depth + 1);
        seg = i;
        continue;
      }
      i++;
    }
    const end = Math.min(i, n);
    o.mask(seg, end);
    return end;
  }

  code(0, false, false, 0);
  return o.done();
}

// ---------------------------------------------------------------- Go / Java

function maskCLike(text: string, lang: 'go' | 'java'): string {
  const o = new Out(text);
  const n = text.length;
  let i = 0;
  // Go: string literals inside `import "x"` / `import ( ... )` stay visible.
  let importBlock = false;
  let importNext = false;
  while (i < n) {
    const c = text.charAt(i);
    const d = text.charAt(i + 1);
    if (c === '/' && d === '/') {
      const e = o.eol(i);
      o.mask(i, e);
      i = e;
      continue;
    }
    if (c === '/' && d === '*') {
      i = blockComment(o, text, i, '*/', 2);
      continue;
    }
    if (lang === 'go' && isWord(c)) {
      let j = i + 1;
      while (j < n && isWord(text.charAt(j))) j++;
      if (text.slice(i, j) === 'import' && !isWord(text.charAt(i - 1))) {
        let k = j;
        while (k < n && isSpace(text.charAt(k))) k++;
        if (text.charAt(k) === '(') importBlock = true;
        else importNext = true;
      }
      i = j;
      continue;
    }
    if (lang === 'go' && importBlock && c === ')') importBlock = false;
    if (lang === 'go' && c === '\n') importNext = false;
    if (c === '"') {
      if (lang === 'java' && d === '"' && text.charAt(i + 2) === '"') {
        i = quoted(i + 3, '"""', true);
        continue;
      }
      if (lang === 'go' && (importBlock || importNext)) {
        const stop = o.eol(i);
        const k = text.slice(i + 1, stop).indexOf('"');
        i = k < 0 ? stop : i + 2 + k;
        importNext = false;
        continue;
      }
      i = quoted(i + 1, '"', false);
      continue;
    }
    if (c === "'") {
      i = quoted(i + 1, "'", false);
      continue;
    }
    if (c === '`' && lang === 'go') {
      const e = text.indexOf('`', i + 1);
      const end = e < 0 ? n : e;
      o.mask(i + 1, end);
      i = e < 0 ? n : e + 1;
      continue;
    }
    i++;
  }
  return o.done();

  /** Escaped string content from `start` up to the closing delimiter (or end of line unless multiline). */
  function quoted(start: number, close: string, multiline: boolean): number {
    let j = start;
    while (j < n) {
      const c = text.charAt(j);
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (c === '\n' && !multiline) break;
      if (text.startsWith(close, j)) {
        o.mask(start, j);
        return j + close.length;
      }
      j++;
    }
    const end = Math.min(j, n);
    o.mask(start, end);
    return end;
  }
}

// ---------------------------------------------------------------- PHP

function maskPhp(text: string): string {
  const o = new Out(text);
  const n = text.length;
  // Outside <?php … ?> is inline HTML: masked. A file without any `<?` is treated as code.
  let i = 0;
  const firstOpen = text.indexOf('<?');
  let html = firstOpen >= 0;

  while (i < n) {
    if (html) {
      const open = text.indexOf('<?', i);
      if (open < 0) {
        o.mask(i, n);
        return o.done();
      }
      o.mask(i, open);
      i = open + 2;
      if (text.startsWith('php', i) || text.startsWith('PHP', i)) i += 3;
      else if (text.charAt(i) === '=') i += 1;
      html = false;
      continue;
    }
    i = code(i, false, 0);
    if (i < n) html = true;
  }
  return o.done();

  /** Code from i. Returns at `?>` (index after it), or after the matching `}` when untilBrace. */
  function code(i: number, untilBrace: boolean, depth: number): number {
    let braces = 0;
    while (i < n) {
      const c = text.charAt(i);
      const d = text.charAt(i + 1);
      if (!untilBrace && c === '?' && d === '>') return i + 2;
      if ((c === '/' && d === '/') || (c === '#' && d !== '[')) {
        let e = o.eol(i);
        const close = text.slice(i, e).indexOf('?>');
        if (close >= 0) e = i + close;
        o.mask(i, e);
        i = e;
        continue;
      }
      if (c === '/' && d === '*') {
        i = blockComment(o, text, i, '*/', 2);
        continue;
      }
      if (c === "'") {
        i = single(i + 1);
        continue;
      }
      if (c === '"' || c === '`') {
        i = interp(i + 1, c, -1, depth);
        continue;
      }
      if (c === '<' && text.startsWith('<<<', i)) {
        const h = heredoc(i, depth);
        if (h > 0) {
          i = h;
          continue;
        }
      }
      if (c === '$' && isWord(d)) {
        i += 2;
        while (i < n && isWord(text.charAt(i))) i++;
        continue;
      }
      if (untilBrace) {
        if (c === '{') braces++;
        else if (c === '}') {
          if (braces === 0) return i + 1;
          braces--;
        }
      }
      i++;
    }
    return n;
  }

  function single(start: number): number {
    let j = start;
    while (j < n) {
      const c = text.charAt(j);
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (c === "'") {
        o.mask(start, j);
        return j + 1;
      }
      j++;
    }
    o.mask(start, n);
    return n;
  }

  /**
   * Double-quoted / backtick / heredoc content from `start`: literal text masked, `$var`
   * (with `->prop` / `[key]`), `{$…}` and `${…}` kept visible. Ends at `close`
   * (returns the index after it) or at `limit` when close is ''.
   */
  function interp(start: number, close: string, limit: number, depth: number): number {
    const stop = limit >= 0 ? limit : n;
    let j = start;
    let seg = j;
    while (j < stop) {
      const c = text.charAt(j);
      const d = text.charAt(j + 1);
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (close && c === close) {
        o.mask(seg, j);
        return j + 1;
      }
      if (depth < MAX_DEPTH && ((c === '{' && d === '$') || (c === '$' && d === '{'))) {
        o.mask(seg, j);
        j = code(j + (c === '$' ? 2 : 1), true, depth + 1);
        if (j > stop) j = stop;
        seg = j;
        continue;
      }
      if (c === '$' && /[A-Za-z_]/.test(d)) {
        o.mask(seg, j);
        j += 2;
        while (j < stop && isWord(text.charAt(j))) j++;
        if (text.startsWith('->', j) && /[A-Za-z_]/.test(text.charAt(j + 2))) {
          j += 3;
          while (j < stop && isWord(text.charAt(j))) j++;
        } else if (text.charAt(j) === '[') {
          const k = text.slice(j, Math.min(stop, j + 64)).indexOf(']');
          if (k > 0 && !text.slice(j, j + k).includes('\n')) j += k + 1;
        }
        seg = j;
        continue;
      }
      j++;
    }
    o.mask(seg, stop);
    return stop;
  }

  /** `<<<ID`, `<<<"ID"` (heredoc) or `<<<'ID'` (nowdoc). Returns 0 when it isn't one. */
  function heredoc(i: number, depth: number): number {
    const m = /^<<<[ \t]*(["']?)([A-Za-z_]\w*)\1[ \t]*\r?\n/.exec(text.slice(i, i + 80));
    if (!m) return 0;
    const id = m[2]!;
    const nowdoc = m[1] === "'";
    const bodyStart = i + m[0].length;
    // The closing identifier: first line whose first non-blank token is ID.
    let lineStart = bodyStart;
    let bodyEnd = n;
    let after = n;
    while (lineStart < n) {
      const e = o.eol(lineStart);
      let k = lineStart;
      while (k < e && isSpace(text.charAt(k))) k++;
      if (text.startsWith(id, k) && !isWord(text.charAt(k + id.length))) {
        bodyEnd = lineStart;
        after = k + id.length;
        break;
      }
      lineStart = e + 1;
    }
    if (nowdoc) o.mask(bodyStart, bodyEnd);
    else interp(bodyStart, '', bodyEnd, depth);
    return after;
  }
}

// ---------------------------------------------------------------- Ruby

const RB_PERCENT_PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '<': '>' };
/** After these, `/` starts a regex and `%(` a percent literal (otherwise: division / modulo). */
const RB_EXPR_START = new Set(['', '(', ',', '=', '[', '{', '|', '&', '!', '?', ':', ';', '+', '-', '*', '<', '>', '~', '\n']);
const RB_EXPR_KEYWORDS = new Set(['if', 'elsif', 'unless', 'when', 'while', 'until', 'and', 'or', 'not', 'return', 'then', 'puts', 'print', 'p']);

function maskRuby(text: string): string {
  const o = new Out(text);
  const n = text.length;
  type Pending = { id: string; indent: boolean; interp: boolean };
  let pending: Pending[] = [];

  code(0, false, 0);
  return o.done();

  function code(i: number, untilBrace: boolean, depth: number): number {
    let braces = 0;
    // Last significant token: a punctuation char, or a word.
    let prevChar = '';
    let prevWord = '';
    let lineStart = true;
    while (i < n) {
      const c = text.charAt(i);
      const d = text.charAt(i + 1);
      if (c === '\n') {
        i++;
        lineStart = true;
        prevChar = '\n';
        prevWord = '';
        if (pending.length && !untilBrace) i = heredocBodies(i, depth);
        continue;
      }
      if (isSpace(c)) {
        i++;
        continue;
      }
      if (lineStart && !untilBrace && (i === 0 || text.charAt(i - 1) === '\n')) {
        lineStart = false;
        if (c === '=' && text.startsWith('=begin', i) && !isWord(text.charAt(i + 6))) {
          const m = /^=end\b/m.exec(text.slice(i + 6));
          const endIdx = m ? i + 6 + m.index : n;
          const end = o.eol(endIdx);
          o.mask(i, end);
          i = end;
          continue;
        }
        if (c === '_' && text.startsWith('__END__', i) && (i + 7 >= n || /[\r\n]/.test(text.charAt(i + 7)))) {
          o.mask(i, n);
          return n;
        }
      }
      lineStart = false;
      if (c === '#') {
        const e = o.eol(i);
        o.mask(i, e);
        i = e;
        continue;
      }
      const exprStart = RB_EXPR_START.has(prevChar) || (prevWord !== '' && RB_EXPR_KEYWORDS.has(prevWord));
      if (c === "'") {
        i = literal(i + 1, "'", '', false, depth);
        prevChar = "'";
        prevWord = '';
        continue;
      }
      if (c === '"' || c === '`') {
        i = literal(i + 1, c, '', true, depth);
        prevChar = c;
        prevWord = '';
        continue;
      }
      if (c === '$' && d !== '' && !isWord(d) && !isSpace(d) && d !== '\n') {
        // Special globals such as $' $" $/ — not string or regex starts.
        i += 2;
        prevChar = 'a';
        prevWord = '';
        continue;
      }
      if (c === ':' && d === '`') {
        // :` — the backtick method as a symbol, not a command string.
        i += 2;
        prevChar = 'a';
        prevWord = '';
        continue;
      }
      if (c === '?' && (d === '"' || d === "'" || d === '`') && !isWord(text.charAt(i + 2))) {
        // Character literal ?" / ?'
        i += 2;
        prevChar = 'a';
        prevWord = '';
        continue;
      }
      if (c === '%') {
        const p = percent(i, exprStart || prevWord !== '', depth);
        if (p > 0) {
          i = p;
          prevChar = ')';
          prevWord = '';
          continue;
        }
      }
      if (c === '/' && (exprStart || (prevWord !== '' && d !== ' ' && d !== '=' && text.charAt(i - 1) === ' '))) {
        const e = regex(i, depth);
        if (e > 0) {
          i = e;
          prevChar = ')';
          prevWord = '';
          continue;
        }
      }
      if (c === '<' && d === '<') {
        const h = heredocStart(i, prevChar, prevWord);
        if (h > 0) {
          i = h;
          prevChar = ')';
          prevWord = '';
          continue;
        }
      }
      if (isWord(c)) {
        let j = i + 1;
        while (j < n && isWord(text.charAt(j))) j++;
        // `?`/`!` suffixes belong to method names.
        prevWord = text.slice(i, j);
        prevChar = 'a';
        i = j;
        continue;
      }
      if (untilBrace) {
        if (c === '{') braces++;
        else if (c === '}') {
          if (braces === 0) return i + 1;
          braces--;
        }
      }
      prevChar = c;
      prevWord = '';
      i++;
    }
    return n;
  }

  /**
   * Literal content from start up to `close` (nesting `open`/`close` when open is set).
   * With interpolation, `#{…}` stays visible. Returns the index after the closing delimiter.
   */
  function literal(start: number, close: string, open: string, interpolates: boolean, depth: number, limit = n): number {
    let j = start;
    let seg = j;
    let nest = 0;
    while (j < limit) {
      const c = text.charAt(j);
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (open && c === open) nest++;
      else if (close && c === close) {
        if (nest === 0) {
          o.mask(seg, j);
          return j + 1;
        }
        nest--;
      } else if (interpolates && c === '#' && text.charAt(j + 1) === '{' && depth < MAX_DEPTH) {
        o.mask(seg, j);
        j = code(j + 2, true, depth + 1);
        if (j > limit) j = limit;
        seg = j;
        continue;
      }
      j++;
    }
    const end = Math.min(j, limit);
    o.mask(seg, end);
    return end;
  }

  function percent(i: number, allowBare: boolean, depth: number): number {
    let j = i + 1;
    let type = text.charAt(j);
    if (/[qQwWiIxrs]/.test(type)) j++;
    else if (allowBare) type = '';
    else return 0;
    const delim = text.charAt(j);
    if (delim === '' || isWord(delim) || isSpace(delim) || delim === '\n' || delim === '=') return 0;
    if (type === '' && !(delim in RB_PERCENT_PAIRS) && delim !== '|' && delim !== '!') return 0;
    const close = RB_PERCENT_PAIRS[delim] ?? delim;
    const open = RB_PERCENT_PAIRS[delim] ? delim : '';
    const interpolates = type === '' || /[QWIxr]/.test(type);
    return literal(j + 1, close, open, interpolates, depth);
  }

  function regex(i: number, depth: number): number {
    // A regex literal must close on the same line; otherwise this `/` is division.
    const e = Math.min(o.eol(i), i + 2_000);
    let j = i + 1;
    let cls = false;
    while (j < e) {
      const c = text.charAt(j);
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (c === '[') cls = true;
      else if (c === ']') cls = false;
      else if (c === '/' && !cls) break;
      j++;
    }
    if (j >= e) return 0;
    literal(i + 1, '/', '', true, depth, j + 1);
    return j + 1;
  }

  function heredocStart(i: number, prevChar: string, prevWord: string): number {
    const m = /^<<([~-]?)(["'`]?)([A-Za-z_]\w*)\2/.exec(text.slice(i, i + 80));
    if (!m) return 0;
    const id = m[3]!;
    if (!m[1] && !m[2]) {
      // Plain <<ID: only an all-caps id right after an expression start (else it's `<<` append).
      if (!/^[A-Z_][A-Z0-9_]*$/.test(id)) return 0;
      if (!(RB_EXPR_START.has(prevChar) || RB_EXPR_KEYWORDS.has(prevWord) || (prevWord !== '' && text.charAt(i - 1) === ' '))) return 0;
    }
    pending.push({ id, indent: m[1] !== '', interp: m[2] !== "'" });
    return i + m[0].length;
  }

  function heredocBodies(i: number, depth: number): number {
    const list = pending;
    pending = [];
    for (const h of list) {
      let lineStart = i;
      let bodyEnd = n;
      let after = n;
      while (lineStart < n) {
        const e = o.eol(lineStart);
        const line = text.slice(lineStart, e).replace(/\r$/, '');
        if ((h.indent ? line.trim() : line) === h.id) {
          bodyEnd = lineStart;
          after = e < n ? e + 1 : n;
          break;
        }
        lineStart = e + 1;
      }
      if (h.interp) literal(i, '', '', true, depth, bodyEnd);
      else o.mask(i, bodyEnd);
      i = after;
    }
    return i;
  }
}
