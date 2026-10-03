import type { PatternContext, PatternRule } from '../../rule.js';
import { callArgs, exprKind, fileHas, isAllCaps, patternRule, splitArgs } from './util.js';

const go = (r: Parameters<typeof patternRule>[1]): PatternRule => patternRule('go', r);

/** Import paths stay visible in masked Go (see text/lexer). Unaliased import of `path`? */
const imports = (ctx: PatternContext, path: string): boolean => fileHas(ctx, new RegExp(`(?:^|[\\s(]|\\bimport\\s+)"${path}"`, 'm'));

const SQL_LITERAL = /^\s*(?:select|insert|update|delete|with|replace|merge)\b[\s\S]*%[sv]/i;
const SECRETISH =
  /(?:token|secret|passw(?:or)?d|passwd|nonce|salt|otp|csrf|api_?key|apikey|session_?id|sessionid|reset_?code|private_?key|(?:gen(?:erate)?|new|random|rand|make)_?key)/i;

export const GO_RULES: PatternRule[] = [
  go({
    id: 'sast/go/sql-sprintf',
    title: 'SQL query built with fmt.Sprintf or concatenation',
    description:
      'A SQL statement passed to Query/Exec is built with fmt.Sprintf or string concatenation. Values spliced into SQL text allow SQL injection.',
    help: 'Use placeholders and pass values as arguments: db.Query("SELECT … WHERE id = $1", id) (or ? for MySQL/SQLite).',
    cwe: ['CWE-89'],
    owasp: ['A03:2021'],
    severity: 'high',
    confidence: 'high',
    prefilter: ['database/sql', 'jmoiron/sqlx', 'gorm', 'jackc/pgx', 'go-pg'],
    pattern: /\.(?:Query|QueryContext|QueryRow|QueryRowContext|Exec|ExecContext|Prepare|PrepareContext|Queryx|QueryRowx|MustExec|Select|Get|Raw)\s*\(|\bfmt\.Sprintf\s*\(\s*"/,
    check(m, ctx) {
      if (m[0].startsWith('fmt')) {
        // q := fmt.Sprintf("SELECT … %s", x) — a SQL statement formatted with %s/%v.
        if (/\.(?:Query|Exec|Prepare|QueryRow|Raw|Select|Get)\w*\s*\(/.test(ctx.masked.slice(0, m.index))) return false;
        const q = ctx.masked.indexOf('"', m.index);
        const e = ctx.masked.indexOf('"', q + 1);
        if (e < 0) return false;
        return SQL_LITERAL.test(ctx.line.slice(q + 1, e));
      }
      const { inner } = callArgs(ctx, m.index + m[0].length - 1);
      const args = splitArgs(inner);
      const name = m[0].replace(/^\.|\s*\($/g, '');
      // Context variants (and sqlx Select/Get dest) take the query second.
      const qi = /Context$/.test(name) || name === 'Select' || name === 'Get' ? 1 : 0;
      const q = args[qi]?.text ?? '';
      if (/\bfmt\.Sprintf\s*\(/.test(q)) {
        const inside = q.slice(q.indexOf('Sprintf'));
        return splitArgs(callInner(inside)).length > 1;
      }
      return exprKind(q, 'go', isAllCaps) === 'composed' && q.includes('+');
    },
  }),
  go({
    id: 'sast/go/command-shell',
    title: 'Shell command built from dynamic input',
    description:
      'exec.Command runs a shell ("sh -c", "bash -c", "cmd /c") with a command string that is not a literal. Shell metacharacters in the dynamic part allow command injection.',
    help: 'Run the program directly with separate arguments (exec.Command("git", "log", ref)) instead of through a shell, and validate values that become flags.',
    cwe: ['CWE-78'],
    owasp: ['A03:2021'],
    severity: 'high',
    confidence: 'high',
    prefilter: ['exec.Command'],
    pattern: /\bexec\.Command(?:Context)?\s*\(/,
    check(m, ctx) {
      const open = m.index + m[0].length - 1;
      const { inner } = callArgs(ctx, open, 1);
      const args = splitArgs(inner);
      const k = m[0].includes('Context') ? 1 : 0;
      if (args.length < k + 3) return false;
      const lit = (a: { start: number; text: string }) => {
        const s = a.text.trim();
        if (!/^"\s*"$/.test(s)) return null;
        const from = open + 1 + a.start + a.text.indexOf('"');
        return ctx.line.slice(from + 1, from + s.length - 1);
      };
      const shell = lit(args[k]!);
      const flag = lit(args[k + 1]!);
      if (!shell || !/^(?:(?:\/usr)?\/bin\/)?(?:sh|bash|zsh|dash|ksh|cmd|cmd\.exe|powershell|powershell\.exe|pwsh)$/i.test(shell)) return false;
      if (!flag || !/^(?:-c|\/c|-command)$/i.test(flag)) return false;
      const kind = exprKind(args[k + 2]!.text, 'go', isAllCaps);
      if (kind !== 'composed' && kind !== 'dynamic') return false;
      return { confidence: kind === 'composed' ? 'high' : 'medium' };
    },
  }),
  go({
    id: 'sast/go/tls-insecure-skip-verify',
    title: 'TLS certificate verification disabled',
    description:
      'tls.Config{InsecureSkipVerify: true} accepts any certificate, so anyone on the network path can impersonate the server and read or alter the traffic.',
    help: 'Remove InsecureSkipVerify. For a private CA, add it to tls.Config.RootCAs; for pinning, use VerifyPeerCertificate.',
    cwe: ['CWE-295'],
    owasp: ['A07:2021'],
    severity: 'high',
    confidence: 'high',
    prefilter: ['InsecureSkipVerify'],
    pattern: /\bInsecureSkipVerify\s*[:=]\s*true\b/,
  }),
  go({
    id: 'sast/go/weak-crypto',
    title: 'Weak cryptographic algorithm (MD5/SHA-1/DES/RC4)',
    description:
      'The code uses crypto/md5, crypto/sha1, crypto/des or crypto/rc4. MD5 and SHA-1 are broken for collision resistance; DES and RC4 are broken ciphers.',
    help: 'Use SHA-256 (crypto/sha256) for hashing, AES-GCM or ChaCha20-Poly1305 for encryption, and bcrypt/argon2 for passwords.',
    cwe: ['CWE-327', 'CWE-328'],
    owasp: ['A02:2021'],
    severity: 'medium',
    confidence: 'medium',
    prefilter: ['crypto/md5', 'crypto/sha1', 'crypto/des', 'crypto/rc4'],
    pattern: /\b(?:md5\.(?:New|Sum)|sha1\.(?:New|Sum)|des\.(?:NewCipher|NewTripleDESCipher)|rc4\.NewCipher)\s*\(/,
    check(m, ctx) {
      const pkg = m[0].slice(0, m[0].indexOf('.'));
      if (!imports(ctx, `crypto/${pkg}`)) return false;
      return { confidence: pkg === 'des' || pkg === 'rc4' ? 'high' : 'medium' };
    },
  }),
  go({
    id: 'sast/go/math-rand-security',
    title: 'math/rand used to generate secrets',
    description:
      'math/rand is a predictable generator; values derived from it (tokens, passwords, keys, nonces) can be guessed by an attacker who sees a few outputs or knows the seed.',
    help: 'Generate secrets with crypto/rand (rand.Read, rand.Int, or rand.Text in Go 1.24+).',
    cwe: ['CWE-338'],
    owasp: ['A02:2021'],
    severity: 'medium',
    confidence: 'medium',
    prefilter: ['math/rand'],
    pattern: /\brand\.(?:Int|Intn|Int31|Int31n|Int63|Int63n|Uint32|Uint64|Read|IntN|N|Perm|Shuffle)\s*\(/,
    check(_m, ctx) {
      // `rand` must be math/rand imported without an alias (not crypto/rand).
      if (!imports(ctx, 'math/rand(?:/v2)?') || imports(ctx, 'crypto/rand')) return false;
      if (SECRETISH.test(ctx.masked)) return true;
      // …or inside a function whose name says it makes a secret.
      for (let li = ctx.index; li >= Math.max(0, ctx.index - 40); li--) {
        const l = ctx.maskedLines[li]!;
        if (/^func\b/.test(l)) return SECRETISH.test(l.replace(/\)\s*\{?\s*$/, ''));
      }
      return false;
    },
  }),
];

/** Inner text of the first `(...)` in s (same line). */
function callInner(s: string): string {
  const open = s.indexOf('(');
  let depth = 0;
  for (let j = open; j < s.length; j++) {
    const c = s.charAt(j);
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) return s.slice(open + 1, j);
    }
  }
  return s.slice(open + 1);
}
