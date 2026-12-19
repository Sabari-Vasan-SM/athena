import type { PatternRule } from '../../rule.js';
import { callArgs, exprKind, fileHas, isAllCaps, patternRule, rawLiteralAt, splitArgs, textFrom } from './util.js';

const java = (r: Parameters<typeof patternRule>[1]): PatternRule => patternRule('java', r);

const SQL_WORDS = /\b(?:select|insert\s+into|update|delete\s+from|where|order\s+by|from)\b/i;
const SHELLS = /^(?:(?:\/usr)?\/bin\/)?(?:sh|bash|zsh|ksh|cmd|cmd\.exe|powershell|powershell\.exe|pwsh)$/i;
const JAVA_SOURCE = /\b(?:getParameter|getHeader|getQueryString|getCookies|getInputStream|getReader)\s*\(/;

export const JAVA_RULES: PatternRule[] = [
  java({
    id: 'sast/java/sql-concat',
    title: 'SQL query built with string concatenation',
    description:
      'A SQL/JPQL statement is built by concatenating a non-constant value into the query text. Values spliced into SQL allow SQL injection.',
    help: 'Use a PreparedStatement with ? placeholders (or named parameters with JPA setParameter) and bind every value.',
    cwe: ['CWE-89'],
    owasp: ['A03:2021'],
    severity: 'high',
    confidence: 'high',
    prefilter: ['execute', 'prepare', 'createQuery', 'createNativeQuery', 'createSQLQuery', 'query', 'addBatch'],
    pattern:
      /\.(?:executeQuery|executeUpdate|executeLargeUpdate|execute|addBatch|prepareStatement|prepareCall|createQuery|createNativeQuery|createSQLQuery|query|queryForObject|queryForList|queryForMap|queryForRowSet|update|batchUpdate)\s*\(/,
    check(m, ctx) {
      const open = m.index + m[0].length - 1;
      const { inner } = callArgs(ctx, open);
      const q = splitArgs(inner)[0]?.text ?? '';
      const formatted = /\bString\.format\s*\(/.test(q) || /\.formatted\s*\(/.test(q);
      if (!formatted && !(exprKind(q, 'java', isAllCaps) === 'composed' && q.includes('+'))) return false;
      // Generic method names (execute/query/update): require SQL text in a literal on this line.
      if (/^\.(?:execute|query\w*|update|batchUpdate|addBatch)\s*\($/.test(m[0])) {
        let found = false;
        for (let j = open; j < ctx.masked.length && !found; j++) {
          if (ctx.masked.charAt(j) !== '"') continue;
          const e = ctx.masked.indexOf('"', j + 1);
          if (e < 0) break;
          found = SQL_WORDS.test(ctx.line.slice(j + 1, e));
          j = e;
        }
        if (!found) return false;
      }
      return true;
    },
  }),
  java({
    id: 'sast/java/runtime-exec',
    title: 'OS command built from dynamic input',
    description:
      'Runtime.exec or ProcessBuilder runs a command that is not a literal (or a shell with a dynamic command string). An attacker who controls part of it can run other commands.',
    help: 'Run a fixed program with separate, validated arguments (new ProcessBuilder("git", "log", ref)); never pass user input to "sh -c" or build a command string by concatenation.',
    cwe: ['CWE-78'],
    owasp: ['A03:2021'],
    severity: 'high',
    confidence: 'high',
    prefilter: ['exec(', 'ProcessBuilder'],
    pattern: /\b(?:getRuntime\(\)\s*\.exec|new\s+ProcessBuilder)\s*\(/,
    check(m, ctx) {
      const open = m.index + m[0].length - 1;
      const { inner } = callArgs(ctx, open);
      let args = splitArgs(inner);
      let base = open + 1;
      // Unwrap new String[]{…} / Arrays.asList(…) / List.of(…) as the only argument.
      const only = args.length === 1 ? args[0]!.text : '';
      const wrap = /^\s*(?:new\s+String\s*\[\s*\]\s*\{|Arrays\.asList\s*\(|List\.of\s*\()/.exec(only);
      if (wrap) {
        const innerList = only.slice(wrap[0].length).replace(/[)}]\s*$/, '');
        base += wrap[0].length;
        args = splitArgs(innerList);
      }
      if (!args.length) return false;
      if (args.length === 1 && !wrap && m[0].includes('exec')) {
        // exec(String): the string is split on spaces and run.
        const kind = exprKind(args[0]!.text, 'java', isAllCaps);
        if (kind === 'composed') return true;
        if (kind === 'dynamic' && JAVA_SOURCE.test(inner)) return true;
        return kind === 'dynamic' ? { confidence: 'medium' } : false;
      }
      const first = args[0]!;
      const k0 = exprKind(first.text, 'java', isAllCaps);
      if (k0 === 'composed') return true;
      if (k0 === 'dynamic') {
        if (/\.(?:toArray|split)\s*\(|^\s*(?:cmd|command|args|argv|list)\w*\s*$/i.test(first.text) && args.length === 1) return false;
        return { confidence: 'medium' };
      }
      // A literal shell with a dynamic command string: "sh", "-c", cmd.
      const shellName = rawLiteralAt(ctx, base + first.start, base + first.start + first.text.length);
      if (shellName && SHELLS.test(shellName) && args.length >= 3) {
        const k2 = exprKind(args.slice(2).map((a) => a.text).join(','), 'java', isAllCaps);
        if (k2 === 'composed' || k2 === 'dynamic') return { confidence: k2 === 'composed' ? 'high' : 'medium' };
      }
      return false;
    },
  }),
  java({
    id: 'sast/java/object-input-stream',
    title: 'Java deserialization of untrusted data',
    description:
      'ObjectInputStream.readObject or XMLDecoder deserializes arbitrary classes from the input. With gadget classes on the classpath, a crafted stream leads to remote code execution.',
    help: 'Do not deserialize untrusted data with Java serialization. Use a data format (JSON with a schema), or restrict classes with an ObjectInputFilter allow-list (JEP 290).',
    cwe: ['CWE-502'],
    owasp: ['A08:2021'],
    severity: 'high',
    confidence: 'medium',
    prefilter: ['ObjectInputStream', 'XMLDecoder'],
    pattern: /\bnew\s+(?:ObjectInputStream|XMLDecoder)\s*\(/,
    check(m, ctx) {
      if (m[0].includes('XMLDecoder')) return { confidence: 'high' };
      if (!fileHas(ctx, /\.readObject\s*\(|\.readUnshared\s*\(/)) return false;
      // Filtered / validating streams.
      if (fileHas(ctx, /\bsetObjectInputFilter\b|\bObjectInputFilter\b|\bresolveClass\s*\(|\bValidatingObjectInputStream\b/)) return false;
      return true;
    },
  }),
  java({
    id: 'sast/java/xxe',
    title: 'XML parser without XXE protection',
    description:
      'An XML parser factory is created in a file that never disables DOCTYPEs or external entities. Parsing untrusted XML can then read local files or reach internal hosts (XXE).',
    help: 'Disable DOCTYPEs: factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true); for StAX set XMLInputFactory.SUPPORT_DTD to false; or set XMLConstants.ACCESS_EXTERNAL_DTD/SCHEMA to "".',
    cwe: ['CWE-611'],
    owasp: ['A05:2021'],
    severity: 'high',
    confidence: 'medium',
    prefilter: ['DocumentBuilderFactory', 'SAXParserFactory', 'XMLInputFactory'],
    pattern: /\b(?:DocumentBuilderFactory|SAXParserFactory|XMLInputFactory)\.new(?:Default)?(?:Instance|Factory)\s*\(/,
    check(_m, ctx) {
      // Any explicit hardening in the file counts (precision over recall).
      return !fileHas(
        ctx,
        /\bsetFeature\s*\(|\bsetExpandEntityReferences\s*\(\s*false|\bACCESS_EXTERNAL_(?:DTD|SCHEMA|STYLESHEET)\b|\bFEATURE_SECURE_PROCESSING\b|\bSUPPORT_DTD\b|\bIS_SUPPORTING_EXTERNAL_ENTITIES\b/,
      );
    },
  }),
  java({
    id: 'sast/java/weak-hash-cipher',
    title: 'Weak hash or cipher (MD5/SHA-1/DES/RC4/ECB)',
    description:
      'MessageDigest or Cipher is requested with a weak algorithm: MD5/SHA-1 (broken collision resistance), DES/3DES/RC4/RC2/Blowfish, or ECB mode (bare "AES" defaults to AES/ECB), which leaks patterns in the plaintext.',
    help: 'Use SHA-256 or better for hashing, a password hash (PBKDF2, bcrypt, argon2) for passwords, and AES/GCM/NoPadding with a random IV for encryption.',
    cwe: ['CWE-327', 'CWE-328'],
    owasp: ['A02:2021'],
    severity: 'medium',
    confidence: 'high',
    prefilter: ['getInstance'],
    pattern: /\b(?:MessageDigest|Cipher)\.getInstance\s*\(\s*"/,
    check(m, ctx) {
      const q = m.index + m[0].length - 1;
      const e = ctx.masked.indexOf('"', q + 1);
      if (e < 0) return false;
      const alg = ctx.line.slice(q + 1, e).trim().toUpperCase();
      if (m[0].startsWith('MessageDigest')) return /^(?:MD2|MD4|MD5|SHA|SHA-?1)$/.test(alg) ? { confidence: 'medium' } : false;
      return /^(?:DES|DESEDE|TRIPLEDES|RC2|RC4|ARCFOUR|BLOWFISH)(?:\/|$)/.test(alg) || /\/ECB\//.test(alg) || alg === 'AES';
    },
  }),
  java({
    id: 'sast/java/trust-all-certs',
    title: 'TLS certificate or hostname verification disabled',
    description:
      'A TrustManager that accepts every certificate, or a HostnameVerifier that accepts every host, disables TLS authentication: anyone on the network path can impersonate the server.',
    help: 'Use the default TrustManager and HostnameVerifier. For a private CA, load it into a KeyStore and build a TrustManagerFactory from it.',
    cwe: ['CWE-295'],
    owasp: ['A07:2021'],
    severity: 'high',
    confidence: 'high',
    prefilter: ['checkServerTrusted', 'HostnameVerifier', 'SSLSession', 'ALLOW_ALL_HOSTNAME_VERIFIER'],
    pattern:
      /\bvoid\s+checkServerTrusted\s*\(|\bboolean\s+verify\s*\(\s*(?:final\s+)?String\s+\w+\s*,\s*(?:final\s+)?SSLSession\s+\w+\s*\)|\bset(?:Default)?HostnameVerifier\s*\(\s*\(\s*\w+\s*,\s*\w+\s*\)\s*->\s*true\b|\bALLOW_ALL_HOSTNAME_VERIFIER\b|\bnew\s+NoopHostnameVerifier\s*\(|\bNoopHostnameVerifier\.INSTANCE\b/,
    check(m, ctx) {
      if (/^\s*import\b/.test(ctx.masked)) return false;
      const rest = textFrom(ctx, m.index + m[0].length, 6);
      if (m[0].includes('checkServerTrusted')) {
        // Body is empty (comments are masked): `) throws … { }`.
        return /^[^{;]*\)\s*(?:throws\s[^{;]*)?\{\s*\}/.test(rest);
      }
      if (/^boolean/.test(m[0])) return /^\s*\{\s*return\s+true\s*;\s*\}/.test(rest);
      return true;
    },
  }),
];
