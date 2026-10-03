import { collector, jsRule, OWASP, propName, unwrap, type JsFile, type Node } from './util.js';

const SENSITIVE = new Set(['token', 'tokens', 'secret', 'secrets', 'password', 'passwords', 'passwd', 'pwd', 'nonce', 'salt', 'otp', 'totp', 'csrf', 'xsrf', 'apikey', 'passphrase']);
const KEY_QUALIFIERS = new Set(['api', 'secret', 'private', 'access', 'session', 'auth', 'signing', 'encryption', 'crypto', 'license', 'activation', 'reset']);
const CODE_QUALIFIERS = new Set(['reset', 'verification', 'verify', 'auth', 'invite', 'confirmation', 'recovery', 'otp', 'login', 'mfa']);

/** split `resetPasswordToken` / `API_KEY` / `session-id` into lowercase words */
const words = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());

export function securityName(name: string): boolean {
  const w = words(name);
  if (w.some((x) => SENSITIVE.has(x))) return true;
  if ((w.includes('key') || w.includes('keys')) && w.some((x) => KEY_QUALIFIERS.has(x))) return true;
  if (w.includes('session') && (w.includes('id') || w.includes('sid'))) return true;
  if ((w.includes('code') || w.includes('pin')) && w.some((x) => CODE_QUALIFIERS.has(x))) return true;
  return false;
}

function functionName(file: JsFile, fn: Node): string | null {
  if (fn.id?.name) return fn.id.name as string;
  if (fn.type === 'ObjectMethod' || fn.type === 'ClassMethod') return propName(fn.key, fn.computed);
  const p = file.parent(fn);
  if (p?.type === 'VariableDeclarator' && p.id?.type === 'Identifier') return p.id.name as string;
  if (p?.type === 'ObjectProperty' || p?.type === 'ClassProperty') return propName(p.key, p.computed);
  return null;
}

/** The name the random value is stored under (variable, property, or the returning function). */
function targetName(file: JsFile, call: Node): string | null {
  let child = call;
  for (let p = file.parent(call); p; child = p, p = file.parent(p)) {
    switch (p.type) {
      case 'VariableDeclarator':
        return p.id?.type === 'Identifier' ? p.id.name : null;
      case 'AssignmentExpression':
        if (p.right !== child) return null;
        return p.left.type === 'Identifier' ? p.left.name : (propName(p.left.property, p.left.computed) ?? null);
      case 'ObjectProperty':
      case 'ClassProperty':
        return p.value === child ? propName(p.key, p.computed) : null;
      case 'ReturnStatement':
        return functionName(file, file.functionOf(p));
      case 'ArrowFunctionExpression':
        return p.body === child ? functionName(file, p) : null;
      default:
        // Keep climbing through expressions only (stop at statements, JSX, function boundaries).
        if (/Statement$|Declaration$|^JSX|^Program$|Function/.test(p.type)) return null;
    }
  }
  return null;
}

export const insecureRandom = jsRule(
  {
    id: 'sast/js/insecure-random',
    title: 'Insecure randomness for a secret value',
    description:
      'Math.random() is used to generate a value named like a token, password, secret, nonce, salt or one-time code. Math.random is not cryptographically secure; its output can be predicted.',
    help: 'Use crypto.randomBytes(32).toString("hex"), crypto.randomUUID() or crypto.getRandomValues() for anything security-sensitive.',
    cwe: ['CWE-338'],
    owasp: [OWASP.crypto],
    severity: 'medium',
    confidence: 'medium',
    prefilter: ['Math.random'],
  },
  (file) => {
    const c = collector();
    for (const call of file.ofType('CallExpression')) {
      const callee = unwrap(call.callee);
      if (callee?.type !== 'MemberExpression' || file.taintLite.rawPath(callee)?.join('.') !== 'Math.random') continue;
      const name = targetName(file, call);
      if (name && securityName(name)) c.push(file.at(call));
    }
    return c.out;
  },
);
