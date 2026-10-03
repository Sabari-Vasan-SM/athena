import { calls, collector, jsRule, objectOf, OWASP, prop, propNode, tail, unwrap, type Node } from './util.js';

/** jsonwebtoken (resolved), or a conventionally named `jwt` object. */
export const isJwtCall = (name: string | null): boolean => !!name && (/^jsonwebtoken\./.test(name) || /^jwt\.(sign|verify|decode)$/.test(name));

export const jwtNoneOrUnverified = jsRule(
  {
    id: 'sast/js/jwt-none-or-unverified',
    title: 'JWT accepted without a valid signature',
    description:
      'A JSON Web Token is trusted without verifying its signature: the "none" algorithm is allowed (or used to sign), or jwt.decode() — which does not check the signature — is applied to a token from the request in a file that never verifies tokens. Anyone can then forge tokens.',
    help: 'Verify every token with jwt.verify(token, key, { algorithms: ["HS256"] }) (or your actual algorithm) before trusting its claims; never allow "none". Use jwt.decode only for non-security purposes after verification.',
    cwe: ['CWE-347'],
    owasp: [OWASP.auth, OWASP.integrity],
    severity: 'high',
    confidence: 'high',
    prefilter: ['jwt', 'jsonwebtoken', 'jose', 'decodeJwt'],
  },
  (file) => {
    const c = collector();
    const verifies = /\.verify\s*\(|\bjwtVerify\s*\(|\bverify\s*\(/.test(file.text);
    for (const call of calls(file)) {
      const name = file.resolveCallee(call);
      const args = call.arguments as Node[];
      if (isJwtCall(name)) {
        const method = tail(name);
        if (method === 'verify') {
          const algs = unwrap(prop(objectOf(file, args[2]), 'algorithms'));
          if (algs?.type === 'ArrayExpression') {
            const none = (algs.elements as Node[]).find((e) => (file.stringValue(e) ?? '').toLowerCase() === 'none');
            if (none) c.push(file.at(none, { message: 'jwt.verify allows the "none" algorithm, so unsigned tokens are accepted.' }));
          }
        } else if (method === 'sign') {
          const opts = objectOf(file, args[2]);
          const alg = propNode(opts, 'algorithm');
          if (alg && (file.stringValue(alg.value) ?? '').toLowerCase() === 'none') c.push(file.at(alg, { message: 'Tokens are signed with the "none" algorithm (no signature).' }));
        } else if (method === 'decode' && !verifies) {
          const t = file.taint(args[0]);
          if (t) c.push(file.at(call, { confidence: 'medium', message: 'jwt.decode() reads a token from the request without verifying its signature, and this file never calls verify().' }));
        }
      } else if ((name === 'jose.decodeJwt' || name === 'decodeJwt') && !verifies) {
        const t = file.taint(args[0]);
        if (t) c.push(file.at(call, { confidence: 'medium', message: 'decodeJwt() reads a token from the request without verifying its signature, and this file never verifies tokens.' }));
      }
    }
    return c.out;
  },
);
