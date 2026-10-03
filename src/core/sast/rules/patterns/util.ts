import type { Confidence } from '../../../findings/finding.js';
import type { PatternContext, PatternRule, SastLanguage } from '../../rule.js';

/**
 * Helpers shared by the pattern rules. They all work on *masked* text (see text/lexer):
 * string contents are blanked, so a literal looks like `"     "` and only interpolations
 * (`{x}`, `#{x}`, `$x`) stay visible inside the quotes. None of these regexes are rule
 * patterns, but they are kept linear all the same.
 */

type Lang = Exclude<SastLanguage, 'javascript' | 'typescript'>;

export type PatternRuleInput = Omit<PatternRule, 'kind' | 'version' | 'languages'> & { version?: number };

export function patternRule(language: Lang, r: PatternRuleInput): PatternRule {
  return { kind: 'pattern', version: 1, languages: [language], ...r };
}

const OPEN = new Set(['(', '[', '{']);
const CLOSE = new Set([')', ']', '}']);

/**
 * The argument text of a call whose `(` is at column `open` of the current line: masked
 * text between the parentheses, following the call over at most `maxLines` lines.
 */
export function callArgs(ctx: PatternContext, open: number, maxLines = 15): { inner: string; closed: boolean } {
  let depth = 0;
  let out = '';
  const last = Math.min(ctx.maskedLines.length, ctx.index + maxLines);
  for (let li = ctx.index; li < last; li++) {
    const s = ctx.maskedLines[li]!;
    for (let j = li === ctx.index ? open : 0; j < s.length; j++) {
      const c = s.charAt(j);
      if (OPEN.has(c)) {
        depth++;
        if (depth === 1 && c === '(') continue;
      } else if (CLOSE.has(c)) {
        depth--;
        if (depth === 0) return { inner: out, closed: true };
      }
      out += c;
    }
    out += '\n';
  }
  return { inner: out, closed: false };
}

/** Index of the first `(` at or after `from` on the masked line, allowing only whitespace before it. */
export function openParen(masked: string, from: number): number {
  let j = from;
  while (j < masked.length && (masked.charAt(j) === ' ' || masked.charAt(j) === '\t')) j++;
  return masked.charAt(j) === '(' ? j : -1;
}

/** Split argument text at top-level commas. Offsets are relative to `inner`. */
export function splitArgs(inner: string): Array<{ text: string; start: number }> {
  const args: Array<{ text: string; start: number }> = [];
  let depth = 0;
  let start = 0;
  for (let j = 0; j < inner.length; j++) {
    const c = inner.charAt(j);
    if (OPEN.has(c)) depth++;
    else if (CLOSE.has(c)) depth--;
    else if (c === ',' && depth === 0) {
      args.push({ text: inner.slice(start, j), start });
      start = j + 1;
    }
  }
  if (inner.slice(start).trim() || args.length) args.push({ text: inner.slice(start), start });
  return args;
}

const QUOTES: Record<Lang, string> = { python: `"'`, go: '"`\'', java: `"'`, php: '"\'`', ruby: '"\'`' };
const PY_PREFIX = /^(?:[rRbBuUfFtT]|[rR][bBfFtT]|[bBfFtT][rR])$/;
const CONSTANT_WORDS = new Set(['None', 'True', 'False', 'nil', 'true', 'false', 'null', 'NULL', 'TRUE', 'FALSE', 'self', 'this']);
const RB_PERCENT_CLOSE: Record<string, string> = { '(': ')', '[': ']', '{': '}', '<': '>', '|': '|', '!': '!' };

export interface ExprShape {
  /** Number of string literals. */
  literals: number;
  /** Interpolated expressions visible inside literals (f-string `{x}`, `#{x}`, PHP `$x`). */
  interps: string[];
  /** Identifiers outside literals (keyword constants excluded). */
  idents: string[];
  /** The expression with every literal replaced by `S`. */
  outside: string;
}

/** Break a masked expression into literals, interpolations and identifiers. */
export function shape(expr: string, lang: Lang): ExprShape {
  const quotes = QUOTES[lang];
  const res: ExprShape = { literals: 0, interps: [], idents: [], outside: '' };
  const n = expr.length;
  let i = 0;
  while (i < n) {
    const c = expr.charAt(i);
    if (lang === 'ruby' && c === '%' && /^%[qQwWiIx]?[([{<|!]/.test(expr.slice(i, i + 3))) {
      const typed = /[qQwWiIx]/.test(expr.charAt(i + 1));
      const open = expr.charAt(typed ? i + 2 : i + 1);
      i = literal(typed ? i + 3 : i + 2, RB_PERCENT_CLOSE[open]!, open === RB_PERCENT_CLOSE[open] ? '' : open);
      continue;
    }
    if (quotes.includes(c)) {
      const triple = lang !== 'php' && lang !== 'ruby' && expr.startsWith(c.repeat(3), i);
      i = literal(i + (triple ? 3 : 1), triple ? c.repeat(3) : c, '');
      continue;
    }
    if (/[A-Za-z_$@]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w$]/.test(expr.charAt(j))) j++;
      const word = expr.slice(i, j);
      if (lang === 'python' && quotes.includes(expr.charAt(j)) && PY_PREFIX.test(word)) {
        i = j;
        continue;
      }
      if (!CONSTANT_WORDS.has(word)) res.idents.push(word);
      res.outside += word;
      i = j;
      continue;
    }
    res.outside += c;
    i++;
  }
  return res;

  function literal(start: number, close: string, open: string): number {
    res.literals++;
    res.outside += 'S';
    let j = start;
    let nest = 0;
    let interp = '';
    let braces = 0;
    while (j < n) {
      if (braces === 0) {
        if (open && expr.charAt(j) === open) nest++;
        else if (expr.startsWith(close, j)) {
          if (nest === 0) break;
          nest--;
        }
      }
      const c = expr.charAt(j);
      if (c === '{') braces++;
      else if (c === '}' && braces > 0) braces--;
      if (c.trim()) interp += c;
      else if (interp) {
        res.interps.push(interp);
        interp = '';
      }
      j++;
    }
    if (interp) res.interps.push(interp);
    return Math.min(n, j + close.length);
  }
}

export type ExprKind = 'empty' | 'literal' | 'composed' | 'dynamic';

/**
 * literal: only string/number literals (incl. "a" + "b"); composed: a literal combined
 * with something dynamic (interpolation, concatenation, formatting); dynamic: no literal,
 * just variables / calls.
 */
export function exprKind(expr: string, lang: Lang, isConstant: (ident: string) => boolean = () => false): ExprKind {
  if (!expr.trim()) return 'empty';
  const s = shape(expr, lang);
  const idents = s.idents.filter((w) => !isConstant(w));
  if (s.literals > 0) return s.interps.length || idents.length ? 'composed' : 'literal';
  return idents.length ? 'dynamic' : 'literal';
}

export const isAllCaps = (w: string): boolean => /^[A-Z][A-Z0-9_]*$/.test(w);

/** The raw text of the first literal inside [from, to) of the line (masked positions = raw positions). */
export function rawLiteralAt(ctx: PatternContext, from: number, to = ctx.masked.length): string | null {
  const s = ctx.masked;
  let j = from;
  while (j < to && s.charAt(j) !== '"' && s.charAt(j) !== "'") j++;
  if (j >= to) return null;
  const q = s.charAt(j);
  const e = s.indexOf(q, j + 1);
  if (e < 0) return null;
  return ctx.line.slice(j + 1, e);
}

export const confidenceFor = (high: boolean): Confidence => (high ? 'high' : 'medium');

/** Look back from the current line (inclusive) for a regex, over at most `lines` lines. */
export function nearbyBefore(ctx: PatternContext, re: RegExp, lines: number): boolean {
  for (let li = ctx.index; li >= Math.max(0, ctx.index - lines); li--) if (re.test(ctx.maskedLines[li]!)) return true;
  return false;
}

/** Masked text from the current line's column `col` over the next `lines` lines (inclusive). */
export function textFrom(ctx: PatternContext, col: number, lines: number): string {
  return [ctx.masked.slice(col), ...ctx.maskedLines.slice(ctx.index + 1, ctx.index + 1 + lines)].join('\n');
}

/**
 * The callee of the call whose argument list contains column `col` of the current line
 * (searching back over at most `lines` lines), e.g. `requests.get` — or null.
 */
export function enclosingCallee(ctx: PatternContext, col: number, lines: number): string | null {
  let depth = 0;
  for (let li = ctx.index; li >= Math.max(0, ctx.index - lines); li--) {
    const s = ctx.maskedLines[li]!;
    for (let j = (li === ctx.index ? col : s.length) - 1; j >= 0; j--) {
      const c = s.charAt(j);
      if (CLOSE.has(c)) depth++;
      else if (OPEN.has(c)) {
        if (depth === 0) {
          if (c !== '(') return null;
          return /[\w.]*$/.exec(s.slice(0, j).trimEnd())?.[0] ?? null;
        }
        depth--;
      }
    }
  }
  return null;
}

let memoText = '';
const memo = new Map<string, unknown>();

/**
 * Per-file memo for whole-file computations (a rule may match many lines of one file).
 * Keyed by the masked file text, which the engine computes once per file.
 */
export function perFile<T>(ctx: PatternContext, key: string, compute: () => T): T {
  if (ctx.maskedText !== memoText) {
    memoText = ctx.maskedText;
    memo.clear();
  }
  if (!memo.has(key)) memo.set(key, compute());
  return memo.get(key) as T;
}

/** Does the masked file match `re`? (memoized per file) */
export const fileHas = (ctx: PatternContext, re: RegExp): boolean => perFile(ctx, `re:${re.source}/${re.flags}`, () => re.test(ctx.maskedText));
