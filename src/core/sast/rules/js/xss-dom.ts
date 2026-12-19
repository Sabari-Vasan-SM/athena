import { calls, collector, jsRule, methodName, OWASP, propName, safeDeep, unwrap, type JsFile, type Node } from './util.js';
import type { RuleMatch } from '../../rule.js';

function check(file: JsFile, at: Node, value: Node | null | undefined, out: (m: RuleMatch) => void): void {
  const v = unwrap(value);
  if (!v || safeDeep(file, v)) return;
  const conf = file.confidence(v, { hotspot: true });
  if (!conf) return;
  out(file.at(at, { confidence: conf, ...(conf === 'low' ? { message: 'Non-constant HTML is written into the DOM without a sanitizer; check that no user input can reach it.' } : {}) }));
}

export const xssDom = jsRule(
  {
    id: 'sast/js/xss-dom',
    title: 'DOM-based cross-site scripting',
    description:
      'A non-constant string is written into the page as HTML (innerHTML, outerHTML, insertAdjacentHTML, document.write) without a sanitizer. User input in it (URL fragments, query parameters, API data) can execute script in the page.',
    help: 'Use textContent / innerText, or build elements with createElement. If you must insert HTML, sanitize it with DOMPurify.sanitize() first.',
    cwe: ['CWE-79'],
    owasp: [OWASP.injection],
    severity: 'medium',
    confidence: 'medium',
    prefilter: ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write'],
  },
  (file) => {
    const c = collector();
    const push = (m: RuleMatch) => c.push(m);
    for (const a of file.ofType('AssignmentExpression')) {
      if (a.operator !== '=' && a.operator !== '+=') continue;
      const left = a.left as Node;
      if ((left.type === 'MemberExpression' || left.type === 'OptionalMemberExpression') && /^(innerHTML|outerHTML)$/.test(propName(left.property, left.computed) ?? '')) check(file, a, a.right, push);
    }
    for (const call of calls(file)) {
      const m = methodName(call);
      const args = call.arguments as Node[];
      if (m === 'insertAdjacentHTML') check(file, call, args[1], push);
      else if ((m === 'write' || m === 'writeln') && /^(window\.)?document\.(write|writeln)$/.test(file.resolvePath(call.callee) ?? '')) for (const a of args) check(file, call, a, push);
    }
    return c.out;
  },
);
