import type { Confidence } from '../../../findings/finding.js';
import { bestConf, calls, collector, isBool, jsRule, objectOf, OWASP, prop, unwrap, type Node } from './util.js';

const SHELL = new Set(['child_process.exec', 'child_process.execSync', 'shelljs.exec']);
const NO_SHELL = new Set(['child_process.spawn', 'child_process.spawnSync', 'child_process.execFile', 'child_process.execFileSync', 'child_process.fork']);

export const commandInjection = jsRule(
  {
    id: 'sast/js/command-injection',
    title: 'OS command injection',
    description:
      'A shell command is built from data that is not a constant (child_process.exec/execSync, or spawn/execFile with shell: true). If user input reaches it, an attacker can run arbitrary commands on the server.',
    help: 'Use execFile/spawn with an argument array and no shell, so arguments are never interpreted by a shell. Validate any user-chosen value against an allow-list.',
    cwe: ['CWE-78'],
    owasp: [OWASP.injection],
    severity: 'critical',
    confidence: 'high',
    prefilter: ['child_process', 'shelljs'],
  },
  (file) => {
    const c = collector();
    for (const call of calls(file)) {
      const name = file.resolveCallee(call);
      if (!name) continue;
      const args = call.arguments as Node[];
      if (!args[0]) continue;
      let conf: Confidence | null = null;
      if (SHELL.has(name)) {
        conf = file.confidence(args[0], { hotspot: true });
      } else if (NO_SHELL.has(name)) {
        const opts = objectOf(file, args.find((a, i) => i > 0 && objectOf(file, a)) ?? null);
        const shell = prop(opts, 'shell');
        const usesShell = isBool(shell, true) || unwrap(shell)?.type === 'StringLiteral';
        if (usesShell) {
          conf = file.confidence(args[0], { hotspot: true });
          const argv = unwrap(args[1]);
          if (argv?.type === 'ArrayExpression') for (const a of argv.elements as Node[]) conf = bestConf(conf, file.confidence(a, { hotspot: true }));
        } else {
          // No shell: only a user-chosen program is a problem (arguments can't inject commands).
          conf = file.taint(args[0])?.level ?? null;
        }
      }
      if (conf) c.push(file.at(call, { confidence: conf, ...(conf === 'low' ? { message: 'A shell command is built from a non-constant value; check that no user input can reach it.' } : {}) }));
    }
    return c.out;
  },
);
