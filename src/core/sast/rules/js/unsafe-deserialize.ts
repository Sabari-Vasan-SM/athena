import type { Confidence } from '../../../findings/finding.js';
import { callsAndNews, collector, jsRule, objectOf, OWASP, prop, type Node } from './util.js';

const VM = new Set(['vm.runInNewContext', 'vm.runInThisContext', 'vm.runInContext', 'vm.compileFunction', 'vm.Script']);

export const unsafeDeserialize = jsRule(
  {
    id: 'sast/js/unsafe-deserialize',
    title: 'Unsafe deserialization',
    description:
      'Data is deserialized or evaluated by an API that can execute code: node-serialize unserialize(), js-yaml load() with the full (JavaScript-types) schema, or the vm module on request data. A crafted payload runs arbitrary code on the server (vm is not a security sandbox).',
    help: 'Use JSON.parse for data, js-yaml load() with the default safe schema (js-yaml 4), and never pass user input to vm. Remove node-serialize.',
    cwe: ['CWE-502', 'CWE-94'],
    owasp: [OWASP.integrity],
    severity: 'high',
    confidence: 'high',
    prefilter: ['node-serialize', 'unserialize', 'FULL_SCHEMA', 'vm'],
  },
  (file) => {
    const c = collector();
    for (const call of callsAndNews(file)) {
      const name = file.resolveCallee(call) ?? '';
      const args = call.arguments as Node[];
      let conf: Confidence | null = null;
      if (name === 'node-serialize.unserialize') {
        // Any non-constant input: the library executes functions embedded in the payload.
        conf = file.taint(args[0])?.level ?? (file.isConstant(args[0]) ? null : 'medium');
      } else if (/^js-yaml\.(load|loadAll)$/.test(name)) {
        const schema = args.map((a) => prop(objectOf(file, a), 'schema')).find(Boolean);
        const schemaName = schema ? (file.resolvePath(schema) ?? '') : '';
        if (/(^|\.)(DEFAULT_FULL_SCHEMA|FULL_SCHEMA)$/.test(schemaName)) conf = file.taint(args[0])?.level ?? (file.isConstant(args[0]) ? null : 'medium');
      } else if (VM.has(name)) {
        conf = file.taint(args[0])?.level ?? null;
      }
      if (conf) c.push(file.at(call, { confidence: conf }));
    }
    return c.out;
  },
);
