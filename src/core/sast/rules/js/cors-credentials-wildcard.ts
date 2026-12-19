import { calls, collector, isBool, jsRule, methodName, OWASP, propNode, unwrap, type JsFile, type Node } from './util.js';

/** `(origin, cb) => cb(null, true)` / `(origin, cb) => cb(null, origin)` / `() => true` — allows every origin, with no condition. */
function allowsAny(file: JsFile, fn: Node): boolean {
  if (fn.type !== 'ArrowFunctionExpression' && fn.type !== 'FunctionExpression') return false;
  let conditional = false;
  let allows = false;
  const [originParam, cbParam] = fn.params as Node[];
  file.walk(fn.body, (n) => {
    if (/^(IfStatement|ConditionalExpression|LogicalExpression|SwitchStatement|TryStatement)$/.test(n.type)) conditional = true;
    if (n.type === 'CallExpression' && cbParam?.type === 'Identifier' && n.callee?.type === 'Identifier' && n.callee.name === cbParam.name) {
      const [err, ok] = n.arguments as Node[];
      const okU = unwrap(ok);
      if (unwrap(err)?.type === 'NullLiteral' && (isBool(okU, true) || (okU?.type === 'Identifier' && originParam?.type === 'Identifier' && okU.name === originParam.name))) allows = true;
    }
    if (n.type === 'ReturnStatement' && isBool(n.argument, true)) allows = true;
    return undefined;
  });
  if (fn.body.type !== 'BlockStatement' && isBool(fn.body, true)) allows = true;
  return allows && !conditional;
}

/** The request's own Origin header (reflected). */
function isRequestOrigin(file: JsFile, expr: Node | null | undefined): boolean {
  const n = unwrap(expr);
  if (!n) return false;
  const p = file.taintLite.rawPath(n)?.join('.').toLowerCase() ?? '';
  if (/^(req|request|ctx\.request|ctx)\.headers\.origin$/.test(p)) return true;
  if (n.type === 'CallExpression' && /^(header|get)$/.test(methodName(n) ?? '') && (file.stringValue(n.arguments[0]) ?? '').toLowerCase() === 'origin') return true;
  return false;
}

export const corsCredentialsWildcard = jsRule(
  {
    id: 'sast/js/cors-credentials-wildcard',
    title: 'CORS allows any origin with credentials',
    description:
      'CORS is configured to allow every origin ("*", origin: true, or reflecting the request Origin) while also allowing credentials. Any website can then make authenticated requests with the user’s cookies and read the responses.',
    help: 'List the trusted origins explicitly (origin: ["https://app.example.com"]) or check the Origin against an allow-list in the origin callback. Only enable credentials for those origins.',
    cwe: ['CWE-942', 'CWE-346'],
    owasp: [OWASP.misconfig],
    severity: 'medium',
    confidence: 'high',
    prefilter: ['credentials', 'Credentials'],
  },
  (file) => {
    const c = collector();
    // cors({ origin: '*' | true | (o, cb) => cb(null, true), credentials: true })
    for (const obj of file.ofType('ObjectExpression')) {
      const cred = propNode(obj, 'credentials');
      if (!cred || !isBool(cred.value, true)) continue;
      const origin = propNode(obj, 'origin');
      if (!origin) continue;
      const v = unwrap(origin.type === 'ObjectMethod' ? origin : origin.value);
      if (!v) continue;
      if (file.stringValue(v) === '*' || isBool(v, true) || allowsAny(file, v) || isRequestOrigin(file, v)) c.push(file.at(origin));
    }
    // res.setHeader('Access-Control-Allow-Origin', '*' | req.headers.origin) + Allow-Credentials: true in the same function
    const headerCalls = calls(file).filter((call) => /^(setHeader|set|header|append)$/.test(methodName(call) ?? ''));
    for (const call of headerCalls) {
      const [k, v] = call.arguments as Node[];
      if ((file.stringValue(k) ?? '').toLowerCase() !== 'access-control-allow-origin') continue;
      if (file.stringValue(v) !== '*' && !isRequestOrigin(file, v)) continue;
      const fn = file.functionOf(call);
      const withCreds = headerCalls.some((o) => {
        const [k2, v2] = o.arguments as Node[];
        return file.functionOf(o) === fn && (file.stringValue(k2) ?? '').toLowerCase() === 'access-control-allow-credentials' && (file.stringValue(v2) === 'true' || isBool(v2, true));
      });
      if (withCreds) c.push(file.at(call));
    }
    return c.out;
  },
);
