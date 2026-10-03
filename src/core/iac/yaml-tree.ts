import { isAlias, isMap, isPair, isScalar, isSeq, LineCounter, parseAllDocuments } from 'yaml';

/**
 * YAML with positions. Multi-document files (`---`) are parsed with `parseAllDocuments`
 * and a `LineCounter`, and converted to a small tree whose nodes keep their source
 * offsets. Aliases are not expanded (no alias bombs): they become `other` nodes, which
 * checks treat as UNKNOWN.
 */

interface Base {
  /** Source offset where the node starts. */
  start: number;
  /** Source offset where the node's value ends. */
  end: number;
}
export interface YMap extends Base {
  t: 'map';
  entries: Map<string, { keyStart: number; value: YNode }>;
}
export interface YSeq extends Base {
  t: 'seq';
  items: YNode[];
}
export interface YScalar extends Base {
  t: 'scalar';
  value: unknown;
}
export interface YOther extends Base {
  t: 'other';
}
export type YNode = YMap | YSeq | YScalar | YOther;

export interface ParsedYaml {
  docs: YNode[];
  /** 1-based line and 0-based column of a source offset. */
  pos(offset: number): { line: number; col: number };
}

/** Parse every document; null when any document has errors (the file is reported as unparsable). */
export function parseYamlDocs(text: string): ParsedYaml | null {
  const lineCounter = new LineCounter();
  let docs;
  try {
    docs = parseAllDocuments(text, { lineCounter, uniqueKeys: false });
  } catch {
    return null;
  }
  if (!Array.isArray(docs)) return null;
  if (docs.some((d) => d.errors.length > 0)) return null;
  const out: YNode[] = [];
  for (const d of docs) {
    if (d.contents == null) continue;
    out.push(convert(d.contents, 0));
  }
  return {
    docs: out,
    pos(offset) {
      const p = lineCounter.linePos(offset);
      return { line: p.line, col: p.col - 1 };
    },
  };
}

const MAX_DEPTH = 200;

function rangeOf(node: unknown): [number, number] {
  const r = (node as { range?: [number, number, number] | null }).range;
  return r ? [r[0], r[1]] : [0, 0];
}

function convert(node: unknown, depth: number): YNode {
  const [start, end] = rangeOf(node);
  if (depth > MAX_DEPTH || isAlias(node)) return { t: 'other', start, end };
  if (isScalar(node)) return { t: 'scalar', value: node.value, start, end };
  if (isMap(node)) {
    const entries = new Map<string, { keyStart: number; value: YNode }>();
    for (const item of node.items) {
      if (!isPair(item)) continue;
      const key = item.key;
      if (!isScalar(key)) continue;
      const [ks] = rangeOf(key);
      const value: YNode = item.value == null ? { t: 'scalar', value: null, start: ks, end: ks } : convert(item.value, depth + 1);
      entries.set(String(key.value), { keyStart: ks, value });
    }
    return { t: 'map', entries, start, end };
  }
  if (isSeq(node)) return { t: 'seq', items: node.items.map((x) => convert(x, depth + 1)), start, end };
  return { t: 'other', start, end };
}

// --- Accessors ------------------------------------------------------------------------------

export const asMap = (n: YNode | undefined): YMap | undefined => (n?.t === 'map' ? n : undefined);
export const asSeq = (n: YNode | undefined): YSeq | undefined => (n?.t === 'seq' ? n : undefined);
export const get = (n: YNode | undefined, key: string): YNode | undefined => asMap(n)?.entries.get(key)?.value;
export const keyStart = (n: YNode | undefined, key: string): number | undefined => asMap(n)?.entries.get(key)?.keyStart;
export function path(n: YNode | undefined, keys: string[]): YNode | undefined {
  let cur = n;
  for (const k of keys) cur = get(cur, k);
  return cur;
}
/** The scalar value, or undefined for maps/sequences/aliases. */
export const scalar = (n: YNode | undefined): unknown => (n?.t === 'scalar' ? n.value : undefined);
export const str = (n: YNode | undefined): string | undefined => {
  const v = scalar(n);
  return typeof v === 'string' ? v : undefined;
};
