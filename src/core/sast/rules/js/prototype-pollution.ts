import type { Confidence } from '../../../findings/finding.js';
import { bestConf, calls, collector, functionText, jsRule, OWASP, propName, unwrap, type JsFile, type Node } from './util.js';

/** The function guards against prototype keys (or uses a prototype-less target). */
const GUARD = /__proto__|['"`]constructor['"`]|['"`]prototype['"`]|Object\.create\(\s*null\s*\)|new Map\b|isPrototypePollution|isSafeKey|hasOwn/;

const LODASH = /^(lodash|lodash-es|_|lodash\.merge|lodash\.mergewith|lodash\.defaultsdeep|lodash\.set|lodash\.setwith|lodash\.zipobjectdeep)(\.|$)/i;
const MERGE = new Set(['merge', 'mergewith', 'defaultsdeep']);
const SET = new Set(['set', 'setwith']);

/** Name a function is called by (declaration, `const f = function…`, method key). */
function functionName(file: JsFile, fn: Node): string | null {
  if (fn.id?.name) return fn.id.name as string;
  if (fn.type === 'ObjectMethod' || fn.type === 'ClassMethod') return propName(fn.key, fn.computed);
  const p = file.parent(fn);
  if (p?.type === 'VariableDeclarator' && p.id?.type === 'Identifier') return p.id.name as string;
  if (p?.type === 'ObjectProperty' || p?.type === 'ClassProperty') return propName(p.key, p.computed);
  return null;
}

/** Is `key` the loop variable of `for (k in src)`, `for (const k of Object.keys(src))` or `Object.keys(src).forEach((k) => …)`? */
function isKeyLoopVar(file: JsFile, key: Node): boolean {
  const b = file.scopes.lookup(key.name as string, key);
  if (!b) return false;
  for (const anc of file.ancestors(key)) {
    if (anc.type === 'ForInStatement' || anc.type === 'ForOfStatement') {
      const left = anc.left as Node;
      const decl = left.type === 'VariableDeclaration' ? left.declarations[0]?.id : left;
      const ids: Node[] = decl?.type === 'ArrayPattern' ? decl.elements.filter(Boolean) : decl ? [decl] : [];
      if (!ids.some((i) => i.type === 'Identifier' && i.name === key.name)) continue;
      if (anc.type === 'ForInStatement') return true;
      return /^Object\.(keys|entries|getOwnPropertyNames)$/.test(file.resolveCallee(unwrap(anc.right) ?? anc.right) ?? '');
    }
    if ((anc.type === 'ArrowFunctionExpression' || anc.type === 'FunctionExpression') && (anc.params as Node[])[0]?.type === 'Identifier' && anc.params[0].name === key.name) {
      const call = file.parent(anc);
      const callee = call?.type === 'CallExpression' ? unwrap(call.callee) : null;
      if (callee?.type === 'MemberExpression' && propName(callee.property) === 'forEach') return /^Object\.(keys|getOwnPropertyNames)$/.test(file.resolveCallee(unwrap(callee.object) ?? callee.object) ?? '');
      return false;
    }
  }
  return false;
}

export const prototypePollution = jsRule(
  {
    id: 'sast/js/prototype-pollution',
    title: 'Prototype pollution',
    description:
      'User-controlled keys are written into nested objects (obj[a][b] = v, a recursive merge without a "__proto__"/"constructor" check, or lodash merge/set with request data). A key such as "__proto__" modifies Object.prototype for the whole process, which can bypass checks or lead to code execution.',
    help: 'Reject the keys "__proto__", "constructor" and "prototype" before assigning, use Object.create(null) or a Map for user-keyed data, and validate request bodies with a schema. Keep lodash up to date.',
    cwe: ['CWE-1321'],
    owasp: [OWASP.integrity],
    severity: 'high',
    confidence: 'high',
    prefilter: ['[', 'merge', 'set', 'defaultsDeep', 'zipObjectDeep', '__proto__'],
  },
  (file) => {
    const c = collector();
    for (const a of file.ofType('AssignmentExpression')) {
      if (a.operator !== '=') continue;
      const left = a.left as Node;
      if (left.type !== 'MemberExpression') continue;
      const obj = unwrap(left.object);
      // (1) obj[a][b] = v with a user-controlled key
      if (left.computed && obj?.type === 'MemberExpression' && obj.computed) {
        if (GUARD.test(functionText(file, a))) continue;
        let conf: Confidence | null = null;
        for (let m: Node | null = left; m && m.type === 'MemberExpression'; m = unwrap(m.object)) if (m.computed) conf = bestConf(conf, file.taint(m.property)?.level ?? null);
        if (conf) {
          c.push(file.at(a, { confidence: conf }));
          continue;
        }
      }
      // (2) x.__proto__.y = v / x.__proto__[k] = v with user data
      let viaProto = false;
      for (let m: Node | null = obj; m && m.type === 'MemberExpression'; m = unwrap(m.object)) if (propName(m.property, m.computed) === '__proto__') viaProto = true;
      if (obj && propName(obj.property, obj.computed) === '__proto__') viaProto = true;
      if (viaProto) {
        const conf = bestConf(left.computed ? (file.taint(left.property)?.level ?? null) : null, file.taint(a.right)?.level ?? null);
        if (conf) {
          c.push(file.at(a, { confidence: conf }));
          continue;
        }
      }
      // (3) recursive merge: for (k in src) { … target[k] = …; merge(target[k], src[k]) } without a key check
      const key = unwrap(left.property);
      // The target must be the function's own parameter: a merge that copies into a fresh object
      // ({ ...target }) passes Object.prototype down but never writes to it.
      const targetIsParam = obj?.type === 'Identifier' && file.scopes.lookup(obj.name as string, obj)?.kind === 'param';
      if (left.computed && key?.type === 'Identifier' && targetIsParam && isKeyLoopVar(file, key)) {
        const fn = file.functionOf(a);
        const name = functionName(file, fn);
        if (!name || fn.type === 'Program' || GUARD.test(functionText(file, a))) continue;
        let recursive = false;
        file.walk(fn, (n) => {
          if (recursive) return false;
          if (n.type === 'CallExpression') {
            const callee = unwrap(n.callee);
            const callName = callee?.type === 'Identifier' ? callee.name : callee?.type === 'MemberExpression' ? propName(callee.property, callee.computed) : null;
            // merge(target[key], …): the recursion descends into the *target* by the same key, so a
            // "__proto__" key reaches Object.prototype. (Copying into a fresh object doesn't.)
            const targetText = file.text.slice(obj!.start ?? 0, obj!.end ?? 0);
            if (
              callName === name &&
              (n.arguments as Node[]).some((arg) => {
                const u = unwrap(arg);
                const base = u?.type === 'LogicalExpression' ? unwrap(u.left) : u;
                return base?.type === 'MemberExpression' && base.computed && unwrap(base.property)?.type === 'Identifier' && base.property.name === key.name && file.text.slice(base.object.start, base.object.end) === targetText;
              })
            )
              recursive = true;
          }
          return undefined;
        });
        if (recursive) c.push(file.at(a, { confidence: 'medium', message: 'A recursive merge copies keys into the target without rejecting "__proto__" / "constructor"; merging untrusted objects pollutes Object.prototype.' }));
      }
    }
    // (4) lodash merge/set with request data
    for (const call of calls(file)) {
      const name = file.resolveCallee(call) ?? '';
      if (!LODASH.test(name)) continue;
      // lodash.merge / _.merge / lodash-es.merge / the lodash.merge package all end in the method name
      const method = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
      const args = call.arguments as Node[];
      let conf: Confidence | null = null;
      if (MERGE.has(method)) for (const arg of args.slice(1)) conf = bestConf(conf, file.taint(arg)?.level ?? null);
      else if (SET.has(method)) conf = file.taint(args[1])?.level ?? null;
      else if (method === 'zipobjectdeep') conf = file.taint(args[0])?.level ?? null;
      if (conf) c.push(file.at(call, { confidence: 'medium', message: `lodash ${method} is called with request data; older lodash versions (and deep merges of untrusted objects) allow prototype pollution.` }));
    }
    return c.out;
  },
);
