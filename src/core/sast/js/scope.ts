import { isFunction, isNode, unwrap, type Node, type WalkIndex } from './walk.js';

/**
 * A deliberately small scope model: one scope per function (plus the program). Block
 * scopes are folded into their function, which is imprecise only when two blocks in one
 * function declare the same name — acceptable for the local, "taint-lite" analysis the
 * rules do. Every binding records the values ever assigned to it (declaration initializer
 * and later `=`/`+=` right-hand sides; flow-insensitive) and, for imports and `require`,
 * which module member it aliases.
 */

export interface BindingValue {
  /** The right-hand side expression. */
  expr: Node;
  /** For destructuring: the property path taken from `expr` (`const { query: { id } } = req` → ['query','id']). */
  path: string[];
}

export interface Binding {
  name: string;
  kind: 'param' | 'var' | 'let' | 'const' | 'function' | 'class' | 'import' | 'catch' | 'implicit';
  /** The identifier that declares it. */
  id: Node;
  values: BindingValue[];
  /** `import { exec as run } from 'child_process'` → ['child_process','exec']. Namespace/default imports: [module]. */
  alias?: string[];
  scope: Scope;
}

export interface Scope {
  node: Node;
  parent: Scope | null;
  bindings: Map<string, Binding>;
}

/** Module specifier → path segments: `node:fs/promises` → ['fs','promises'], `@scope/pkg/x` → ['@scope/pkg','x']. */
export function modulePath(spec: string): string[] {
  const s = spec.startsWith('node:') ? spec.slice(5) : spec;
  const parts = s.split('/').filter(Boolean);
  if (s.startsWith('@') && parts.length >= 2) return [`${parts[0]}/${parts[1]}`, ...parts.slice(2)];
  return parts;
}

const stringLit = (n: Node | null | undefined): string | null => {
  if (!n) return null;
  if (n.type === 'StringLiteral') return n.value as string;
  if (n.type === 'TemplateLiteral' && n.expressions.length === 0) return (n.quasis[0]?.value?.cooked as string | undefined) ?? null;
  return null;
};

/** `require('x')` / `import('x')` → the module path, else null. */
export function requiredModule(n: Node | null | undefined): string[] | null {
  const u = unwrap(n);
  if (!u) return null;
  if (u.type === 'CallExpression' && u.callee?.type === 'Identifier' && u.callee.name === 'require' && u.arguments.length === 1) {
    const s = stringLit(u.arguments[0]);
    return s === null ? null : modulePath(s);
  }
  if (u.type === 'ImportExpression') {
    const s = stringLit(u.source);
    return s === null ? null : modulePath(s);
  }
  return null;
}

/** The name of a non-computed (or string-literal computed) property key. */
export function propName(key: Node | null | undefined, computed = false): string | null {
  if (!key) return null;
  if (!computed && (key.type === 'Identifier' || key.type === 'PrivateName')) return key.type === 'PrivateName' ? `#${key.id?.name}` : (key.name as string);
  return stringLit(key) ?? (key.type === 'NumericLiteral' ? String(key.value) : null);
}

export class ScopeModel {
  readonly program: Scope;
  private readonly scopes = new Map<Node, Scope>();
  private readonly fnCache = new Map<Node, Node>();

  constructor(
    private readonly index: WalkIndex,
    root: Node,
  ) {
    const programNode = (root.type === 'File' ? root.program : root) as Node;
    this.program = { node: programNode, parent: null, bindings: new Map() };
    this.scopes.set(programNode, this.program);
    this.build();
  }

  parent(n: Node): Node | null {
    return this.index.parents.get(n) ?? null;
  }

  /** The function (or Program) whose body contains `n`. A function's own params belong to it. */
  functionOf(n: Node): Node {
    const cached = this.fnCache.get(n);
    if (cached) return cached;
    const seen: Node[] = [];
    let cur: Node | null = this.parent(n);
    let result: Node = this.program.node;
    while (cur) {
      const hit = this.fnCache.get(cur);
      if (hit) {
        result = isFunction(cur) ? cur : hit;
        break;
      }
      seen.push(cur);
      if (isFunction(cur) || cur.type === 'Program') {
        result = cur;
        break;
      }
      cur = this.parent(cur);
    }
    this.fnCache.set(n, result);
    // Memoize the path: every node strictly inside `result` maps to it.
    for (const s of seen) if (s !== result) this.fnCache.set(s, result);
    return result;
  }

  scopeOf(n: Node): Scope {
    const fn = isFunction(n) ? n : this.functionOf(n);
    return this.scopeFor(fn);
  }

  private scopeFor(fn: Node): Scope {
    let s = this.scopes.get(fn);
    if (!s) {
      const parent = fn.type === 'Program' ? null : this.scopeOf(this.parent(fn) ?? this.program.node);
      s = { node: fn, parent, bindings: new Map() };
      this.scopes.set(fn, s);
    }
    return s;
  }

  /** Find the binding an identifier (by name, from the position of `at`) refers to. */
  lookup(name: string, at: Node): Binding | null {
    for (let s: Scope | null = this.scopeOf(at); s; s = s.parent) {
      const b = s.bindings.get(name);
      if (b) return b;
    }
    return null;
  }

  private declare(scope: Scope, id: Node, kind: Binding['kind'], value?: BindingValue): Binding {
    const name = id.name as string;
    let b = scope.bindings.get(name);
    if (!b) {
      b = { name, kind, id, values: [], scope };
      scope.bindings.set(name, b);
    }
    if (value) b.values.push(value);
    return b;
  }

  /** Declare every identifier in a binding pattern; `value` is the whole right-hand side. */
  private declarePattern(scope: Scope, pattern: Node | null | undefined, kind: Binding['kind'], value: Node | null, path: string[]): void {
    const p = pattern;
    if (!p) return;
    switch (p.type) {
      case 'Identifier':
        this.declare(scope, p, kind, value ? { expr: value, path } : undefined);
        return;
      case 'AssignmentPattern':
        this.declarePattern(scope, p.left, kind, value, path);
        if (p.right) this.declarePattern(scope, p.left, kind, p.right, []);
        return;
      case 'ObjectPattern':
        for (const prop of p.properties as Node[]) {
          if (prop.type === 'RestElement') this.declarePattern(scope, prop.argument, kind, value, path);
          else {
            const k = propName(prop.key, prop.computed);
            this.declarePattern(scope, prop.value, kind, value, k === null ? [...path, '*'] : [...path, k]);
          }
        }
        return;
      case 'ArrayPattern':
        for (const el of p.elements as Array<Node | null>) this.declarePattern(scope, el, kind, value, [...path, '*']);
        return;
      case 'RestElement':
        this.declarePattern(scope, p.argument, kind, value, path);
        return;
      case 'TSParameterProperty':
        this.declarePattern(scope, p.parameter, kind, value, path);
        return;
      default:
        return;
    }
  }

  private build(): void {
    for (const n of this.index.all) {
      switch (n.type) {
        case 'FunctionDeclaration':
        case 'FunctionExpression':
        case 'ArrowFunctionExpression':
        case 'ObjectMethod':
        case 'ClassMethod':
        case 'ClassPrivateMethod': {
          const own = this.scopeFor(n);
          if (n.type === 'FunctionDeclaration' && n.id) this.declare(this.scopeOf(this.parent(n) ?? this.program.node), n.id, 'function');
          if (n.type === 'FunctionExpression' && n.id) this.declare(own, n.id, 'function');
          for (const param of (n.params as Node[]) ?? []) this.declarePattern(own, param, 'param', null, []);
          break;
        }
        case 'ClassDeclaration':
          if (n.id) this.declare(this.scopeOf(n), n.id, 'class');
          break;
        case 'VariableDeclarator': {
          const decl = this.parent(n);
          const kind = (decl?.kind === 'let' || decl?.kind === 'const' ? decl.kind : 'var') as Binding['kind'];
          const scope = this.scopeOf(n);
          this.declarePattern(scope, n.id, kind, n.init ?? null, []);
          // require('m') / require('m').a / await import('m') → alias
          const init = unwrap(n.init);
          const mod = this.modulePathOf(init);
          if (mod) this.aliasPattern(scope, n.id, mod);
          break;
        }
        case 'ImportDeclaration': {
          const source = stringLit(n.source);
          if (source === null) break;
          const mod = modulePath(source);
          for (const spec of n.specifiers as Node[]) {
            const b = this.declare(this.program, spec.local, 'import');
            if (spec.type === 'ImportSpecifier') {
              const imported = propName(spec.imported) ?? spec.local.name;
              b.alias = imported === 'default' ? mod : [...mod, imported];
            } else b.alias = mod; // namespace or default: treated as the module itself
          }
          break;
        }
        case 'TSImportEqualsDeclaration': {
          const ref = n.moduleReference;
          const s = ref?.type === 'TSExternalModuleReference' ? stringLit(ref.expression) : null;
          if (s !== null && n.id) this.declare(this.program, n.id, 'import').alias = modulePath(s);
          break;
        }
        case 'CatchClause':
          if (n.param) this.declarePattern(this.scopeOf(n), n.param, 'catch', null, []);
          break;
        default:
          break;
      }
    }
    // Assignments after declarations (so they attach to the declared binding).
    for (const n of this.index.byType.get('AssignmentExpression') ?? []) {
      if (n.operator !== '=' && n.operator !== '+=' && n.operator !== '||=' && n.operator !== '??=') continue;
      const left = n.left as Node;
      if (left.type === 'Identifier') {
        const b = this.lookup(left.name, n) ?? this.declare(this.program, left, 'implicit');
        b.values.push({ expr: n.right, path: [] });
      } else if (left.type === 'ObjectPattern' || left.type === 'ArrayPattern') {
        // ({ a } = req.query): attach to existing bindings where possible.
        const tmp: Scope = { node: n, parent: null, bindings: new Map() };
        this.declarePattern(tmp, left, 'implicit', n.right, []);
        for (const [name, tb] of tmp.bindings) {
          const b = this.lookup(name, n) ?? this.declare(this.program, tb.id, 'implicit');
          b.values.push(...tb.values);
        }
      }
    }
  }

  /** require('m') / require('m').x.y / import('m') → ['m', 'x', 'y']. */
  private modulePathOf(init: Node | null): string[] | null {
    if (!init) return null;
    const direct = requiredModule(init);
    if (direct) return direct;
    if ((init.type === 'MemberExpression' || init.type === 'OptionalMemberExpression') && !init.computed) {
      const base = this.modulePathOf(unwrap(init.object));
      const k = propName(init.property);
      return base && k ? [...base, k] : null;
    }
    return null;
  }

  private aliasPattern(scope: Scope, pattern: Node, mod: string[]): void {
    if (pattern.type === 'Identifier') {
      const b = scope.bindings.get(pattern.name);
      if (b) b.alias = mod;
    } else if (pattern.type === 'ObjectPattern') {
      for (const prop of pattern.properties as Node[]) {
        if (prop.type !== 'ObjectProperty') continue;
        const k = propName(prop.key, prop.computed);
        const target = prop.value?.type === 'AssignmentPattern' ? prop.value.left : prop.value;
        if (k && target) this.aliasPattern(scope, target, k === 'default' ? mod : [...mod, k]);
      }
    }
  }

  /**
   * The dotted path an expression names, with import/require aliases resolved:
   * `run` (imported as exec from child_process) → ['child_process','exec'];
   * `cp.exec` → ['child_process','exec']; `db.query` → ['db','query'];
   * `require('fs').readFile` → ['fs','readFile']. Null for anything else.
   */
  resolvePath(expr: Node | null | undefined, depth = 0): string[] | null {
    const n = unwrap(expr);
    if (!n || depth > 8) return null;
    switch (n.type) {
      case 'Identifier': {
        const b = this.lookup(n.name, n);
        if (b?.alias) return b.alias;
        // const exec = cp.exec / const run = exec  → follow a single, simple initializer
        if (b && (b.kind === 'const' || b.kind === 'let' || b.kind === 'var') && b.values.length === 1 && b.values[0]!.path.length === 0) {
          const v = unwrap(b.values[0]!.expr);
          if (v && (v.type === 'Identifier' || v.type === 'MemberExpression' || v.type === 'OptionalMemberExpression')) {
            const p = this.resolvePath(v, depth + 1);
            if (p && this.isModuleRooted(v, depth + 1)) return p;
          }
          // const run = util.promisify(cp.exec) → child_process.exec
          if (v && v.type === 'CallExpression' && v.arguments.length === 1) {
            const fn = this.resolvePath(v.callee, depth + 1)?.join('.');
            if ((fn === 'util.promisify' || fn === 'promisify') && this.isModuleRooted(v.arguments[0], depth + 1)) {
              const p = this.resolvePath(v.arguments[0], depth + 1);
              if (p) return p;
            }
          }
        }
        return [n.name];
      }
      case 'ThisExpression':
        return ['this'];
      case 'Super':
        return ['super'];
      case 'MemberExpression':
      case 'OptionalMemberExpression': {
        const base = requiredModule(n.object) ?? this.resolvePath(n.object, depth + 1);
        const k = propName(n.property, n.computed);
        return base && k !== null ? [...base, k] : null;
      }
      case 'CallExpression':
      case 'ImportExpression':
        return requiredModule(n);
      default:
        return null;
    }
  }

  /** Whether an identifier/member chain starts at an imported or required module. */
  isModuleRooted(expr: Node | null | undefined, depth = 0): boolean {
    let n = unwrap(expr);
    while (n && (n.type === 'MemberExpression' || n.type === 'OptionalMemberExpression')) n = unwrap(n.object);
    if (!n || depth > 8) return false;
    if (requiredModule(n)) return true;
    if (n.type !== 'Identifier') return false;
    const b = this.lookup(n.name, n);
    if (!b) return false;
    if (b.alias) return true;
    if (b.values.length === 1 && b.values[0]!.path.length === 0) {
      const v = unwrap(b.values[0]!.expr);
      if (v && (v.type === 'Identifier' || v.type === 'MemberExpression' || v.type === 'OptionalMemberExpression')) return this.isModuleRooted(v, depth + 1);
    }
    return false;
  }

  /** `cp.exec(...)` → 'child_process.exec'; `new Function(...)` → 'Function'. */
  resolveCallee(call: Node): string | null {
    if (call.type === 'TaggedTemplateExpression') return this.resolvePath(call.tag)?.join('.') ?? null;
    if (!isNode(call.callee)) return null;
    return this.resolvePath(call.callee)?.join('.') ?? null;
  }
}
