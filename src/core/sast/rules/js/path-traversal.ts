import { calls, collector, guardedInFunction, isResponseName, jsRule, methodName, objectOf, OWASP, prop, receiver, type Node } from './util.js';

const FS_ROOTS = new Set(['fs', 'fs-extra', 'graceful-fs', 'fsPromises', 'fsp']);
const FS_METHODS = new Set([
  'readFile',
  'readFileSync',
  'writeFile',
  'writeFileSync',
  'appendFile',
  'appendFileSync',
  'createReadStream',
  'createWriteStream',
  'unlink',
  'unlinkSync',
  'rm',
  'rmSync',
  'rmdir',
  'rmdirSync',
  'readdir',
  'readdirSync',
  'open',
  'openSync',
  'copyFile',
  'copyFileSync',
  'rename',
  'renameSync',
  'truncate',
  'truncateSync',
  'outputFile',
  'outputFileSync',
  'readJson',
  'readJSON',
  'readJsonSync',
  'writeJson',
  'writeJSON',
  'writeJsonSync',
  'remove',
  'removeSync',
]);
const TWO_PATHS = new Set(['copyFile', 'copyFileSync', 'rename', 'renameSync']);

export const pathTraversal = jsRule(
  {
    id: 'sast/js/path-traversal',
    title: 'Path traversal',
    description:
      'A file path built from user input is passed to a file system call (fs read/write/unlink/createReadStream, res.sendFile/res.download). Input such as "../../etc/passwd" can reach files outside the intended directory.',
    help: 'Resolve the path against a fixed base directory and check that the result is still inside it (path.resolve + startsWith(base + path.sep)), or keep only path.basename() of the input. For res.sendFile pass the { root } option.',
    cwe: ['CWE-22'],
    owasp: [OWASP.accessControl],
    severity: 'high',
    confidence: 'high',
    prefilter: ['fs', 'sendFile', 'download'],
  },
  (file) => {
    const c = collector();
    for (const call of calls(file)) {
      const m = methodName(call);
      if (!m) continue;
      const args = call.arguments as Node[];
      const targets: Node[] = [];
      if (FS_METHODS.has(m)) {
        const path = file.resolveCallee(call) ?? '';
        const root = path.split('.')[0]!;
        if (!FS_ROOTS.has(root) || path.split('.').length < 2) continue;
        if (args[0]) targets.push(args[0]);
        if (TWO_PATHS.has(m) && args[1]) targets.push(args[1]);
      } else if ((m === 'sendFile' || m === 'download') && isResponseName(receiver(call))) {
        // res.sendFile(name, { root }) is protected against "..": send() refuses to leave root.
        if (args.slice(1).some((a) => prop(objectOf(file, a), 'root'))) continue;
        if (args[0]) targets.push(args[0]);
      } else continue;
      for (const t of targets) {
        // A CLI reading the file its own user named (process.argv) is not traversal.
        const taint = file.taint(t, { accept: (s) => s !== 'process.argv' });
        if (!taint || guardedInFunction(file, t)) continue;
        c.push(file.at(call, { confidence: taint.level }));
        break;
      }
    }
    return c.out;
  },
);
