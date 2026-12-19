import type { Confidence } from '../../findings/finding.js';
import { propName, type Binding, type ScopeModel } from './scope.js';
import { unwrap, type Node } from './walk.js';

/**
 * "Taint-lite": does an expression carry user-controlled data?
 *
 * Sources: `req.*`/`request.*` (query, body, params, headers, cookies, url, …), `ctx.request.*`,
 * `ctx.query`/`ctx.params`, `process.argv`, `location.*`/`document.location.*`/`window.location.*`
 * (hash, search, href, pathname), `document.URL`/`document.referrer`, Lambda `event.body`/
 * `event.queryStringParameters`/…, `URLSearchParams#get`, `req.get()`/`req.header()`/`req.param()`.
 *
 * Levels:
 * - `high`: a source expression appears directly inside the sink argument
 *   (`exec('ls ' + req.query.dir)`).
 * - `medium`: it reaches the sink through local variables, destructuring, template literals
 *   or concatenation within the same function — or an enclosing one (closures).
 * - `low` (via `confidence(…, { hotspot: true })` only): no known source, but the value isn't
 *   a constant either. Rules opt into this; such matches render as "Potential …".
 *
 * Limits, by design: flow-insensitive (every value ever assigned to a local counts), no
 * cross-function tracking (parameters, return values and calls to local functions are
 * opaque) and no cross-file tracking. Known sanitizers (parseInt, Number, encodeURIComponent,
 * escape*, sanitize*, DOMPurify.sanitize, path.basename, …) stop taint.
 */

export type TaintLevel = 'high' | 'medium';

export interface Taint {
  level: TaintLevel;
  /** The source, e.g. `req.query`, `location.hash`, `process.argv`. */
  source: string;
}

export interface TaintOptions {
  /** Only accept some sources (e.g. server-side request data for SSRF). */
  accept?: (source: string) => boolean;
}

const REQ_KEYS = new Set(['query', 'body', 'params', 'headers', 'cookies', 'signedCookies', 'url', 'originalUrl', 'path', 'files', 'file', 'querystring']);
const CTX_KEYS = new Set(['query', 'params', 'querystring', 'headers', 'url', 'href', 'path', 'originalUrl']);
const LOCATION_KEYS = new Set(['hash', 'search', 'href', 'pathname']);
const EVENT_KEYS = new Set(['body', 'queryStringParameters', 'multiValueQueryStringParameters', 'pathParameters', 'headers', 'rawQueryString', 'rawPath']);
const REQ_GETTERS = new Set(['get', 'header', 'param']);

/** Calls whose result is safe to use regardless of input (for the sinks Athena checks). */
const SANITIZER_EXACT = new Set(['parseInt', 'parseFloat', 'Number', 'Boolean', 'isNaN', 'Number.parseInt', 'Number.parseFloat', 'path.basename', 'basename', 'encodeURIComponent', 'encodeURI', 'DOMPurify.sanitize', 'purify.sanitize', 'xss', 'filterXSS', 'he.encode', 'he.escape', 'escape', 'crypto.createHash', 'bcrypt.hash', 'uuid', 'Math.floor', 'Math.round', 'Math.ceil', 'Math.abs', 'Math.min', 'Math.max']);
const SANITIZER_NAME = /^(sanitize|escape|encode|purify|quote|clean|validate)/i;

/** Calls that pass taint from any argument to the result. */
const PROPAGATORS = new Set(['String', 'decodeURIComponent', 'decodeURI', 'unescape', 'path.join', 'path.resolve', 'path.normalize', 'path.posix.join', 'path.win32.join', 'url.resolve', 'util.format', 'format', 'JSON.parse', 'Buffer.from', 'Array.from', 'Object.values', 'URL', 'atob', 'qs.parse', 'querystring.parse']);
/** Methods that return (part of) their receiver. */
const RECEIVER_METHODS = new Set(['trim', 'trimStart', 'trimEnd', 'toLowerCase', 'toUpperCase', 'toString', 'toLocaleLowerCase', 'toLocaleUpperCase', 'slice', 'substring', 'substr', 'split', 'concat', 'join', 'padStart', 'padEnd', 'normalize', 'at', 'valueOf', 'replace', 'replaceAll', 'repeat', 'flat', 'map', 'filter', 'reverse', 'toJSON']);

const MAX_DEPTH = 12;

const better = (a: Taint | null, b: Taint | null): Taint | null => (!a ? b : !b ? a : a.level === 'high' ? a : b.level === 'high' ? b : a);

export class TaintLite {
  constructor(private readonly scopes: ScopeModel) {}

  /** Raw member path (no alias resolution): `req.query['id']` → ['req','query','id']; `obj[k]` → [..., '*']. */
  rawPath(expr: Node | null | undefined): string[] | null {
    const n = unwrap(expr);
    if (!n) return null;
    if (n.type === 'Identifier') return [n.name];
    if (n.type === 'ThisExpression') return ['this'];
    if (n.type === 'MemberExpression' || n.type === 'OptionalMemberExpression') {
      const base = this.rawPath(n.object);
      if (!base) return null;
      return [...base, propName(n.property, n.computed) ?? '*'];
    }
    return null;
  }

  /** Whether a path names user input; returns the source label. */
  sourceOfPath(p: string[]): string | null {
    const [a, b, c] = p;
    if (!a) return null;
    if ((a === 'req' || a === 'request') && b && REQ_KEYS.has(b)) return `${a}.${b}`;
    if (a === 'ctx' || a === 'context') {
      if (b === 'request' && c && REQ_KEYS.has(c)) return `ctx.request.${c}`;
      if (b && CTX_KEYS.has(b)) return `ctx.${b}`;
    }
    if (a === 'process' && b === 'argv') return 'process.argv';
    if (a === 'location' && b && LOCATION_KEYS.has(b)) return `location.${b}`;
    if ((a === 'window' || a === 'document' || a === 'globalThis' || a === 'self') && b === 'location' && c && LOCATION_KEYS.has(c)) return `location.${c}`;
    if (a === 'document' && (b === 'URL' || b === 'documentURI' || b === 'referrer')) return `document.${b}`;
    if (a === 'event' && b && EVENT_KEYS.has(b)) return `event.${b}`;
    return null;
  }

  /** Whether the expression itself is a source (not looking through locals). */
  directSource(expr: Node | null | undefined): string | null {
    const n = unwrap(expr);
    if (!n) return null;
    if (n.type === 'MemberExpression' || n.type === 'OptionalMemberExpression') {
      const p = this.rawPath(n);
      return p ? this.sourceOfPath(p) : null;
    }
    if (n.type === 'CallExpression' || n.type === 'OptionalCallExpression') {
      const callee = unwrap(n.callee);
      if (!callee || (callee.type !== 'MemberExpression' && callee.type !== 'OptionalMemberExpression')) return null;
      const method = propName(callee.property, callee.computed);
      const obj = unwrap(callee.object);
      if (!method || !obj) return null;
      // req.get('x') / req.header('x') / req.param('x') / ctx.get('x')
      if (REQ_GETTERS.has(method) && obj.type === 'Identifier' && (obj.name === 'req' || obj.name === 'request' || (obj.name === 'ctx' && method === 'get'))) return `${obj.name}.${method}`;
      // new URLSearchParams(…).get('x') / url.searchParams.get('x') / params.get('x') where params = new URLSearchParams(…)
      if ((method === 'get' || method === 'getAll') && this.isSearchParams(obj)) return 'URLSearchParams.get';
    }
    return null;
  }

  private isSearchParams(obj: Node, depth = 0): boolean {
    if (depth > 4) return false;
    if (obj.type === 'NewExpression' && obj.callee?.type === 'Identifier' && obj.callee.name === 'URLSearchParams') return true;
    if ((obj.type === 'MemberExpression' || obj.type === 'OptionalMemberExpression') && propName(obj.property, obj.computed) === 'searchParams') return true;
    if (obj.type === 'Identifier') {
      const b = this.scopes.lookup(obj.name, obj);
      return !!b && b.values.some((v) => v.path.length === 0 && !!unwrap(v.expr) && this.isSearchParams(unwrap(v.expr)!, depth + 1));
    }
    return false;
  }

  /** Is this call a known sanitizer? */
  isSanitizerCall(n: Node): boolean {
    if (n.type !== 'CallExpression' && n.type !== 'OptionalCallExpression' && n.type !== 'NewExpression') return false;
    const callee = this.scopes.resolveCallee(n) ?? '';
    const raw = this.rawPath(n.callee)?.join('.') ?? '';
    const last = raw.slice(raw.lastIndexOf('.') + 1);
    if (SANITIZER_EXACT.has(raw) || SANITIZER_EXACT.has(callee) || SANITIZER_EXACT.has(last)) return true;
    if (SANITIZER_NAME.test(last)) return true;
    if (callee === 'validator' || callee.startsWith('validator.')) return true;
    // x.replace(/[^a-z0-9]/g, '') (allow-list) and x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') (regex escape)
    const c = unwrap(n.callee);
    if (c && (c.type === 'MemberExpression' || c.type === 'OptionalMemberExpression') && /^replace(All)?$/.test(propName(c.property, c.computed) ?? '')) {
      const re = n.arguments[0] as Node | undefined;
      const rep = n.arguments[1] as Node | undefined;
      if (re?.type === 'RegExpLiteral' && /^\[\^/.test(re.pattern as string) && rep?.type === 'StringLiteral' && rep.value === '') return true;
      if (rep?.type === 'StringLiteral' && rep.value === '\\$&') return true;
    }
    return false;
  }

  /** Does `expr` carry user input? See the module comment for levels. */
  taint(expr: Node | null | undefined, opts: TaintOptions = {}): Taint | null {
    return this.walk(expr, false, new Set(), 0, opts);
  }

  private accept(source: string | null, via: boolean, opts: TaintOptions): Taint | null {
    if (!source || (opts.accept && !opts.accept(source))) return null;
    return { level: via ? 'medium' : 'high', source };
  }

  private walk(expr: Node | null | undefined, via: boolean, seen: Set<Binding>, depth: number, opts: TaintOptions): Taint | null {
    const n = unwrap(expr);
    if (!n || depth > MAX_DEPTH) return null;
    const direct = this.directSource(n);
    if (direct) {
      const t = this.accept(direct, via, opts);
      if (t) return t;
    }
    const next = (e: Node | null | undefined, v = via) => this.walk(e, v, seen, depth + 1, opts);
    switch (n.type) {
      case 'Identifier': {
        const b = this.scopes.lookup(n.name, n);
        if (!b || b.kind === 'param' || b.kind === 'import' || b.kind === 'function' || b.kind === 'class' || seen.has(b)) return null;
        seen.add(b);
        let best: Taint | null = null;
        for (const v of b.values) {
          let t: Taint | null = null;
          if (v.path.length) {
            const base = this.rawPath(v.expr);
            t = base ? this.accept(this.sourceOfPath([...base, ...v.path]), true, opts) : null;
          }
          t ??= next(v.expr, true);
          best = better(best, t ? { ...t, level: 'medium' } : null);
          if (best) break;
        }
        return best;
      }
      case 'MemberExpression':
      case 'OptionalMemberExpression': {
        const k = propName(n.property, n.computed);
        if (k === 'length') return null;
        return next(n.object);
      }
      case 'TemplateLiteral': {
        let best: Taint | null = null;
        for (const e of n.expressions as Node[]) {
          best = better(best, next(e));
          if (best?.level === 'high') break;
        }
        return best;
      }
      case 'BinaryExpression':
        return n.operator === '+' ? better(next(n.left), next(n.right)) : null;
      case 'LogicalExpression':
        return n.operator === '&&' ? next(n.right) : better(next(n.left), next(n.right));
      case 'ConditionalExpression':
        return better(next(n.consequent), next(n.alternate));
      case 'SequenceExpression':
        return next((n.expressions as Node[])[n.expressions.length - 1]);
      case 'AssignmentExpression':
        return next(n.right);
      case 'ArrayExpression': {
        let best: Taint | null = null;
        for (const e of n.elements as Array<Node | null>) best = better(best, next(e));
        return best;
      }
      case 'ObjectExpression': {
        let best: Taint | null = null;
        for (const p of n.properties as Node[]) best = better(best, next(p.type === 'SpreadElement' ? p.argument : p.type === 'ObjectProperty' ? p.value : null));
        return best;
      }
      case 'SpreadElement':
        return next(n.argument);
      case 'CallExpression':
      case 'OptionalCallExpression':
      case 'NewExpression': {
        if (this.isSanitizerCall(n)) return null;
        const callee = unwrap(n.callee);
        if (callee && (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression')) {
          const method = propName(callee.property, callee.computed);
          if (method && RECEIVER_METHODS.has(method)) {
            let t = next(callee.object);
            if (method === 'concat' || method === 'join') for (const a of n.arguments as Node[]) t = better(t, next(a));
            return t;
          }
        }
        const name = this.scopes.resolveCallee(n) ?? this.rawPath(n.callee)?.join('.') ?? '';
        if (PROPAGATORS.has(name)) {
          let best: Taint | null = null;
          for (const a of n.arguments as Node[]) best = better(best, next(a));
          return best;
        }
        return null;
      }
      default:
        return null;
    }
  }

  /**
   * Is `expr` a compile-time constant (literal, constant template/concatenation, a `const`
   * bound only to constants, an UPPER_CASE name, `process.env.X`, `__dirname`)?
   */
  isConstant(expr: Node | null | undefined, depth = 0): boolean {
    const n = unwrap(expr);
    if (!n || depth > MAX_DEPTH) return false;
    switch (n.type) {
      case 'StringLiteral':
      case 'NumericLiteral':
      case 'BooleanLiteral':
      case 'NullLiteral':
      case 'BigIntLiteral':
      case 'RegExpLiteral':
        return true;
      case 'TemplateLiteral':
        return (n.expressions as Node[]).every((e) => this.isConstant(e, depth + 1));
      case 'BinaryExpression':
      case 'LogicalExpression':
        return this.isConstant(n.left, depth + 1) && this.isConstant(n.right, depth + 1);
      case 'ConditionalExpression':
        return this.isConstant(n.consequent, depth + 1) && this.isConstant(n.alternate, depth + 1);
      case 'UnaryExpression':
        return n.operator === 'typeof' || this.isConstant(n.argument, depth + 1);
      case 'Identifier': {
        if (n.name === 'undefined' || n.name === '__dirname' || n.name === '__filename') return true;
        if (/^[A-Z][A-Z0-9_]+$/.test(n.name)) return true;
        const b = this.scopes.lookup(n.name, n);
        if (!b || b.kind !== 'const' || !b.values.length) return false;
        return b.values.every((v) => v.path.length === 0 && this.isConstant(v.expr, depth + 1));
      }
      case 'MemberExpression':
      case 'OptionalMemberExpression': {
        const p = this.rawPath(n);
        if (p && p[0] === 'process' && p[1] === 'env') return true;
        if (p && p[0] === 'import' && p[1] === 'meta') return true;
        const obj = unwrap(n.object);
        // CONFIG.table, QUERIES.byId, a const object literal of constants
        if (!n.computed && obj?.type === 'Identifier') {
          if (/^[A-Z][A-Z0-9_]+$/.test(obj.name)) return true;
          const b = this.scopes.lookup(obj.name, obj);
          if (b?.kind === 'const' && b.values.length === 1 && b.values[0]!.path.length === 0) {
            const v = unwrap(b.values[0]!.expr);
            if (v?.type === 'ObjectExpression') return (v.properties as Node[]).every((p2) => p2.type === 'ObjectProperty' && this.isConstant(p2.value, depth + 1));
          }
        }
        return false;
      }
      case 'MetaProperty':
        return true;
      default:
        return false;
    }
  }

  /** Constant, or the result of a sanitizer (parseInt(x), escape(x), …). */
  isSafe(expr: Node | null | undefined): boolean {
    const n = unwrap(expr);
    if (!n) return true;
    if (this.isConstant(n)) return true;
    if ((n.type === 'CallExpression' || n.type === 'OptionalCallExpression') && this.isSanitizerCall(n)) return true;
    if (n.type === 'TemplateLiteral') return (n.expressions as Node[]).every((e) => this.isSafe(e));
    if (n.type === 'BinaryExpression' && n.operator === '+') return this.isSafe(n.left) && this.isSafe(n.right);
    if (n.type === 'BinaryExpression' || n.type === 'UnaryExpression') return n.operator !== '+';
    return false;
  }

  /**
   * Taint level as a confidence; with `hotspot`, a non-constant, unsanitized value with no
   * known source is `low`. Null when nothing should be reported.
   */
  confidence(expr: Node | null | undefined, opts: TaintOptions & { hotspot?: boolean } = {}): Confidence | null {
    const t = this.taint(expr, opts);
    if (t) return t.level;
    if (opts.hotspot && !this.isSafe(expr)) return 'low';
    return null;
  }
}
