import type { Confidence } from '../../findings/finding.js';
import type { AstRule, RuleMatch } from '../rule.js';
import { parseJs } from './parse.js';
import { propName, ScopeModel } from './scope.js';
import { TaintLite, type Taint, type TaintOptions } from './taint-lite.js';
import { indexTree, unwrap, walk, type Node } from './walk.js';

export type { Node } from './walk.js';
export type { Taint, TaintLevel } from './taint-lite.js';

/**
 * The parsed file every JS/TS AST rule receives. Built once per file; rules query the
 * node index instead of walking the tree themselves.
 */
export interface JsFile {
  rel: string;
  /** The analyzed text (for .vue/.svelte: script blocks only, same line/column layout). */
  text: string;
  lines: string[];
  ast: Node;
  /** Every node of a type, in source order. */
  ofType(...types: string[]): Node[];
  parent(n: Node): Node | null;
  /** Ancestors from the parent outwards. */
  ancestors(n: Node): Node[];
  /** The enclosing function (or Program). */
  functionOf(n: Node): Node;
  scopes: ScopeModel;
  taintLite: TaintLite;
  /** Dotted callee with import/require aliases resolved: `run(x)` → 'child_process.exec'. */
  resolveCallee(call: Node): string | null;
  /** Same for any expression: `cp.exec` → 'child_process.exec'. */
  resolvePath(expr: Node | null | undefined): string | null;
  taint(expr: Node | null | undefined, opts?: TaintOptions): Taint | null;
  confidence(expr: Node | null | undefined, opts?: TaintOptions & { hotspot?: boolean }): Confidence | null;
  isConstant(expr: Node | null | undefined): boolean;
  /** Constant or sanitized. */
  isSafe(expr: Node | null | undefined): boolean;
  /** A string value if the expression is a constant string (literal, constant template, const binding). */
  stringValue(expr: Node | null | undefined): string | null;
  /** A match spanning `n` (1-based line/column). */
  at(n: Node, extra?: Partial<RuleMatch>): RuleMatch;
  /** Visit a subtree. */
  walk: typeof walk;
}

function makeFile(rel: string, text: string, ast: Node): JsFile {
  const index = indexTree(ast);
  const scopes = new ScopeModel(index, ast);
  const taintLite = new TaintLite(scopes);
  const empty: Node[] = [];
  const stringValue = (expr: Node | null | undefined, depth = 0): string | null => {
    const n = unwrap(expr);
    if (!n || depth > 8) return null;
    if (n.type === 'StringLiteral') return n.value as string;
    if (n.type === 'TemplateLiteral') {
      let s = '';
      for (let i = 0; i < n.quasis.length; i++) {
        s += (n.quasis[i].value.cooked as string | null) ?? '';
        if (i < n.expressions.length) {
          const v = stringValue(n.expressions[i], depth + 1);
          if (v === null) return null;
          s += v;
        }
      }
      return s;
    }
    if (n.type === 'BinaryExpression' && n.operator === '+') {
      const l = stringValue(n.left, depth + 1);
      const r = l === null ? null : stringValue(n.right, depth + 1);
      return l === null || r === null ? null : l + r;
    }
    if (n.type === 'Identifier') {
      const b = scopes.lookup(n.name, n);
      if (b?.kind === 'const' && b.values.length === 1 && b.values[0]!.path.length === 0) return stringValue(b.values[0]!.expr, depth + 1);
    }
    return null;
  };
  return {
    rel,
    text,
    lines: text.split('\n'),
    ast,
    ofType: (...types) => (types.length === 1 ? (index.byType.get(types[0]!) ?? empty) : types.flatMap((t) => index.byType.get(t) ?? empty).sort((a, b) => (a.start ?? 0) - (b.start ?? 0))),
    parent: (n) => index.parents.get(n) ?? null,
    ancestors: (n) => {
      const out: Node[] = [];
      for (let p = index.parents.get(n); p; p = index.parents.get(p)) out.push(p);
      return out;
    },
    functionOf: (n) => scopes.functionOf(n),
    scopes,
    taintLite,
    resolveCallee: (call) => scopes.resolveCallee(call),
    resolvePath: (expr) => scopes.resolvePath(expr)?.join('.') ?? null,
    taint: (expr, opts) => taintLite.taint(expr, opts),
    confidence: (expr, opts) => taintLite.confidence(expr, opts),
    isConstant: (expr) => taintLite.isConstant(expr),
    isSafe: (expr) => taintLite.isSafe(expr),
    stringValue: (expr) => stringValue(expr),
    at: (n, extra = {}) => ({
      line: n.loc?.start.line ?? 1,
      column: (n.loc?.start.column ?? 0) + 1,
      ...(n.loc ? { endLine: n.loc.end.line, endColumn: n.loc.end.column + 1 } : {}),
      ...extra,
    }),
    walk,
  };
}

/** Parse a file and build the object rules receive (exported for tests). Null on a fatal parse error. */
export function loadJsFile(rel: string, text: string): JsFile | null {
  const parsed = parseJs(rel, text);
  return parsed ? makeFile(rel, parsed.text, parsed.ast) : null;
}

/**
 * Parse a JavaScript/TypeScript file (or the script blocks of a .vue/.svelte file) once and
 * run the AST rules on it. A rule that throws is reported in `errors` (its other matches on
 * this file are dropped). Returns null when the file can't be parsed.
 */
export function runJsRules(rel: string, text: string, rules: AstRule[]): { matches: Array<RuleMatch & { ruleId: string }>; errors: string[] } | null {
  const file = loadJsFile(rel, text);
  if (!file) return null;
  const matches: Array<RuleMatch & { ruleId: string }> = [];
  const errors: string[] = [];
  for (const rule of rules) {
    try {
      const seen = new Set<string>();
      for (const m of rule.run(file)) {
        // One match per rule per position.
        const key = `${m.line}:${m.column}`;
        if (seen.has(key)) continue;
        seen.add(key);
        matches.push({ ...m, ruleId: rule.id });
      }
    } catch {
      errors.push(rule.id);
    }
  }
  return { matches, errors };
}

export { propName };
