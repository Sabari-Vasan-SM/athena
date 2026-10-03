import { calls, collector, jsRule, OWASP, propName, type JsFile, type Node } from './util.js';

const WEAK = /^(md2|md4|md5|sha1|sha-1|rsa-md5|rsa-sha1)$/i;
/** Names that mark a non-security use (cache keys, ETags, checksums). */
const NON_SECURITY = /etag|cache|checksum|fingerprint|dedupe?|(content|file|buffer)_?hash|hash_?(file|content|buffer|key)|gravatar|bucket|shard|partition/i;

function contextNames(file: JsFile, n: Node): string[] {
  const names: string[] = [];
  for (const anc of file.ancestors(n)) {
    if (anc.type === 'VariableDeclarator' && anc.id?.type === 'Identifier') names.push(anc.id.name);
    else if (anc.type === 'ObjectProperty' || anc.type === 'ClassProperty') names.push(propName(anc.key, anc.computed) ?? '');
    else if (anc.type === 'AssignmentExpression') names.push(file.taintLite.rawPath(anc.left)?.join('.') ?? '');
    else if ((anc.type === 'FunctionDeclaration' || anc.type === 'FunctionExpression') && anc.id) names.push(anc.id.name);
    else if (anc.type === 'ClassMethod' || anc.type === 'ObjectMethod') names.push(propName(anc.key, anc.computed) ?? '');
    if (names.length >= 4) break;
  }
  return names;
}

export const weakHash = jsRule(
  {
    id: 'sast/js/weak-hash',
    title: 'Weak hash algorithm',
    description:
      'MD5 or SHA-1 is used via crypto.createHash. Both have practical collision attacks and are far too fast for passwords, so they must not protect passwords, signatures, tokens or integrity checks.',
    help: 'Use SHA-256 or better for integrity, HMAC-SHA-256 for message authentication, and a password hash (argon2, scrypt, bcrypt) for passwords. MD5/SHA-1 remain fine for non-security uses such as cache keys.',
    cwe: ['CWE-328', 'CWE-327'],
    owasp: [OWASP.crypto],
    severity: 'medium',
    confidence: 'medium',
    prefilter: ['createHash', 'digest'],
  },
  (file) => {
    const c = collector();
    for (const call of calls(file)) {
      const name = file.resolveCallee(call) ?? '';
      const args = call.arguments as Node[];
      let alg: string | null = null;
      if (name === 'crypto.createHash' || name === 'createHash') alg = file.stringValue(args[0]);
      else if (/^(window\.|globalThis\.)?crypto\.subtle\.digest$/.test(name)) alg = file.stringValue(args[0]) ?? file.stringValue(args[0]?.properties?.find((p: Node) => propName(p.key) === 'name')?.value);
      if (!alg || !WEAK.test(alg)) continue;
      if (contextNames(file, call).some((n) => NON_SECURITY.test(n)) || NON_SECURITY.test(file.rel)) continue;
      c.push(file.at(call, { message: `${alg.toUpperCase()} is a weak hash; do not use it for passwords, signatures, tokens or integrity checks.` }));
    }
    return c.out;
  },
);
