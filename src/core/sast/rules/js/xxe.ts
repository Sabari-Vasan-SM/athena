import { calls, collector, isBool, jsRule, objectOf, OWASP, prop, tail, type Node } from './util.js';

const LIB = /^(libxmljs|libxmljs2|libxml|libxmljs\.default)\./;

export const xxe = jsRule(
  {
    id: 'sast/js/xxe',
    title: 'XML external entity (XXE) processing',
    description:
      'XML is parsed with libxmljs and entity substitution enabled (noent: true). A document with external entities can read local files, reach internal URLs or exhaust memory.',
    help: 'Parse untrusted XML with noent: false (the default) and without DTD loading (dtdload: false), or use a parser that does not resolve external entities.',
    cwe: ['CWE-611'],
    owasp: [OWASP.misconfig],
    severity: 'high',
    confidence: 'high',
    prefilter: ['noent'],
  },
  (file) => {
    const c = collector();
    for (const call of calls(file)) {
      const name = file.resolveCallee(call) ?? '';
      if (!LIB.test(name) || !/^parseXml(String)?(Async)?$/.test(tail(name))) continue;
      const args = call.arguments as Node[];
      if (!isBool(prop(objectOf(file, args[1]), 'noent'), true)) continue;
      if (file.isConstant(args[0])) continue;
      c.push(file.at(call, { confidence: file.taint(args[0])?.level ?? 'medium' }));
    }
    return c.out;
  },
);
