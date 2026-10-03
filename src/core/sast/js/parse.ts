import { parse as babelParse } from '@babel/parser';
import type { Node } from './walk.js';

/**
 * Parse JavaScript/TypeScript with Babel in error-recovery mode.
 *
 * - `.ts/.mts/.cts`: TypeScript without JSX (so `<T>x` casts parse).
 * - `.tsx`: TypeScript + JSX. `.js/.jsx/.mjs/.cjs`: JSX (TypeScript as a fallback).
 * - `.vue/.svelte`: the `<script>` blocks only; everything else is blanked to spaces
 *   (newlines kept) so lines and columns still match the original file.
 *
 * Returns null when Babel can't recover (the caller reports the file as a parse error).
 */
export interface ParsedJs {
  ast: Node;
  /** The text that was parsed (for .vue/.svelte: the blanked file, same length as the original). */
  text: string;
  /** Recoverable syntax errors Babel reported. */
  recovered: number;
}

type Plugins = Array<string | [string, Record<string, unknown>]>;

const extOf = (rel: string): string => {
  const base = rel.slice(rel.lastIndexOf('/') + 1).toLowerCase();
  const dot = base.lastIndexOf('.');
  return dot < 0 ? '' : base.slice(dot + 1);
};

/** Blank everything outside `<script>` blocks (keeps newlines). Returns the script's language. */
export function extractScripts(text: string): { text: string; ts: boolean } {
  const out = text.replace(/[^\n]/g, ' ').split('');
  let ts = false;
  const closeRe = /<\/script/gi;
  const open = /<script\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = open.exec(text)) !== null) {
    const attrs = m[1] ?? '';
    // Skip <script type="text/template"> and similar non-JS blocks; JSON stays out too.
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase();
    const bodyStart = m.index + m[0].length;
    closeRe.lastIndex = bodyStart;
    const close = closeRe.exec(text)?.index ?? -1;
    const bodyEnd = close < 0 ? text.length : close;
    open.lastIndex = bodyEnd;
    if (type && !/javascript|module|typescript|^ts$|^jsx?$/.test(type)) continue;
    if (/\blang\s*=\s*["']?(ts|typescript|tsx)\b/i.test(attrs)) ts = true;
    for (let i = bodyStart; i < bodyEnd; i++) out[i] = text[i]!;
    // Separate consecutive blocks so `a` at the end of one and `b` at the start of the next don't merge.
    if (bodyEnd < text.length && out[bodyEnd] === ' ') out[bodyEnd] = ';';
  }
  return { text: out.join(''), ts };
}

function tryParse(text: string, plugins: Plugins): Node | null {
  try {
    return babelParse(text, {
      sourceType: 'unambiguous',
      errorRecovery: true,
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true,
      allowImportExportEverywhere: true,
      allowUndeclaredExports: true,
      plugins: plugins as never,
    }) as unknown as Node;
  } catch {
    return null;
  }
}

export function parseJs(rel: string, source: string): ParsedJs | null {
  const ext = extOf(rel);
  let text = source;
  let attempts: Plugins[];
  if (ext === 'vue' || ext === 'svelte') {
    const s = extractScripts(source);
    text = s.text;
    attempts = s.ts ? [['typescript', 'decorators'], ['typescript', 'jsx', 'decorators']] : [['jsx', 'decorators'], ['typescript', 'jsx', 'decorators']];
  } else if (ext === 'ts' || ext === 'mts' || ext === 'cts') {
    attempts = [['typescript', 'decorators'], ['typescript', 'jsx', 'decorators']];
  } else if (ext === 'tsx') {
    attempts = [['typescript', 'jsx', 'decorators']];
  } else {
    attempts = [['jsx', 'decorators'], ['typescript', 'jsx', 'decorators'], ['flow', 'jsx', 'decorators']];
  }
  for (const plugins of attempts) {
    const ast = tryParse(text, plugins);
    if (ast) return { ast, text, recovered: Array.isArray(ast.errors) ? ast.errors.length : 0 };
  }
  return null;
}
