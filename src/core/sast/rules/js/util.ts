import type { Confidence } from '../../../findings/finding.js';
import type { AstRule, RuleMatch, RuleMeta } from '../../rule.js';
import { propName, type JsFile, type Node } from '../../js/index.js';
import { unwrap } from '../../js/walk.js';

export type { JsFile, Node };
export { propName, unwrap };

type Meta = Omit<RuleMeta, 'languages' | 'version'> & { version?: number; prefilter: string[] };

/** Define a JS/TS AST rule. */
export function jsRule(meta: Meta, run: (file: JsFile) => RuleMatch[]): AstRule {
  return { kind: 'ast', version: 1, languages: ['javascript', 'typescript'], ...meta, run: (file) => run(file as JsFile) };
}

export const OWASP = {
  accessControl: 'A01:2021',
  crypto: 'A02:2021',
  injection: 'A03:2021',
  design: 'A04:2021',
  misconfig: 'A05:2021',
  auth: 'A07:2021',
  integrity: 'A08:2021',
  ssrf: 'A10:2021',
} as const;

export const calls = (file: JsFile): Node[] => file.ofType('CallExpression', 'OptionalCallExpression');
export const callsAndNews = (file: JsFile): Node[] => file.ofType('CallExpression', 'OptionalCallExpression', 'NewExpression');

/** `a.b.method(...)` → 'method'; `fn(...)` → 'fn'. */
export function methodName(call: Node): string | null {
  const c = unwrap(call.callee);
  if (!c) return null;
  if (c.type === 'Identifier') return c.name as string;
  if (c.type === 'MemberExpression' || c.type === 'OptionalMemberExpression') return propName(c.property, c.computed);
  return null;
}

/** The receiver of a method call: `db.query(...)` → `db`. */
export function receiver(call: Node): Node | null {
  const c = unwrap(call.callee);
  return c && (c.type === 'MemberExpression' || c.type === 'OptionalMemberExpression') ? unwrap(c.object) : null;
}

/** Last segment of a dotted path. */
export const tail = (path: string | null): string => (path ? path.slice(path.lastIndexOf('.') + 1) : '');
/** First segment of a dotted path. */
export const head = (path: string | null): string => (path ? path.split('.')[0]! : '');

/** An object literal, directly or through a `const` bound to one. */
export function objectOf(file: JsFile, expr: Node | null | undefined): Node | null {
  const n = unwrap(expr);
  if (!n) return null;
  if (n.type === 'ObjectExpression') return n;
  if (n.type === 'Identifier') {
    const b = file.scopes.lookup(n.name, n);
    if (b && b.values.length === 1 && b.values[0]!.path.length === 0) {
      const v = unwrap(b.values[0]!.expr);
      if (v?.type === 'ObjectExpression') return v;
    }
  }
  return null;
}

/** The value of property `name` in an object literal (last one wins), or null. */
export function prop(obj: Node | null, name: string): Node | null {
  if (!obj || obj.type !== 'ObjectExpression') return null;
  let found: Node | null = null;
  for (const p of obj.properties as Node[]) {
    if ((p.type === 'ObjectProperty' || p.type === 'ObjectMethod') && propName(p.key, p.computed) === name) found = p.type === 'ObjectMethod' ? p : (p.value as Node);
  }
  return found;
}

/** The ObjectProperty node for `name` (for reporting its position). */
export function propNode(obj: Node | null, name: string): Node | null {
  if (!obj || obj.type !== 'ObjectExpression') return null;
  let found: Node | null = null;
  for (const p of obj.properties as Node[]) if ((p.type === 'ObjectProperty' || p.type === 'ObjectMethod') && propName(p.key, p.computed) === name) found = p;
  return found;
}

export const isBool = (n: Node | null | undefined, value: boolean): boolean => {
  const u = unwrap(n);
  if (!u) return false;
  if (u.type === 'BooleanLiteral') return u.value === value;
  // !0 / !1
  if (u.type === 'UnaryExpression' && u.operator === '!' && u.argument?.type === 'NumericLiteral') return (u.argument.value === 0) === value;
  return false;
};

/** The enclosing function's source text range contains a call/member named like `pattern` (cheap guard checks). */
export function functionText(file: JsFile, n: Node): string {
  const fn = file.functionOf(n);
  return file.text.slice(fn.start ?? 0, fn.end ?? file.text.length);
}

/** Collect matches without duplicates for the same node. */
export function collector(): { push(m: RuleMatch): void; out: RuleMatch[] } {
  const seen = new Set<string>();
  const out: RuleMatch[] = [];
  return {
    out,
    push(m) {
      const k = `${m.line}:${m.column}`;
      if (!seen.has(k)) {
        seen.add(k);
        out.push(m);
      }
    },
  };
}

/** Express/Koa-style response objects. */
export const isResponseName = (n: Node | null): boolean => !!n && n.type === 'Identifier' && /^(res|response|resp)$/.test(n.name as string);

const RANK: Record<Confidence, number> = { high: 3, medium: 2, low: 1 };
/** The stronger of two confidences (null = no match). */
export const bestConf = (a: Confidence | null, b: Confidence | null): Confidence | null => (!a ? b : !b ? a : RANK[a] >= RANK[b] ? a : b);

/** Constant, sanitized, or a local bound only to such values. */
export function safeDeep(file: JsFile, expr: Node | null | undefined, depth = 0): boolean {
  const n = unwrap(expr);
  if (!n || file.isSafe(n)) return true;
  if (depth > 6) return false;
  if (n.type === 'Identifier') {
    const b = file.scopes.lookup(n.name as string, n);
    if (!b || !b.values.length || b.kind === 'param' || b.kind === 'import') return false;
    return b.values.every((v) => v.path.length === 0 && safeDeep(file, v.expr, depth + 1));
  }
  if (n.type === 'TemplateLiteral') return (n.expressions as Node[]).every((e) => safeDeep(file, e, depth + 1));
  if (n.type === 'BinaryExpression' && n.operator === '+') return safeDeep(file, n.left, depth + 1) && safeDeep(file, n.right, depth + 1);
  if (n.type === 'ConditionalExpression') return safeDeep(file, n.consequent, depth + 1) && safeDeep(file, n.alternate, depth + 1);
  if (n.type === 'LogicalExpression') return safeDeep(file, n.left, depth + 1) && safeDeep(file, n.right, depth + 1);
  return false;
}

/**
 * The constant prefix of a URL-ish expression: `\`https://api.x.com/${id}\`` → 'https://api.x.com/'.
 * Follows a local bound to a single value.
 */
export function constantPrefix(file: JsFile, expr: Node | null | undefined, depth = 0): string {
  const n = unwrap(expr);
  if (!n || depth > 6) return '';
  const whole = file.stringValue(n);
  if (whole !== null) return whole;
  if (n.type === 'TemplateLiteral') return (n.quasis[0]?.value?.cooked as string | undefined) ?? '';
  if (n.type === 'BinaryExpression' && n.operator === '+') {
    const left = file.stringValue(n.left);
    return left !== null ? left + constantPrefix(file, n.right, depth + 1) : constantPrefix(file, n.left, depth + 1);
  }
  if (n.type === 'Identifier') {
    const b = file.scopes.lookup(n.name as string, n);
    if (b && b.values.length === 1 && b.values[0]!.path.length === 0) return constantPrefix(file, b.values[0]!.expr, depth + 1);
  }
  if (n.type === 'NewExpression' && n.callee?.type === 'Identifier' && n.callee.name === 'URL' && n.arguments.length === 1) return constantPrefix(file, n.arguments[0], depth + 1);
  return '';
}

/** The URL's scheme and host are fixed by a constant prefix (`https://host/…`), or it's a same-origin path (`/x…`). */
export const fixedOrigin = (prefix: string): boolean => /^[a-z][a-z0-9+.-]*:\/\/[^/?#\\]+[/?#]/i.test(prefix) || /^\/[^/\\]/.test(prefix);

/** The enclosing function checks `name` with startsWith/includes/indexOf/path.relative/allow-list (a guard Athena can't follow precisely). */
export function guardedInFunction(file: JsFile, expr: Node | null | undefined): boolean {
  const n = unwrap(expr);
  if (!n || n.type !== 'Identifier') return false;
  const text = functionText(file, n);
  const name = (n.name as string).replace(/[$]/g, '\\$');
  return new RegExp(`\\b${name}\\s*\\??\\.\\s*(startsWith|endsWith|includes|indexOf|match|test)\\s*\\(|\\.(includes|has|test)\\(\\s*${name}\\s*\\)|path\\.relative\\(`).test(text);
}
