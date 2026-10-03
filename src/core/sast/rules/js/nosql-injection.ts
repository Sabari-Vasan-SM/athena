import type { Confidence } from '../../../findings/finding.js';
import { bestConf, collector, jsRule, methodName, objectOf, OWASP, propName, receiver, unwrap, type JsFile, type Node } from './util.js';

const QUERY_METHODS = new Set([
  'find',
  'findOne',
  'findOneAndUpdate',
  'findOneAndDelete',
  'findOneAndReplace',
  'findOneAndRemove',
  'updateOne',
  'updateMany',
  'deleteOne',
  'deleteMany',
  'replaceOne',
  'countDocuments',
  'count',
  'exists',
  'where',
  'remove',
]);

/** Request data that can be an object (JSON body, qs-parsed query): `{"$ne": null}` turns a value into an operator. */
const OBJECT_SOURCES = /^(req|request)\.(body|query)$|^ctx\.request\.(body|query)$|^ctx\.query$|^event\.body$/;

/**
 * Taint that preserves "may be an object": only plain member reads and locals bound to them
 * (no strings built by templates, String(), concatenation — those can't carry operators).
 */
function objectTaint(file: JsFile, expr: Node | null | undefined, via = false, depth = 0): Confidence | null {
  const n = unwrap(expr);
  if (!n || depth > 6) return null;
  if (n.type === 'MemberExpression' || n.type === 'OptionalMemberExpression') {
    const p = file.taintLite.rawPath(n);
    const s = p && file.taintLite.sourceOfPath(p);
    return s && OBJECT_SOURCES.test(s) ? (via ? 'medium' : 'high') : null;
  }
  if (n.type === 'CallExpression' && file.resolveCallee(n) === 'JSON.parse') {
    const t = file.taint(n.arguments[0], { accept: (s) => OBJECT_SOURCES.test(s) });
    return t ? (via ? 'medium' : t.level) : null;
  }
  if (n.type === 'Identifier') {
    const b = file.scopes.lookup(n.name as string, n);
    if (!b || b.kind === 'param' || b.kind === 'import') return null;
    for (const v of b.values) {
      if (v.path.length) {
        const base = file.taintLite.rawPath(v.expr);
        const s = base && file.taintLite.sourceOfPath([...base, ...v.path]);
        if (s && OBJECT_SOURCES.test(s)) return 'medium';
        if (objectTaint(file, v.expr, true, depth + 1)) return 'medium';
      } else if (objectTaint(file, v.expr, true, depth + 1)) return 'medium';
    }
  }
  return null;
}

export const nosqlInjection = jsRule(
  {
    id: 'sast/js/nosql-injection',
    title: 'NoSQL injection',
    description:
      "A MongoDB/Mongoose query uses request data as a filter value (or a $where expression). JSON bodies and query strings can carry objects such as {\"$ne\": null}, which turn a value comparison into an operator and can bypass checks like login.",
    help: 'Cast filter values to the expected type (String(x), Number(x)), validate request bodies with a schema, or enable mongoose sanitizeFilter / express-mongo-sanitize. Never build $where expressions from input.',
    cwe: ['CWE-943'],
    owasp: [OWASP.injection],
    severity: 'high',
    confidence: 'high',
    prefilter: ['find', 'where', 'update', 'delete', 'count', 'exists', 'remove', 'replaceOne'],
  },
  (file) => {
    const c = collector();
    for (const call of file.ofType('CallExpression', 'OptionalCallExpression')) {
      const m = methodName(call);
      if (!m || !QUERY_METHODS.has(m) || !receiver(call)) continue;
      const arg = (call.arguments as Node[])[0];
      const obj = objectOf(file, arg);
      let conf: Confidence | null = null;
      if (obj) {
        for (const p of obj.properties as Node[]) {
          if (p.type === 'SpreadElement') conf = bestConf(conf, objectTaint(file, p.argument));
          if (p.type !== 'ObjectProperty') continue;
          const key = propName(p.key, p.computed);
          if (key === '$where') continue; // handled below
          if (unwrap(p.value)?.type === 'ObjectExpression') continue; // { $eq: x } etc.: explicit operator
          conf = bestConf(conf, objectTaint(file, p.value));
        }
        if (conf && unwrap(arg)?.type === 'Identifier' && conf === 'high') conf = 'medium';
      } else conf = objectTaint(file, arg);
      if (conf) c.push(file.at(call, { confidence: conf }));
    }
    // { $where: `this.owner == '${name}'` }
    for (const p of file.ofType('ObjectProperty')) {
      if (propName(p.key, p.computed) !== '$where') continue;
      const v = unwrap(p.value);
      if (!v || v.type === 'FunctionExpression' || v.type === 'ArrowFunctionExpression') continue;
      const conf = file.confidence(v, { hotspot: true });
      if (conf) c.push(file.at(p, { confidence: conf, message: 'A MongoDB $where expression is built from non-constant data; $where runs JavaScript on the database server.' }));
    }
    return c.out;
  },
);
