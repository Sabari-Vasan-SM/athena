import crypto from 'node:crypto';
import { QUALITY_THRESHOLDS } from './complexity.js';

export const MAX_DUPLICATE_TOKENS = 500_000;

interface Token {
  value: string;
  line: number;
}

export interface DuplicateBlock {
  fileA: string;
  startLineA: number;
  endLineA: number;
  fileB: string;
  startLineB: number;
  endLineB: number;
  tokens: number;
}

const KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'delete', 'do',
  'else', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof',
  'let', 'new', 'null', 'return', 'static', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof',
  'undefined', 'var', 'void', 'while', 'with', 'yield',
]);

/** Tokenize JS/TS text into normalized tokens with 1-based line numbers (comments stripped). */
export function tokenizeJs(text: string): Token[] {
  const tokens: Token[] = [];
  let line = 1;
  let i = 0;
  const n = text.length;

  while (i < n) {
    const ch = text[i]!;
    if (ch === '\n') {
      line++;
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    // Line comment
    if (ch === '/' && text[i + 1] === '/') {
      i += 2;
      while (i < n && text[i] !== '\n') i++;
      continue;
    }
    // Block comment
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') line++;
        i++;
      }
      i += 2;
      continue;
    }
    // Strings
    if (ch === '"' || ch === "'" || ch === '`') {
      const q = ch;
      const startLine = line;
      i++;
      while (i < n && text[i] !== q) {
        if (text[i] === '\\') i++;
        else if (text[i] === '\n') line++;
        i++;
      }
      i++;
      tokens.push({ value: '$STR', line: startLine });
      continue;
    }
    // Numbers
    if (/[0-9]/.test(ch)) {
      while (i < n && /[0-9a-fA-FxXoObB._n]/.test(text[i]!)) i++;
      tokens.push({ value: '$NUM', line });
      continue;
    }
    // Identifiers / keywords
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < n && /[A-Za-z0-9_$]/.test(text[i]!)) i++;
      const word = text.slice(start, i);
      tokens.push({ value: KEYWORDS.has(word) ? word : '$ID', line });
      continue;
    }
    // Multi-char operators
    const two = text.slice(i, i + 2);
    const three = text.slice(i, i + 3);
    if (three === '===' || three === '!==' || three === '>>>' || three === '...') {
      tokens.push({ value: three, line });
      i += 3;
    } else if (two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '&&' || two === '||' || two === '??' || two === '=>') {
      tokens.push({ value: two, line });
      i += 2;
    } else {
      tokens.push({ value: ch, line });
      i++;
    }
  }
  return tokens;
}

/**
 * Find duplicate token windows across files, capped at `MAX_DUPLICATE_TOKENS` total tokens.
 */
export function findDuplicateBlocks(
  files: Array<{ file: string; text: string }>,
  minTokens = QUALITY_THRESHOLDS.duplicateTokens,
): { blocks: DuplicateBlock[]; truncated: boolean } {
  const tokenized: Array<{ file: string; tokens: Token[] }> = [];
  let totalTokens = 0;
  let truncated = false;

  for (const f of [...files].sort((a, b) => a.file.localeCompare(b.file))) {
    const tokens = tokenizeJs(f.text);
    if (totalTokens + tokens.length > MAX_DUPLICATE_TOKENS) {
      truncated = true;
      break;
    }
    totalTokens += tokens.length;
    if (tokens.length >= minTokens) tokenized.push({ file: f.file, tokens });
  }

  const index = new Map<string, Array<{ fileIdx: number; tokIdx: number }>>();
  for (let fileIdx = 0; fileIdx < tokenized.length; fileIdx++) {
    const toks = tokenized[fileIdx]!.tokens;
    for (let tokIdx = 0; tokIdx <= toks.length - minTokens; tokIdx++) {
      // Skip windows that start with `import` to avoid noisy import-header matches
      if (toks[tokIdx]!.value === 'import') continue;
      const slice = toks.slice(tokIdx, tokIdx + minTokens).map((t) => t.value).join('\x00');
      const hash = crypto.createHash('sha1').update(slice).digest('hex');
      let list = index.get(hash);
      if (!list) index.set(hash, (list = []));
      list.push({ fileIdx, tokIdx });
    }
  }

  const rawPairs: DuplicateBlock[] = [];
  const seenStart = new Set<string>();

  for (const hits of index.values()) {
    if (hits.length < 2) continue;
    const first = hits[0]!;
    for (let k = 1; k < hits.length; k++) {
      const other = hits[k]!;
      const a = tokenized[first.fileIdx]!;
      const b = tokenized[other.fileIdx]!;
      // Avoid self-overlap in the same file
      if (first.fileIdx === other.fileIdx && Math.abs(first.tokIdx - other.tokIdx) < minTokens) continue;
      // Extend match forward while tokens match
      let len = minTokens;
      while (
        first.tokIdx + len < a.tokens.length &&
        other.tokIdx + len < b.tokens.length &&
        a.tokens[first.tokIdx + len]!.value === b.tokens[other.tokIdx + len]!.value &&
        (first.fileIdx !== other.fileIdx || first.tokIdx + len < other.tokIdx)
      ) {
        len++;
      }
      const startLineA = a.tokens[first.tokIdx]!.line;
      const endLineA = a.tokens[first.tokIdx + len - 1]!.line;
      const startLineB = b.tokens[other.tokIdx]!.line;
      const endLineB = b.tokens[other.tokIdx + len - 1]!.line;
      const dedupeKey = `${a.file}:${startLineA}-${endLineA}:${b.file}:${startLineB}-${endLineB}`;
      // Skip if this is just a +1 shifted continuation of an already-recorded block
      const prevKey = `${a.file}:${a.tokens[Math.max(0, first.tokIdx - 1)]!.line}-${endLineA}:${b.file}:${b.tokens[Math.max(0, other.tokIdx - 1)]!.line}-${endLineB}`;
      if (seenStart.has(dedupeKey) || seenStart.has(prevKey)) continue;
      seenStart.add(dedupeKey);
      rawPairs.push({
        fileA: a.file,
        startLineA,
        endLineA,
        fileB: b.file,
        startLineB,
        endLineB,
        tokens: len,
      });
    }
  }

  return { blocks: rawPairs, truncated };
}
