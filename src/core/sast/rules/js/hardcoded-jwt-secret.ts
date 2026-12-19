import type { Confidence } from '../../../findings/finding.js';
import { calls, collector, jsRule, objectOf, OWASP, propName, tail, unwrap, type JsFile, type Node } from './util.js';
import { isJwtCall } from './jwt-none-or-unverified.js';

const MESSAGE = 'A JWT signing secret is hardcoded in source code; anyone with the code can forge tokens.';

/** The string literal a secret expression comes from (directly, as a `||`/`??` fallback, or via a const). */
function secretLiteral(file: JsFile, expr: Node | null | undefined, depth = 0): { lit: Node; confidence: Confidence } | null {
  const n = unwrap(expr);
  if (!n || depth > 3) return null;
  if (n.type === 'StringLiteral' || (n.type === 'TemplateLiteral' && n.expressions.length === 0)) {
    const value = n.type === 'StringLiteral' ? (n.value as string) : ((n.quasis[0]?.value?.cooked as string) ?? '');
    if (!value.length || n.loc?.start.line !== n.loc?.end.line) return null;
    return { lit: n, confidence: 'high' };
  }
  if (n.type === 'LogicalExpression' && (n.operator === '||' || n.operator === '??')) {
    const r = secretLiteral(file, n.right, depth + 1);
    return r ? { lit: r.lit, confidence: 'medium' } : null;
  }
  if (n.type === 'Identifier') {
    const b = file.scopes.lookup(n.name as string, n);
    if (b?.kind === 'const' && b.values.length === 1 && b.values[0]!.path.length === 0) return secretLiteral(file, b.values[0]!.expr, depth + 1);
  }
  return null;
}

export const hardcodedJwtSecret = jsRule(
  {
    id: 'sast/js/hardcoded-jwt-secret',
    title: 'Hardcoded JWT secret',
    description: 'A JWT is signed or verified with a secret written in the source code (or used as a fallback when the environment variable is missing). Anyone with access to the code can forge valid tokens.',
    help: 'Load the secret from the environment or a secret manager, fail at startup when it is missing (no literal fallback), and rotate the exposed secret.',
    cwe: ['CWE-798', 'CWE-321'],
    owasp: [OWASP.auth],
    severity: 'high',
    confidence: 'high',
    prefilter: ['jwt', 'Jwt', 'jsonwebtoken', 'secretOrKey'],
  },
  (file) => {
    const c = collector();
    const report = (expr: Node | null | undefined) => {
      const s = secretLiteral(file, expr);
      if (!s) return;
      const col = s.lit.loc!.start.column;
      // The literal's span on its line is masked before fingerprinting; the value never leaves this rule.
      c.push(file.at(s.lit, { confidence: s.confidence, message: MESSAGE, mask: [col, s.lit.loc!.end.column] }));
    };
    for (const call of calls(file)) {
      const name = file.resolveCallee(call);
      const args = call.arguments as Node[];
      if (isJwtCall(name) && (tail(name) === 'sign' || tail(name) === 'verify')) {
        report(args[1]);
        continue;
      }
      // expressjwt({ secret }), koa-jwt, JwtModule.register({ secret }), passport-jwt new Strategy({ secretOrKey })
      if (/jwt/i.test(name ?? '')) {
        for (const a of args) {
          const obj = objectOf(file, a);
          if (!obj) continue;
          for (const p of obj.properties as Node[]) if (p.type === 'ObjectProperty' && /^(secret|secretOrKey|secretOrPrivateKey|privateKey)$/.test(propName(p.key, p.computed) ?? '')) report(p.value);
        }
      }
    }
    for (const p of file.ofType('ObjectProperty')) if (/^(secretOrKey|secretOrPrivateKey)$/.test(propName(p.key, p.computed) ?? '')) report(p.value);
    return c.out;
  },
);
