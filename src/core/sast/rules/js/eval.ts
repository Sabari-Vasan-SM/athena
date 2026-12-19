import type { Confidence } from '../../../findings/finding.js';
import { bestConf, callsAndNews, collector, jsRule, OWASP, unwrap, type Node } from './util.js';

const EVAL = new Set(['eval', 'window.eval', 'globalThis.eval', 'global.eval', 'self.eval']);
const TIMERS = new Set(['setTimeout', 'setInterval', 'setImmediate', 'window.setTimeout', 'window.setInterval', 'globalThis.setTimeout', 'globalThis.setInterval']);

export const evalRule = jsRule(
  {
    id: 'sast/js/eval',
    title: 'Dynamic code evaluation',
    description:
      'Code built at runtime is executed with eval(), new Function() or a string passed to setTimeout/setInterval. If any part of that string comes from user input, an attacker can run arbitrary JavaScript in your process or page.',
    help: 'Do not evaluate strings as code. Parse data with JSON.parse, look values up in a map, or pass a function (not a string) to setTimeout/setInterval.',
    cwe: ['CWE-95'],
    owasp: [OWASP.injection],
    severity: 'high',
    confidence: 'high',
    prefilter: ['eval', 'Function', 'setTimeout', 'setInterval', 'setImmediate'],
  },
  (file) => {
    const c = collector();
    for (const call of callsAndNews(file)) {
      const name = file.resolveCallee(call);
      if (!name) continue;
      const args = call.arguments as Node[];
      let conf: Confidence | null = null;
      if (EVAL.has(name) && call.type !== 'NewExpression') {
        if (!args[0]) continue;
        conf = file.confidence(args[0], { hotspot: true });
      } else if (name === 'Function' || name === 'window.Function' || name === 'globalThis.Function') {
        for (const a of args) conf = bestConf(conf, file.confidence(a, { hotspot: true }));
      } else if (TIMERS.has(name)) {
        const a = unwrap(args[0]);
        if (!a) continue;
        // A function (or a name that is probably one) is the safe, normal use: only strings count.
        if (a.type === 'TemplateLiteral' || (a.type === 'BinaryExpression' && a.operator === '+')) conf = file.confidence(a, { hotspot: true });
        else if (a.type === 'Identifier' || a.type === 'MemberExpression') conf = file.taint(a)?.level ?? null;
      }
      if (conf) c.push(file.at(call, { confidence: conf, ...(conf === 'low' ? { message: 'Code is evaluated from a non-constant string; check that no user input can reach it.' } : {}) }));
    }
    return c.out;
  },
);
