import { callsAndNews, collector, jsRule, OWASP, type Node } from './util.js';

export const regexInjection = jsRule(
  {
    id: 'sast/js/regex-injection',
    title: 'Regular expression injection',
    description:
      'A regular expression is compiled from user input (new RegExp(input)). Attackers can supply a catastrophic-backtracking pattern that blocks the event loop (ReDoS), or change what the expression matches.',
    help: 'Escape input before building a pattern (e.g. escape-string-regexp or lodash escapeRegExp), or match with string methods (includes, startsWith) instead.',
    cwe: ['CWE-1333', 'CWE-400'],
    owasp: [OWASP.injection],
    severity: 'medium',
    confidence: 'high',
    prefilter: ['RegExp'],
  },
  (file) => {
    const c = collector();
    for (const call of callsAndNews(file)) {
      const name = file.resolveCallee(call);
      if (name !== 'RegExp' && name !== 'window.RegExp' && name !== 'globalThis.RegExp') continue;
      // A command-line tool compiling the pattern its user passed (process.argv) is expected.
      const taint = file.taint((call.arguments as Node[])[0], { accept: (s) => s !== 'process.argv' });
      if (taint) c.push(file.at(call, { confidence: taint.level }));
    }
    return c.out;
  },
);
