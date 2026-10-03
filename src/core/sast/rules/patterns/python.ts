import type { PatternRule } from '../../rule.js';
import { callArgs, confidenceFor, enclosingCallee, exprKind, fileHas, patternRule, rawLiteralAt, shape, splitArgs } from './util.js';

const py = (r: Parameters<typeof patternRule>[1]): PatternRule => patternRule('python', r);

/** Obvious untrusted input in Python web/CLI code. */
const PY_SOURCE = /\brequest\.(?:args|form|values|json|data|files|cookies|headers|GET|POST|body|query_params|get_json)\b|\binput\s*\(|\bsys\.argv\b/;

const firstArg = (inner: string) => splitArgs(inner)[0]?.text ?? '';

/** A string built by f-string interpolation, % formatting, .format() or + concatenation. */
function isFormatted(expr: string): boolean {
  const s = shape(expr, 'python');
  if (!s.literals) return false;
  if (s.interps.length) return true;
  return s.idents.length > 0 && /[%+]|\.\s*format\s*\(/.test(s.outside);
}

export const PYTHON_RULES: PatternRule[] = [
  py({
    id: 'sast/py/eval-exec',
    title: 'eval/exec of a dynamic string',
    description:
      'eval() or exec() runs a value that is not a string literal. If any part of it can be influenced by a user, they can run arbitrary Python code in the process.',
    help: 'Do not evaluate code built at runtime. Parse data with json.loads or ast.literal_eval, and dispatch on known names with a dict of allowed functions.',
    cwe: ['CWE-95'],
    owasp: ['A03:2021'],
    severity: 'high',
    confidence: 'medium',
    prefilter: ['eval', 'exec'],
    pattern: /(?<![\w.])(?:eval|exec)\s*\(/,
    check(m, ctx) {
      if (/\bdef\s+$/.test(ctx.masked.slice(0, m.index))) return false;
      const { inner } = callArgs(ctx, m.index + m[0].length - 1);
      const kind = exprKind(firstArg(inner), 'python');
      if (kind === 'empty' || kind === 'literal') return false;
      return { confidence: confidenceFor(PY_SOURCE.test(inner)) };
    },
  }),
  py({
    id: 'sast/py/subprocess-shell',
    title: 'Shell command built from dynamic input',
    description:
      'A command string that is not a literal is run through a shell (shell=True, os.system, os.popen). Shell metacharacters in the dynamic part allow command injection.',
    help: 'Pass the command as a list of arguments without shell=True (subprocess.run(["ls", path])). If a shell is unavoidable, quote every dynamic value with shlex.quote.',
    cwe: ['CWE-78'],
    owasp: ['A03:2021'],
    severity: 'high',
    confidence: 'high',
    prefilter: ['subprocess', 'os.system', 'os.popen'],
    pattern: /\b(?:subprocess\.(?:run|call|check_call|check_output|Popen|getoutput|getstatusoutput)|os\.(?:system|popen))\s*\(/,
    check(m, ctx) {
      const { inner } = callArgs(ctx, m.index + m[0].length - 1);
      const alwaysShell = /^os\.|getoutput|getstatusoutput/.test(m[0]);
      if (!alwaysShell && !/\bshell\s*=\s*True\b/.test(inner)) return false;
      const cmd = firstArg(inner).trim();
      if (cmd.startsWith('[') || cmd.startsWith('(')) return false;
      const kind = exprKind(cmd, 'python');
      if (kind === 'empty' || kind === 'literal') return false;
      if (/\bshlex\.quote\s*\(/.test(cmd)) return false;
      return { confidence: confidenceFor(kind === 'composed' || PY_SOURCE.test(cmd)) };
    },
  }),
  py({
    id: 'sast/py/sql-format',
    title: 'SQL query built with string formatting',
    description:
      'A SQL statement passed to execute()/raw() is built with an f-string, % formatting, .format() or concatenation. Values spliced into SQL text allow SQL injection.',
    help: 'Use query parameters: cursor.execute("SELECT … WHERE id = %s", (user_id,)) — the driver escapes them. For Django use the ORM or raw(sql, params).',
    cwe: ['CWE-89'],
    owasp: ['A03:2021'],
    severity: 'high',
    confidence: 'high',
    prefilter: ['execute', '.raw(', '.extra('],
    pattern: /\.(?:execute|executemany|executescript|raw|extra)\s*\(/,
    check(m, ctx) {
      const { inner } = callArgs(ctx, m.index + m[0].length - 1);
      if (m[0].startsWith('.extra')) {
        // .extra(where=[…], select={…}): any composed string inside.
        const values = splitArgs(inner).flatMap((a) => {
          const v = a.text.replace(/^\s*\w+\s*=/, '').trim();
          return /^[[{(]/.test(v) ? splitArgs(v.slice(1, -1)).map((x) => x.text) : [v];
        });
        return values.some(isFormatted);
      }
      // "…" % x, "…".format(), f"…{x}", "…" + x — but not a lone literal followed by params,
      // nor a literal wrapped in a call such as text("SELECT 1").
      return isFormatted(firstArg(inner));
    },
  }),
  py({
    id: 'sast/py/pickle-load',
    title: 'Deserialization with pickle',
    description:
      'pickle (and cPickle, dill, shelve) can execute arbitrary code while loading. Loading data that an attacker can supply or modify leads to remote code execution.',
    help: 'Only unpickle data you produced and that nobody else can modify (or sign it with hmac and verify before loading). For data exchange use JSON or another data-only format.',
    cwe: ['CWE-502'],
    owasp: ['A08:2021'],
    severity: 'high',
    confidence: 'medium',
    prefilter: ['pickle', 'Pickle', 'dill', 'shelve'],
    pattern: /\b(?:(?:pickle|cPickle|_pickle|dill)\.(?:loads?|Unpickler)|shelve\.open)\s*\(/,
    check(m, ctx) {
      const { inner } = callArgs(ctx, m.index + m[0].length - 1);
      return { confidence: confidenceFor(PY_SOURCE.test(inner) || /\.recv\s*\(/.test(inner)) };
    },
  }),
  py({
    id: 'sast/py/yaml-unsafe-load',
    title: 'Unsafe YAML load',
    description:
      'yaml.load with an unsafe Loader (or yaml.unsafe_load) can construct arbitrary Python objects from tagged YAML, which leads to code execution on untrusted input.',
    help: 'Use yaml.safe_load(data), or yaml.load(data, Loader=yaml.SafeLoader).',
    cwe: ['CWE-502'],
    owasp: ['A08:2021'],
    severity: 'high',
    confidence: 'high',
    prefilter: ['yaml'],
    pattern: /\byaml\.(?:load|load_all|unsafe_load|unsafe_load_all)\s*\(/,
    check(m, ctx) {
      if (m[0].includes('unsafe')) return true;
      const { inner } = callArgs(ctx, m.index + m[0].length - 1);
      if (/\b(?:CSafeLoader|SafeLoader|BaseLoader|FullLoader)\b/.test(inner)) return false;
      if (/\b(?:UnsafeLoader|CUnsafeLoader|CLoader|Loader)\b/.test(inner)) return true;
      // No Loader at all: unsafe on PyYAML < 5.1 (an error on ≥ 6).
      return { confidence: 'medium' };
    },
  }),
  py({
    id: 'sast/py/requests-verify-false',
    title: 'TLS certificate verification disabled',
    description:
      'An HTTP request is made with verify=False, so the server certificate is not checked. Anyone on the network path can intercept or alter the traffic.',
    help: 'Remove verify=False. For an internal CA, pass verify="/path/to/ca-bundle.pem" instead.',
    cwe: ['CWE-295'],
    owasp: ['A07:2021'],
    severity: 'medium',
    confidence: 'high',
    prefilter: ['verify'],
    pattern: /\bverify\s*=\s*False\b/,
    check(m, ctx) {
      if (ctx.masked.charAt(m.index - 1) === '.') return /\b(?:session|s|client|http)\.verify/i.test(ctx.masked);
      const callee = enclosingCallee(ctx, m.index, 6);
      return (
        callee !== null &&
        /^(?:requests|httpx|aiohttp)\.|(?:^|\.)(?:Client|AsyncClient|ClientSession|TCPConnector)$|\.(?:get|post|put|patch|delete|head|options|request|send|stream)$/.test(callee)
      );
    },
  }),
  py({
    id: 'sast/py/flask-debug',
    title: 'Flask app run with debug=True',
    description:
      'app.run(debug=True) enables the Werkzeug interactive debugger, which lets anyone who can reach the server execute arbitrary Python code.',
    help: 'Never enable debug in a deployed app. Read it from configuration (e.g. FLASK_DEBUG) and keep it off in production.',
    cwe: ['CWE-489', 'CWE-94'],
    owasp: ['A05:2021'],
    severity: 'high',
    confidence: 'high',
    prefilter: ['debug'],
    pattern: /\.run\s*\(/,
    check(m, ctx) {
      if (!fileHas(ctx, /\bflask\b|\bFlask\s*\(/i)) return false;
      const { inner } = callArgs(ctx, m.index + m[0].length - 1);
      return /\bdebug\s*=\s*True\b/.test(inner);
    },
  }),
  py({
    id: 'sast/py/django-debug',
    title: 'Django DEBUG enabled in settings',
    description:
      'DEBUG = True in a Django settings module. Debug pages expose source code, settings and environment details, and debug mode keeps every SQL query in memory.',
    help: 'Read DEBUG from the environment and default it to False: DEBUG = os.environ.get("DJANGO_DEBUG") == "1".',
    cwe: ['CWE-489', 'CWE-215'],
    owasp: ['A05:2021'],
    severity: 'medium',
    confidence: 'high',
    prefilter: ['DEBUG'],
    pattern: /^DEBUG\s*=\s*True\b/,
    check(_m, ctx) {
      // Only a settings module: one that configures installed apps or the URL root.
      return fileHas(ctx, /^(?:INSTALLED_APPS|ROOT_URLCONF|MIDDLEWARE)\s*=/m);
    },
  }),
  py({
    id: 'sast/py/weak-hash',
    title: 'Weak hash algorithm (MD5/SHA-1)',
    description:
      'MD5 and SHA-1 are broken for collision resistance and must not protect passwords, signatures or integrity checks against an attacker.',
    help: 'Use hashlib.sha256 (or better) for integrity, and a password hash (argon2, bcrypt, scrypt, hashlib.pbkdf2_hmac) for passwords. If the hash is not used for security, pass usedforsecurity=False.',
    cwe: ['CWE-327', 'CWE-328'],
    owasp: ['A02:2021'],
    severity: 'medium',
    confidence: 'medium',
    prefilter: ['hashlib'],
    pattern: /\bhashlib\.(?:md5|sha1|new)\s*\(/,
    check(m, ctx) {
      const open = m.index + m[0].length - 1;
      const { inner } = callArgs(ctx, open);
      if (/\busedforsecurity\s*=\s*False\b/.test(inner)) return false;
      if (!m[0].includes('new')) return true;
      const name = rawLiteralAt(ctx, open, open + 1 + (inner.split(',')[0]?.length ?? 0));
      return name !== null && /^(?:md5|sha1|md4|sha-1)$/i.test(name.trim());
    },
  }),
  py({
    id: 'sast/py/insecure-tempfile',
    title: 'Insecure temporary file (tempfile.mktemp)',
    description:
      'tempfile.mktemp returns a name without creating the file; another process can create it first (a race) and make the program write to a file it controls.',
    help: 'Use tempfile.mkstemp(), NamedTemporaryFile() or TemporaryDirectory(), which create the file atomically.',
    cwe: ['CWE-377'],
    owasp: ['A01:2021'],
    severity: 'medium',
    confidence: 'high',
    prefilter: ['mktemp'],
    pattern: /\btempfile\.mktemp\s*\(/,
  }),
  py({
    id: 'sast/py/jinja-autoescape-off',
    title: 'Jinja2 autoescaping disabled',
    description:
      'A Jinja2 Environment or Template is created with autoescape=False, so variables rendered into HTML are not escaped and can inject scripts (XSS).',
    help: 'Use autoescape=True or jinja2.select_autoescape(["html", "xml"]), and mark trusted markup explicitly with Markup.',
    cwe: ['CWE-79', 'CWE-116'],
    owasp: ['A03:2021'],
    severity: 'medium',
    confidence: 'high',
    prefilter: ['autoescape'],
    pattern: /\b(?:Environment|Template)\s*\(/,
    check(m, ctx) {
      if (!fileHas(ctx, /\bjinja2\b/)) return false;
      const { inner } = callArgs(ctx, m.index + m[0].length - 1);
      return /\bautoescape\s*=\s*False\b/.test(inner);
    },
  }),
];
