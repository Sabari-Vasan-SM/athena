import type { Confidence } from '../../../findings/finding.js';
import { bestConf, calls, collector, jsRule, methodName, OWASP, receiver, type JsFile, type Node, unwrap } from './util.js';

const SINKS = new Set([
  'query',
  'execute',
  'raw',
  'whereRaw',
  'orWhereRaw',
  'andWhereRaw',
  'havingRaw',
  'joinRaw',
  'orderByRaw',
  'groupByRaw',
  'selectRaw',
  '$queryRawUnsafe',
  '$executeRawUnsafe',
  'queryRawUnsafe',
  'executeRawUnsafe',
  'unsafe',
  'prepare',
  'all',
  'get',
  'run',
  'each',
  'exec',
]);

/** Looks like SQL (the constant parts of the string). */
const SQL = /\bselect\b[\s\S]*?\bfrom\b|\binsert\s+into\b|\bupdate\s+[\w."`[\]]+\s+set\b|\bdelete\s+from\b|\bwhere\s|\border\s+by\b|\bdrop\s+table\b|\bcreate\s+table\b|\btruncate\s+table\b/i;

interface Built {
  text: string;
  dynamic: Node[];
  via: boolean;
}

/** The constant text and the non-constant parts of a string built by template literal or `+`. */
function built(file: JsFile, expr: Node | null | undefined, depth = 0): Built | null {
  const n = unwrap(expr);
  if (!n || depth > 4) return null;
  if (n.type === 'TemplateLiteral') {
    const dynamic: Node[] = [];
    let text = '';
    n.quasis.forEach((q: Node, i: number) => {
      text += (q.value.cooked as string | null) ?? '';
      const e = n.expressions[i] as Node | undefined;
      if (!e) return;
      const v = file.stringValue(e);
      if (v !== null) text += v;
      else {
        text += ' ? ';
        if (!file.isSafe(e)) dynamic.push(e);
      }
    });
    return { text, dynamic, via: false };
  }
  if (n.type === 'BinaryExpression' && n.operator === '+') {
    const parts: Node[] = [];
    const flatten = (x: Node) => {
      const u = unwrap(x)!;
      if (u.type === 'BinaryExpression' && u.operator === '+') {
        flatten(u.left);
        flatten(u.right);
      } else parts.push(u);
    };
    flatten(n);
    let text = '';
    const dynamic: Node[] = [];
    for (const p of parts) {
      const v = file.stringValue(p);
      if (v !== null) text += v;
      else if (p.type === 'TemplateLiteral') {
        const inner = built(file, p, depth + 1)!;
        text += inner.text;
        dynamic.push(...inner.dynamic);
      } else {
        text += ' ? ';
        if (!file.isSafe(p)) dynamic.push(p);
      }
    }
    return { text, dynamic, via: false };
  }
  if (n.type === 'Identifier') {
    const b = file.scopes.lookup(n.name as string, n);
    if (!b || b.kind === 'param' || b.kind === 'import' || !b.values.length) return null;
    // let sql = 'SELECT …'; sql += ' AND x = ' + y; → all pieces together
    let text = '';
    const dynamic: Node[] = [];
    let any = false;
    for (const v of b.values) {
      if (v.path.length) return null;
      const sv = file.stringValue(v.expr);
      if (sv !== null) {
        text += sv;
        any = true;
        continue;
      }
      const inner = built(file, v.expr, depth + 1);
      if (!inner) continue;
      any = true;
      text += inner.text;
      dynamic.push(...inner.dynamic);
    }
    return any ? { text, dynamic, via: true } : null;
  }
  return null;
}

export const sqlInjection = jsRule(
  {
    id: 'sast/js/sql-injection',
    title: 'SQL injection',
    description:
      'An SQL statement is built by concatenating or interpolating values into the query string and passed to a database call (query/execute/raw, knex.raw, sequelize.query, Prisma $queryRawUnsafe, …). User input in it can change the meaning of the query.',
    help: "Use parameterized queries: placeholders ('… WHERE id = $1' / '?') with the values passed separately, or a tagged template such as sql`…` / Prisma $queryRaw`…` that parameterizes for you. Never build SQL text from request data.",
    cwe: ['CWE-89'],
    owasp: [OWASP.injection],
    severity: 'high',
    confidence: 'high',
    prefilter: ['query', 'execute', 'raw', 'Raw', 'unsafe', 'prepare', '.all(', '.get(', '.run(', '.each(', '.exec('],
  },
  (file) => {
    const c = collector();
    for (const call of calls(file)) {
      const m = methodName(call);
      if (!m || !SINKS.has(m)) continue;
      const recv = receiver(call);
      if (!recv) continue;
      const resolved = file.resolveCallee(call) ?? '';
      if (resolved.startsWith('child_process.') || resolved.startsWith('shelljs.')) continue;
      const b = built(file, (call.arguments as Node[])[0]);
      // Raw-fragment APIs (whereRaw, $queryRawUnsafe, sql.unsafe) take SQL by definition; others must look like SQL.
      const rawApi = /Raw$|Unsafe$|^unsafe$/.test(m);
      if (!b || !b.dynamic.length || (!rawApi && !SQL.test(b.text))) continue;
      let conf: Confidence | null = null;
      for (const d of b.dynamic) conf = bestConf(conf, file.confidence(d, { hotspot: true }));
      if (!conf) continue;
      if (b.via && conf === 'high') conf = 'medium';
      c.push(file.at(call, { confidence: conf, ...(conf === 'low' ? { message: 'An SQL query is built from non-constant values instead of parameters; check that no user input can reach it.' } : {}) }));
    }
    return c.out;
  },
);
