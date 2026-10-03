/**
 * A small AST walker for Babel's AST (no @babel/traverse): one pass that records every
 * node in source order, an index by node type and parent links. Rules query the index
 * (`ofType`) instead of walking the tree themselves, so 20+ rules cost one traversal.
 */

/** A Babel AST node, loosely typed (rules inspect shapes defensively). */
export type Node = { type: string; start?: number | null; end?: number | null; loc?: NodeLoc | null; [k: string]: any };
export interface NodeLoc {
  start: { line: number; column: number };
  end: { line: number; column: number };
}

export const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as Node).type === 'string';

/** Keys that never hold runtime code (positions, comments, TypeScript types). */
const SKIP_KEYS = new Set([
  'loc',
  'start',
  'end',
  'range',
  'extra',
  'comments',
  'leadingComments',
  'trailingComments',
  'innerComments',
  'errors',
  'tokens',
  'typeAnnotation',
  'typeParameters',
  'typeArguments',
  'returnType',
  'superTypeParameters',
  'superTypeArguments',
  'implements',
  'predicate',
]);

/** Node types that are pure TypeScript type syntax (nothing to analyze below them). */
const isTypeOnly = (n: Node): boolean =>
  n.type === 'TSInterfaceDeclaration' || n.type === 'TSTypeAliasDeclaration' || n.type === 'TSDeclareFunction' || (n.type.startsWith('TS') && n.type.endsWith('Keyword'));

export interface WalkIndex {
  /** Every node in source (pre-)order. */
  all: Node[];
  byType: Map<string, Node[]>;
  parents: Map<Node, Node>;
}

/** Index a tree in one iterative pre-order pass (no recursion: deep trees can't overflow the stack). */
export function indexTree(root: Node): WalkIndex {
  const all: Node[] = [];
  const byType = new Map<string, Node[]>();
  const parents = new Map<Node, Node>();
  const stack: Node[] = [root];
  while (stack.length) {
    const n = stack.pop()!;
    all.push(n);
    let list = byType.get(n.type);
    if (!list) byType.set(n.type, (list = []));
    list.push(n);
    if (isTypeOnly(n)) continue;
    // Push children in reverse so they pop in source order.
    const children: Node[] = [];
    for (const key of Object.keys(n)) {
      if (SKIP_KEYS.has(key)) continue;
      const v = n[key];
      if (Array.isArray(v)) {
        for (const c of v) if (isNode(c)) children.push(c);
      } else if (isNode(v)) children.push(v);
    }
    for (let i = children.length - 1; i >= 0; i--) {
      parents.set(children[i]!, n);
      stack.push(children[i]!);
    }
  }
  return { all, byType, parents };
}

/**
 * Visit `root` and its descendants (pre-order) with ancestors available. Return `false`
 * from `enter` to skip a node's children. For whole-file queries prefer the index.
 */
export function walk(root: Node, enter: (node: Node, parent: Node | null, ancestors: readonly Node[]) => boolean | void): void {
  const ancestors: Node[] = [];
  const visit = (n: Node, parent: Node | null): void => {
    if (enter(n, parent, ancestors) === false || isTypeOnly(n)) return;
    ancestors.push(n);
    for (const key of Object.keys(n)) {
      if (SKIP_KEYS.has(key)) continue;
      const v = n[key];
      if (Array.isArray(v)) {
        for (const c of v) if (isNode(c)) visit(c, n);
      } else if (isNode(v)) visit(v, n);
    }
    ancestors.pop();
  };
  visit(root, null);
}

export const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'ObjectMethod', 'ClassMethod', 'ClassPrivateMethod']);
export const isFunction = (n: Node): boolean => FUNCTION_TYPES.has(n.type);

/** Strip wrappers that don't change a value: TS assertions, non-null, parentheses, `await`. */
export function unwrap(n: Node | null | undefined): Node | null {
  let cur = n ?? null;
  while (cur) {
    switch (cur.type) {
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'TSNonNullExpression':
      case 'TSTypeAssertion':
      case 'TSInstantiationExpression':
      case 'ParenthesizedExpression':
      case 'AwaitExpression':
        cur = (cur.expression ?? cur.argument) as Node;
        continue;
      default:
        return cur;
    }
  }
  return null;
}
