import { parseJs } from '../sast/js/parse.js';
import { isNode, type Node } from '../sast/js/walk.js';

export const QUALITY_THRESHOLDS = {
  cyclomatic: { medium: 15, high: 25 },
  cognitive: { medium: 15, high: 25 },
  functionLines: { medium: 80, high: 150 },
  fileLines: { medium: 500, high: 1000 },
  duplicateTokens: 50,
} as const;

export interface FunctionMetrics {
  name: string;
  line: number;
  endLine: number;
  lines: number;
  cyclomatic: number;
  cognitive: number;
}

export interface FileQualityMetrics {
  lines: number;
  functions: FunctionMetrics[];
}

const FN_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ObjectMethod',
  'ClassMethod',
  'ClassPrivateMethod',
]);

const SKIP_KEYS = new Set(['loc', 'start', 'end', 'range', 'extra', 'comments', 'leadingComments', 'trailingComments', 'innerComments', 'errors', 'tokens', 'typeAnnotation', 'typeParameters', 'typeArguments', 'returnType']);

function functionName(n: Node, parent?: Node): string {
  if (n.id && typeof n.id.name === 'string') return n.id.name;
  if (n.key && typeof n.key.name === 'string') return n.key.name;
  if (parent?.type === 'VariableDeclarator' && parent.id && typeof parent.id.name === 'string') return parent.id.name;
  if (parent?.type === 'AssignmentExpression' && parent.left?.type === 'Identifier') return parent.left.name;
  if (parent?.type === 'ObjectProperty' && parent.key && typeof parent.key.name === 'string') return parent.key.name;
  return '<anonymous>';
}

function measureFunction(fnNode: Node): { cyclomatic: number; cognitive: number } {
  let cyclomatic = 1;
  let cognitive = 0;

  const visit = (n: Node, nesting: number, lastLogicalOp: string | null): void => {
    // Nested functions are measured independently.
    if (n !== fnNode && FN_TYPES.has(n.type)) return;

    let nextNesting = nesting;
    let nextLogicalOp: string | null = null;

    switch (n.type) {
      case 'IfStatement': {
        cyclomatic++;
        cognitive += 1 + nesting;
        if (n.test && isNode(n.test)) visit(n.test, nesting, null);
        if (n.consequent && isNode(n.consequent)) visit(n.consequent, nesting + 1, null);
        if (n.alternate && isNode(n.alternate)) {
          if (n.alternate.type === 'IfStatement') {
            // `else if` increments without extra nesting penalty on the branch itself
            visit(n.alternate, nesting, null);
          } else {
            cognitive += 1;
            visit(n.alternate, nesting + 1, null);
          }
        }
        return;
      }
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement':
      case 'WhileStatement':
      case 'DoWhileStatement':
        cyclomatic++;
        cognitive += 1 + nesting;
        nextNesting = nesting + 1;
        break;
      case 'CatchClause':
        cyclomatic++;
        cognitive += 1 + nesting;
        nextNesting = nesting + 1;
        break;
      case 'SwitchStatement':
        cognitive += 1 + nesting;
        nextNesting = nesting + 1;
        break;
      case 'SwitchCase':
        if (n.test) cyclomatic++;
        break;
      case 'ConditionalExpression':
        cyclomatic++;
        cognitive += 1 + nesting;
        nextNesting = nesting + 1;
        break;
      case 'LogicalExpression': {
        const op = typeof n.operator === 'string' ? n.operator : '';
        if (op === '&&' || op === '||' || op === '??') {
          cyclomatic++;
          if (op !== lastLogicalOp) cognitive++;
          nextLogicalOp = op;
        }
        break;
      }
      case 'BreakStatement':
      case 'ContinueStatement':
        if (n.label) cognitive++;
        break;
    }

    for (const key of Object.keys(n)) {
      if (SKIP_KEYS.has(key)) continue;
      const val = n[key];
      if (Array.isArray(val)) {
        for (const item of val) {
          if (isNode(item)) visit(item, nextNesting, nextLogicalOp);
        }
      } else if (isNode(val)) {
        visit(val, nextNesting, nextLogicalOp);
      }
    }
  };

  visit(fnNode, 0, null);
  return { cyclomatic, cognitive };
}

/**
 * Compute file line count and per-function cyclomatic/cognitive complexity & length
 * for a JS/TS file. Returns null when the file cannot be parsed.
 */
export function analyzeJsQuality(relPath: string, text: string): FileQualityMetrics | null {
  const parsed = parseJs(relPath, text);
  if (!parsed) return null;
  const lines = text.split('\n').length;
  const functions: FunctionMetrics[] = [];

  const walk = (n: Node, parent?: Node): void => {
    if (FN_TYPES.has(n.type)) {
      const startLine = n.loc?.start.line ?? 1;
      const endLine = n.loc?.end.line ?? startLine;
      const { cyclomatic, cognitive } = measureFunction(n);
      functions.push({
        name: functionName(n, parent),
        line: startLine,
        endLine,
        lines: Math.max(1, endLine - startLine + 1),
        cyclomatic,
        cognitive,
      });
    }
    for (const key of Object.keys(n)) {
      if (SKIP_KEYS.has(key)) continue;
      const val = n[key];
      if (Array.isArray(val)) {
        for (const item of val) {
          if (isNode(item)) walk(item, n);
        }
      } else if (isNode(val)) {
        walk(val, n);
      }
    }
  };

  walk(parsed.ast);
  return { lines, functions };
}
