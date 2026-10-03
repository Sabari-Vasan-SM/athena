import { calls, collector, constantPrefix, fixedOrigin, guardedInFunction, jsRule, methodName, objectOf, OWASP, prop, propName, receiver, unwrap, type JsFile, type Node } from './util.js';
import type { RuleMatch } from '../../rule.js';

const LOCATION_PATHS = new Set(['location', 'window.location', 'document.location', 'location.href', 'window.location.href', 'document.location.href', 'top.location', 'top.location.href', 'self.location', 'self.location.href']);
const LOCATION_CALLS = new Set(['location.assign', 'location.replace', 'window.location.assign', 'window.location.replace', 'document.location.assign', 'document.location.replace']);

function check(file: JsFile, at: Node, value: Node | null | undefined, out: (m: RuleMatch) => void): void {
  const v = unwrap(value);
  if (!v) return;
  const taint = file.taint(v);
  if (!taint || fixedOrigin(constantPrefix(file, v)) || guardedInFunction(file, v)) return;
  out(file.at(at, { confidence: taint.level }));
}

export const openRedirect = jsRule(
  {
    id: 'sast/js/open-redirect',
    title: 'Open redirect',
    description:
      'A redirect target (res.redirect, ctx.redirect, a Location header, location.href = …) comes from user input. Attackers use such links on a trusted domain to send users to phishing pages.',
    help: 'Redirect only to relative paths that start with a single "/" (reject "//" and "/\\"), or check the parsed URL host against an allow-list. Prefer redirecting to a known route chosen by an identifier, not a URL.',
    cwe: ['CWE-601'],
    owasp: [OWASP.accessControl],
    severity: 'medium',
    confidence: 'high',
    prefilter: ['redirect', 'location', 'Location'],
  },
  (file) => {
    const c = collector();
    const push = (m: RuleMatch) => c.push(m);
    for (const call of calls(file)) {
      const m = methodName(call);
      const recv = receiver(call);
      const args = call.arguments as Node[];
      if (m === 'redirect' && recv?.type === 'Identifier' && /^(res|response|ctx|reply)$/.test(recv.name as string)) {
        check(file, call, args[args.length - 1], push);
      } else if ((m === 'setHeader' || m === 'set' || m === 'header') && recv?.type === 'Identifier' && /^(res|response|ctx|reply)$/.test(recv.name as string)) {
        if ((file.stringValue(args[0]) ?? '').toLowerCase() === 'location') check(file, call, args[1], push);
      } else if (m === 'writeHead' && recv?.type === 'Identifier' && /^(res|response)$/.test(recv.name as string)) {
        const headers = objectOf(file, args[args.length - 1]);
        check(file, call, prop(headers, 'Location') ?? prop(headers, 'location'), push);
      } else if (m && LOCATION_CALLS.has(file.resolvePath(call.callee) ?? '')) {
        check(file, call, args[0], push);
      }
    }
    for (const a of file.ofType('AssignmentExpression')) {
      if (a.operator !== '=') continue;
      const path = file.taintLite.rawPath(a.left)?.join('.') ?? '';
      if (LOCATION_PATHS.has(path) || (a.left.type === 'MemberExpression' && propName(a.left.property, a.left.computed) === 'href' && /(^|\.)location$/.test(file.taintLite.rawPath(a.left.object)?.join('.') ?? ''))) {
        check(file, a, a.right, push);
      }
    }
    return c.out;
  },
);
