import { calls, collector, isBool, isResponseName, jsRule, methodName, objectOf, OWASP, prop, propNode, receiver, type JsFile, type Node } from './util.js';
import type { RuleMatch } from '../../rule.js';

const SESSION = /^(express-session|cookie-session|koa-session|session|expressSession|cookieSession)$/;

function checkOptions(file: JsFile, opts: Node | null, cookieName: string | null, out: (m: RuleMatch) => void): void {
  if (!opts) return;
  const secure = propNode(opts, 'secure');
  if (secure && isBool(secure.value, false)) out(file.at(secure, { message: 'A cookie is explicitly set with secure: false, so it is also sent over plain HTTP.' }));
  const httpOnly = propNode(opts, 'httpOnly');
  // CSRF double-submit cookies are meant to be readable by scripts.
  if (httpOnly && isBool(httpOnly.value, false) && !/csrf|xsrf/i.test(cookieName ?? '')) out(file.at(httpOnly, { message: 'A cookie is explicitly set with httpOnly: false, so scripts (and any XSS) can read it.' }));
}

export const insecureCookie = jsRule(
  {
    id: 'sast/js/insecure-cookie',
    title: 'Cookie without Secure or HttpOnly',
    description:
      'A cookie (res.cookie, ctx.cookies.set, or the express-session / cookie-session cookie) is explicitly configured with secure: false or httpOnly: false. Session cookies sent over HTTP or readable from JavaScript can be stolen.',
    help: 'Set secure: true (behind a proxy, also app.set("trust proxy", 1)) and httpOnly: true for session and authentication cookies, plus sameSite: "lax" or "strict". Use a conditional such as secure: process.env.NODE_ENV === "production" if development runs over HTTP.',
    cwe: ['CWE-614', 'CWE-1004'],
    owasp: [OWASP.misconfig],
    severity: 'medium',
    confidence: 'high',
    prefilter: ['secure', 'httpOnly'],
  },
  (file) => {
    const c = collector();
    const push = (m: RuleMatch) => c.push(m);
    for (const call of calls(file)) {
      const m = methodName(call);
      const args = call.arguments as Node[];
      const recv = receiver(call);
      if (m === 'cookie' && isResponseName(recv)) {
        checkOptions(file, objectOf(file, args[2]), file.stringValue(args[0]), push);
      } else if (m === 'set' && recv && /(^|\.)cookies$/.test(file.taintLite.rawPath(recv)?.join('.') ?? '')) {
        checkOptions(file, objectOf(file, args[2]), file.stringValue(args[0]), push);
      } else {
        const name = file.resolveCallee(call) ?? '';
        if (!SESSION.test(name)) continue;
        const opts = objectOf(file, args[0]) ?? objectOf(file, args[1]);
        if (!opts) continue;
        const cookie = objectOf(file, prop(opts, 'cookie'));
        checkOptions(file, cookie ?? opts, null, push);
      }
    }
    return c.out;
  },
);
