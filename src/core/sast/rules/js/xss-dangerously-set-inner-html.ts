import { collector, jsRule, objectOf, OWASP, prop, propName, safeDeep, unwrap, type JsFile, type Node } from './util.js';
import type { RuleMatch } from '../../rule.js';

function check(file: JsFile, at: Node, value: Node | null | undefined, out: (m: RuleMatch) => void): void {
  const obj = objectOf(file, value);
  // dangerouslySetInnerHTML={createMarkup()}: the HTML is built elsewhere; not followed.
  if (!obj) return;
  const html = prop(obj, '__html');
  if (!html || safeDeep(file, html)) return;
  out(file.at(at, { confidence: file.taint(html)?.level ?? 'medium' }));
}

export const xssDangerouslySetInnerHtml = jsRule(
  {
    id: 'sast/js/xss-dangerously-set-inner-html',
    title: 'Unsanitized HTML in dangerouslySetInnerHTML',
    description:
      'React renders a non-constant string as raw HTML through dangerouslySetInnerHTML without a sanitizer. If any part of it comes from users (comments, profiles, markdown), it can run script in other users’ browsers.',
    help: 'Render text as JSX children so React escapes it. If HTML is required, sanitize it first (DOMPurify.sanitize(html)) and keep the sanitizer call next to the sink.',
    cwe: ['CWE-79'],
    owasp: [OWASP.injection],
    severity: 'medium',
    confidence: 'medium',
    prefilter: ['dangerouslySetInnerHTML'],
  },
  (file) => {
    const c = collector();
    const push = (m: RuleMatch) => c.push(m);
    for (const attr of file.ofType('JSXAttribute')) {
      if (attr.name?.type !== 'JSXIdentifier' || attr.name.name !== 'dangerouslySetInnerHTML') continue;
      const v = attr.value?.type === 'JSXExpressionContainer' ? unwrap(attr.value.expression) : null;
      check(file, attr, v, push);
    }
    // React.createElement('div', { dangerouslySetInnerHTML: { __html: html } })
    for (const p of file.ofType('ObjectProperty')) {
      if (propName(p.key, p.computed) === 'dangerouslySetInnerHTML') check(file, p, p.value, push);
    }
    return c.out;
  },
);
