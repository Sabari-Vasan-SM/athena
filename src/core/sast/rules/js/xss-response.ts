import { calls, collector, functionText, isResponseName, jsRule, methodName, OWASP, receiver, unwrap, type JsFile, type Node } from './util.js';

/** A response body that Express would send as a string (text/html), not serialize as JSON. */
function stringShaped(file: JsFile, expr: Node | null | undefined, depth = 0): boolean {
  const n = unwrap(expr);
  if (!n || depth > 5) return false;
  switch (n.type) {
    case 'TemplateLiteral':
      return n.expressions.length > 0;
    case 'BinaryExpression':
      return n.operator === '+';
    case 'MemberExpression':
    case 'OptionalMemberExpression': {
      // req.query.name (a value) — not req.body/req.query as a whole (an object → JSON)
      const p = file.taintLite.rawPath(n);
      return !!p && p.length >= 3;
    }
    case 'CallExpression':
    case 'OptionalCallExpression':
      return !!file.taintLite.directSource(n) || /^(String|decodeURIComponent|decodeURI)$/.test(file.resolveCallee(n) ?? '') || /^(toString|trim|replace|slice|substring|concat|join|toUpperCase|toLowerCase)$/.test(methodName(n) ?? '');
    case 'Identifier': {
      const b = file.scopes.lookup(n.name as string, n);
      if (!b || b.kind === 'param' || b.kind === 'import') return false;
      return b.values.some((v) => (v.path.length ? true : stringShaped(file, v.expr, depth + 1)));
    }
    default:
      return false;
  }
}

/** The handler sets a non-HTML content type. */
const NON_HTML = /\.(type|contentType)\(\s*['"`](json|application\/json|text\/plain|txt|text|plain)['"`]|content-type['"`]\s*,\s*['"`](application\/json|text\/plain)|\.json\(/i;

export const xssResponse = jsRule(
  {
    id: 'sast/js/xss-response',
    title: 'Reflected cross-site scripting',
    description:
      'Request data is written into an HTTP response body as a string (res.send/res.write/res.end) without HTML escaping. Express sends strings as text/html, so injected markup runs in the victim’s browser.',
    help: 'Render through a template engine that escapes by default, escape values before concatenating them into HTML, or respond with JSON (res.json) / text/plain.',
    cwe: ['CWE-79'],
    owasp: [OWASP.injection],
    severity: 'high',
    confidence: 'high',
    prefilter: ['send', 'write', 'end'],
  },
  (file) => {
    const c = collector();
    for (const call of calls(file)) {
      const m = methodName(call);
      if (m !== 'send' && m !== 'write' && m !== 'end') continue;
      if (!isResponseName(receiver(call))) continue;
      const arg = unwrap((call.arguments as Node[])[0]);
      if (!arg || arg.type === 'ObjectExpression' || arg.type === 'ArrayExpression') continue;
      if (!stringShaped(file, arg)) continue;
      const taint = file.taint(arg, { accept: (s) => /^(req|request|ctx|event)\./.test(s) });
      if (!taint || NON_HTML.test(functionText(file, call))) continue;
      c.push(file.at(call, { confidence: taint.level }));
    }
    return c.out;
  },
);
