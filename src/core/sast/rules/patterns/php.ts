import type { PatternContext, PatternRule } from '../../rule.js';
import { callArgs, exprKind, nearbyBefore, patternRule, perFile, shape, splitArgs } from './util.js';

const php = (r: Parameters<typeof patternRule>[1]): PatternRule => patternRule('php', r);

const SUPERGLOBAL = /\$_(?:GET|POST|REQUEST|COOKIE|FILES)\b/;
/** $_SERVER keys a client controls (the key itself is masked, so it's read from the raw line). */
const SERVER_TAINTED = /\$_SERVER\s*\[\s*['"](?:HTTP_\w+|QUERY_STRING|REQUEST_URI|PHP_SELF|PATH_INFO|argv)['"]/;

/** Does the (masked) text read request input? `raw` is the raw line, for $_SERVER keys. */
function userInput(masked: string, raw: string): boolean {
  return SUPERGLOBAL.test(masked) || (/\$_SERVER\b/.test(masked) && SERVER_TAINTED.test(raw));
}

/** Variables assigned directly from request input somewhere in the file ($id = $_GET['id']). */
function taintedVars(ctx: PatternContext): Set<string> {
  return perFile(ctx, 'php:tainted-vars', () => scanTaintedVars(ctx.maskedText));
}

function scanTaintedVars(maskedText: string): Set<string> {
  const out = new Set<string>();
  const re = /(\$[A-Za-z_]\w*)\s*=\s*[^;=\n]{0,200}?\$_(?:GET|POST|REQUEST|COOKIE|FILES)\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(maskedText)) !== null) out.add(m[1]!);
  return out;
}

const VARS = /\$[A-Za-z_]\w*/g;
const fnPrefix = /(?<![\w>:$\\])/.source;

export const PHP_RULES: PatternRule[] = [
  php({
    id: 'sast/php/eval-assert',
    title: 'eval/assert/create_function on dynamic code',
    description:
      'eval(), string assert() or create_function() runs PHP code built from a non-literal value. If any part of it is user-influenced, an attacker can run arbitrary code.',
    help: 'Remove eval of dynamic code. Dispatch on an allow-list of known functions instead, and use closures rather than create_function.',
    cwe: ['CWE-95'],
    owasp: ['A03:2021'],
    severity: 'high',
    confidence: 'medium',
    prefilter: ['eval', 'assert', 'create_function'],
    pattern: new RegExp(`${fnPrefix}(?:eval|assert|create_function)\\s*\\(`),
    check(m, ctx) {
      if (/\bfunction\s+&?\s*$/.test(ctx.masked.slice(0, m.index))) return false;
      const { inner } = callArgs(ctx, m.index + m[0].length - 1);
      const tainted = userInput(inner, ctx.line);
      if (m[0].startsWith('create_function')) {
        const kinds = splitArgs(inner).map((a) => exprKind(a.text, 'php'));
        return kinds.some((k) => k === 'composed' || k === 'dynamic') ? { confidence: tainted ? 'high' : 'medium' } : false;
      }
      const arg = splitArgs(inner)[0]?.text ?? '';
      const kind = exprKind(arg, 'php');
      if (m[0].startsWith('assert')) {
        // assert($x > 0) is an expression, not code: only a string built from input is eval'd (PHP < 8).
        return kind === 'composed' || tainted ? { confidence: tainted ? 'high' : 'medium' } : false;
      }
      if (kind === 'empty' || kind === 'literal') return false;
      return { confidence: tainted ? 'high' : 'medium' };
    },
  }),
  php({
    id: 'sast/php/command-exec-superglobal',
    title: 'OS command built from request input',
    description:
      'A shell command (system, exec, shell_exec, passthru, popen, proc_open or backticks) includes a request superglobal ($_GET, $_POST, $_REQUEST, $_COOKIE …). This is command injection.',
    help: 'Do not pass request data to a shell. Validate against an allow-list, and wrap every dynamic argument with escapeshellarg().',
    cwe: ['CWE-78'],
    owasp: ['A03:2021'],
    severity: 'critical',
    confidence: 'high',
    prefilter: ['$_GET', '$_POST', '$_REQUEST', '$_COOKIE', '$_SERVER', '$_FILES'],
    pattern: new RegExp(`${fnPrefix}(?:system|exec|shell_exec|passthru|popen|proc_open|pcntl_exec)\\s*\\(|\``),
    check(m, ctx) {
      let text: string;
      if (m[0] === '`') {
        const before = ctx.masked.slice(0, m.index).split('`').length - 1;
        if (before % 2 === 1) return false;
        const e = ctx.masked.indexOf('`', m.index + 1);
        text = ctx.masked.slice(m.index + 1, e < 0 ? undefined : e);
      } else {
        if (/\bfunction\s+&?\s*$/.test(ctx.masked.slice(0, m.index))) return false;
        text = callArgs(ctx, m.index + m[0].length - 1).inner;
      }
      if (/\bescapeshell(?:arg|cmd)\s*\(/.test(text)) return false;
      return userInput(text, ctx.line);
    },
  }),
  php({
    id: 'sast/php/sql-superglobal',
    title: 'SQL query built from variables',
    description:
      'A SQL query passed to mysqli_query/->query/pg_query is built by interpolating or concatenating variables (or request input) into the SQL text. This allows SQL injection.',
    help: 'Use prepared statements with bound parameters (PDO::prepare + execute([$id]), mysqli_prepare + bind_param); never splice values into SQL text.',
    cwe: ['CWE-89'],
    owasp: ['A03:2021'],
    severity: 'high',
    confidence: 'high',
    prefilter: ['query', 'prepare', '->exec'],
    pattern: /(?:\b(?:mysqli_query|mysql_query|mysqli_multi_query|mysqli_real_query|pg_query|pg_send_query|sqlite_query|db2_exec)|->(?:query|exec|multi_query|real_query|prepare))\s*\(/,
    check(m, ctx) {
      const { inner } = callArgs(ctx, m.index + m[0].length - 1);
      const args = splitArgs(inner);
      // Procedural APIs take the connection first (pg_query may omit it).
      let q = args[0]?.text ?? '';
      if (!m[0].startsWith('->') && args.length > 1) q = args[1]!.text;
      if (/\b(?:intval|floatval|esc_sql|addslashes|\w*escape\w*|quote)\s*\(|\(\s*(?:int|float)\s*\)/.test(q)) return false;
      const s = shape(q, 'php');
      if (!s.literals) return false;
      if (userInput(q, ctx.line)) return { confidence: 'high' };
      const vars = [...s.interps.join(' ').matchAll(VARS), ...s.outside.matchAll(VARS)].map((x) => x[0]);
      // WordPress table prefixes and table-name properties are not user data.
      // SQL fragments assembled elsewhere ($placeholders, $whereClause) are reported only with direct input.
      const risky = vars.filter((v) => !/^\$(?:wpdb|this|table\w*|\w*prefix\w*|\w*(?:placeholders?|condition|clause)\w*)$/i.test(v));
      if (!risky.length) return false;
      const tainted = taintedVars(ctx);
      return { confidence: risky.some((v) => tainted.has(v)) ? 'high' : 'medium' };
    },
  }),
  php({
    id: 'sast/php/include-variable',
    title: 'File inclusion with a dynamic path',
    description:
      'include/require loads a path built from a variable. If the variable carries request input, an attacker can include arbitrary local files (or remote URLs when allow_url_include is on).',
    help: 'Map the input to a fixed allow-list of files (e.g. a match/switch or array lookup) and include only those; never build include paths from request data.',
    cwe: ['CWE-98', 'CWE-22'],
    owasp: ['A03:2021'],
    severity: 'high',
    confidence: 'high',
    prefilter: ['include', 'require'],
    pattern: /\b(?:include|include_once|require|require_once)\b/,
    check(m, ctx) {
      if (/(?:->|::|\$|\bfunction\s+)\s*$/.test(ctx.masked.slice(0, m.index))) return false;
      const rest = ctx.masked.slice(m.index + m[0].length);
      if (/^\s*[:=]/.test(rest)) return false;
      const end = rest.search(/;|\?>/);
      const expr = end < 0 ? rest : rest.slice(0, end);
      if (!/\$/.test(expr)) return false;
      if (userInput(expr, ctx.line)) return true;
      const tainted = taintedVars(ctx);
      const vars = [...expr.matchAll(VARS)].map((x) => x[0]);
      if (vars.some((v) => tainted.has(v))) return true;
      // A bare variable (autoloaders, `require $file;`) is too common to report.
      if (exprKind(expr.replace(/^\s*\(|\)\s*$/g, ''), 'php') !== 'composed') return false;
      if (nearbyBefore(ctx, /\b(?:in_array|array_key_exists|file_exists|is_file|basename|realpath|preg_match)\s*\(/, 3)) return false;
      return { confidence: 'medium' };
    },
  }),
  php({
    id: 'sast/php/unserialize',
    title: 'unserialize() on dynamic data',
    description:
      'unserialize() on data that may come from a user can instantiate arbitrary classes and trigger magic methods (__wakeup, __destruct): PHP object injection, often leading to code execution.',
    help: 'Use json_decode for data exchange. If unserialize is required, pass ["allowed_classes" => false] (or an explicit class list) as the second argument.',
    cwe: ['CWE-502'],
    owasp: ['A08:2021'],
    severity: 'high',
    confidence: 'medium',
    prefilter: ['unserialize'],
    pattern: new RegExp(`${fnPrefix}unserialize\\s*\\(`),
    check(m, ctx) {
      if (/\bfunction\s+&?\s*$/.test(ctx.masked.slice(0, m.index))) return false;
      const { inner } = callArgs(ctx, m.index + m[0].length - 1);
      const args = splitArgs(inner);
      const kind = exprKind(args[0]?.text ?? '', 'php');
      if (kind === 'empty' || kind === 'literal') return false;
      // ['allowed_classes' => false] (or a class list): the key is masked, so read the raw line.
      if (args.length > 1 && /allowed_classes/.test(ctx.line) && !/=>\s*true\b/.test(args[1]!.text)) return false;
      const tainted = userInput(inner, ctx.line) || [...inner.matchAll(VARS)].some((v) => taintedVars(ctx).has(v[0]));
      return { confidence: tainted ? 'high' : 'medium' };
    },
  }),
];
