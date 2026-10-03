import type { PatternContext, PatternRule } from '../../rule.js';
import { callArgs, exprKind, isAllCaps, nearbyBefore, patternRule, shape, splitArgs } from './util.js';

const rb = (r: Parameters<typeof patternRule>[1]): PatternRule => patternRule('ruby', r);

/** Request input in Rails/Rack code. */
const RB_SOURCE = /\b(?:params|cookies)\b|\brequest\.(?:params|query_string|body|headers|env|raw_post|query_parameters|request_parameters)\b/;
const notMethodDef = (ctx: PatternContext, at: number) => !/\bdef\s+(?:self\.)?$/.test(ctx.masked.slice(0, at));

/**
 * Arguments of a Ruby call whose name ends at `at`: the parenthesized list, or (without
 * parentheses) the rest of the line up to a block or a trailing modifier.
 */
function rbArgs(ctx: PatternContext, at: number): string {
  const s = ctx.masked;
  if (s.charAt(at) === '(') return callArgs(ctx, at).inner;
  if (s.charAt(at) !== ' ' && s.charAt(at) !== '\t') return '';
  let rest = s.slice(at);
  // A block or block-pass, not arguments: `.select { |x| … }`, `.select(&:"…")`.
  if (/^\s*[{&]/.test(rest)) return '';
  let depth = 0;
  for (let j = 0; j < rest.length; j++) {
    const c = rest.charAt(j);
    if (c === '(' || c === '[' || c === '{') {
      if (c === '{' && depth === 0 && rest.slice(0, j).trim() && !/#$/.test(rest.slice(0, j))) {
        rest = rest.slice(0, j);
        break;
      }
      depth++;
    } else if (c === ')' || c === ']' || c === '}') depth--;
    else if (depth === 0 && /\s/.test(c) && /^\s+(?:if|unless|while|until|rescue|do|and|or)\b/.test(rest.slice(j))) {
      rest = rest.slice(0, j);
      break;
    }
  }
  return rest;
}

const firstArg = (inner: string) => splitArgs(inner)[0]?.text ?? '';
/** The argument is a string literal (possibly concatenated or formatted), not e.g. an Arel node. */
const startsWithString = (arg: string) => /^\s*(?:["'`]|%[qQ]?[([{<|!])/.test(arg);
/** Interpolations that cannot carry SQL/shell/HTML metacharacters (or are escaped). */
const SAFE_INTERP = /\.to_i\b|\.to_f\b|\.to_d\b|\bInteger\(|\bFloat\(|quote|sanitize|escape|\btable_name\b|\bcolumn_name\b|quoted_|\.id\b|primary_key|shellescape|Shellwords|\.count\b|\.size\b|\.length\b/;

/** Composed string whose interpolations aren't all obviously safe. */
function riskyComposed(expr: string): boolean {
  if (/^\s*<</.test(expr)) return false;
  const s = shape(expr, 'ruby');
  if (!s.literals) return false;
  const interps = s.interps.filter((t) => !SAFE_INTERP.test(t));
  const idents = s.idents.filter((w) => !isAllCaps(w));
  if (s.interps.length && !interps.length && !idents.length) return false;
  return interps.length > 0 || (idents.length > 0 && /[+%]/.test(s.outside));
}

/** Text of the receiver ending right before `end` (balanced brackets, identifiers, ivars, a string). */
function receiverBefore(s: string, end: number): string {
  let j = end - 1;
  let depth = 0;
  while (j >= 0) {
    const c = s.charAt(j);
    if (c === ')' || c === ']' || c === '}') depth++;
    else if (c === '(' || c === '[' || c === '{') {
      if (depth === 0) break;
      depth--;
    } else if ((c === '"' || c === "'") && depth === 0) {
      const o = s.lastIndexOf(c, j - 1);
      if (o < 0) break;
      j = o - 1;
      continue;
    } else if (depth === 0 && !/[\w.@:$?!]/.test(c)) break;
    j--;
  }
  return s.slice(j + 1, end);
}

const HTML_SAFE_HELPERS = /^(?:t|translate|I18n\.t|sanitize|safe_join|content_tag|tag\.\w+|render|escape_javascript|j|h|html_escape|ERB::Util\.html_escape|strip_tags|simple_format|link_to|image_tag|json_escape|raw)\s*\(/;

export const RUBY_RULES: PatternRule[] = [
  rb({
    id: 'sast/rb/eval-send',
    title: 'Dynamic code evaluation or method dispatch',
    description:
      'eval/instance_eval/class_eval runs a string that is not a literal, or send/public_send/constantize is driven by request parameters. An attacker can run code or call arbitrary methods and classes.',
    help: 'Never eval strings built at runtime. For dynamic dispatch, map the input to an allow-list of method or class names before calling send/constantize.',
    cwe: ['CWE-95', 'CWE-470'],
    owasp: ['A03:2021'],
    severity: 'high',
    confidence: 'high',
    prefilter: ['eval', 'send', 'constantize'],
    pattern: /(?<![\w.:$@])(?:eval|instance_eval|class_eval|module_eval)\b|\.(?:instance_eval|class_eval|module_eval|send|public_send|__send__|constantize|safe_constantize)\b/,
    check(m, ctx) {
      const name = m[0].replace(/^\./, '');
      const at = m.index + m[0].length;
      if (/[?!=]/.test(ctx.masked.charAt(at))) return false;
      // An allow-list check next to the dispatch (ALLOWED.include?(params[:m])) makes it deliberate.
      const allowListed = () => nearbyBefore(ctx, /\.(?:include\?|in\?|member\?)/, 3);
      if (name === 'constantize' || name === 'safe_constantize') return RB_SOURCE.test(receiverBefore(ctx.masked, m.index)) && !allowListed();
      if (!notMethodDef(ctx, m.index)) return false;
      const args = rbArgs(ctx, at);
      const arg = firstArg(args);
      if (/send$/.test(name)) return RB_SOURCE.test(arg) && !allowListed();
      const kind = exprKind(arg, 'ruby');
      if (kind === 'empty' || kind === 'literal' || /^\s*(?:<<|do\b|\{)/.test(arg)) return false;
      if (RB_SOURCE.test(args)) return true;
      // class_eval "def #{name}…" metaprogramming is common and usually safe: only report plain eval.
      return name === 'eval' ? { confidence: 'medium' } : false;
    },
  }),
  rb({
    id: 'sast/rb/sql-interpolation',
    title: 'SQL fragment built with string interpolation',
    description:
      'An ActiveRecord query method (where, order, find_by_sql, execute …) receives SQL text built with "#{…}" interpolation or concatenation. Values spliced into SQL allow SQL injection.',
    help: 'Pass values as bind parameters: where("name = ?", name) or where(name: name); for ORDER BY, map input to an allow-list of columns and directions.',
    cwe: ['CWE-89'],
    owasp: ['A03:2021'],
    severity: 'high',
    confidence: 'high',
    prefilter: ['#{', '+'],
    pattern:
      /\.(?:where|rewhere|not|find_by_sql|count_by_sql|order|reorder|pluck|joins|group|having|select|from|lock|execute|exec_query|exec_update|exec_delete|exec_insert|select_all|select_one|select_value|select_values|select_rows|update_all|delete_all|calculate)\b/,
    check(m, ctx) {
      const at = m.index + m[0].length;
      if (/[?!=]/.test(ctx.masked.charAt(at))) return false;
      const args = rbArgs(ctx, at);
      const arg = firstArg(args);
      if (!startsWithString(arg) || !riskyComposed(arg)) return false;
      return { confidence: RB_SOURCE.test(arg) ? 'high' : 'medium' };
    },
  }),
  rb({
    id: 'sast/rb/command-interpolation',
    title: 'Shell command built with string interpolation',
    description:
      'A shell command (system, exec, spawn, backticks, %x, IO.popen, Open3) is a string with "#{…}" interpolation or concatenation. Shell metacharacters in the value allow command injection.',
    help: 'Pass the program and its arguments separately (system("git", "log", ref)) so no shell is involved, or escape each value with Shellwords.escape.',
    cwe: ['CWE-78'],
    owasp: ['A03:2021'],
    severity: 'high',
    confidence: 'high',
    prefilter: ['#{', '+'],
    pattern:
      /(?<![\w.:$@])(?:system|exec|spawn)\b|\b(?:IO\.popen|Open3\.(?:popen3|popen2|popen2e|capture2|capture2e|capture3|pipeline_r|pipeline_w|pipeline)|Kernel\.(?:system|exec|spawn)|PTY\.spawn)\b|`|%x[([{<|!]/,
    check(m, ctx) {
      let arg: string;
      if (m[0] === '`') {
        if (/[$:]/.test(ctx.masked.charAt(m.index - 1)) || /\bdef\s+(?:self\.)?$/.test(ctx.masked.slice(0, m.index))) return false;
        if ((ctx.masked.slice(0, m.index).split('`').length - 1) % 2 === 1) return false;
        const e = ctx.masked.indexOf('`', m.index + 1);
        arg = ctx.masked.slice(m.index, e < 0 ? undefined : e + 1);
      } else if (m[0].startsWith('%x')) {
        arg = ctx.masked.slice(m.index);
      } else {
        const at = m.index + m[0].length;
        if (/[?!=:]/.test(ctx.masked.charAt(at)) || !notMethodDef(ctx, m.index)) return false;
        const args = splitArgs(rbArgs(ctx, at));
        // An env hash may come first: system({"A" => "b"}, cmd).
        const first = args[0]?.text.trim().startsWith('{') ? args[1] : args[0];
        // Multiple arguments run without a shell (unless the first is the whole command).
        if (args.length > 1 && first === args[0]) return false;
        arg = first?.text ?? '';
        if (!startsWithString(arg)) return false;
      }
      if (!riskyComposed(arg)) return false;
      return { confidence: RB_SOURCE.test(arg) ? 'high' : 'medium' };
    },
  }),
  rb({
    id: 'sast/rb/unsafe-load',
    title: 'Unsafe deserialization (YAML.load / Marshal.load)',
    description:
      'Marshal.load, YAML.unsafe_load and (before Psych 4) YAML.load can instantiate arbitrary Ruby objects. Loading attacker-controlled data leads to remote code execution.',
    help: 'Use YAML.safe_load (with an explicit permitted_classes list if needed) and JSON for data exchange; never Marshal.load data a user can supply or modify.',
    cwe: ['CWE-502'],
    owasp: ['A08:2021'],
    severity: 'high',
    confidence: 'medium',
    prefilter: ['YAML', 'Psych', 'Marshal'],
    pattern: /\b(?:YAML|Psych)\.(?:load|load_file|load_stream|unsafe_load|unsafe_load_file)\b(?![?!])|\bMarshal\.(?:load|restore)\b/,
    check(m, ctx) {
      const at = m.index + m[0].length;
      const args = rbArgs(ctx, at);
      if (m[0].includes('unsafe_')) return { confidence: 'high' };
      const tainted = RB_SOURCE.test(args);
      if (m[0].startsWith('Marshal')) {
        // Marshal.load(Marshal.dump(x)) is the deep-copy idiom.
        if (/^\s*\(?\s*Marshal\.dump\b/.test(args)) return false;
        return { confidence: tainted || /\bBase64\.\w*decode64\b/.test(args) ? 'high' : 'medium' };
      }
      if (/\b(?:permitted_classes|permitted_symbols|safe)\s*:/.test(args)) return false;
      // Local configuration files are not attacker data (and YAML.load is safe_load on Psych >= 4).
      if (!tainted && (m[0].endsWith('load_file') || /^\s*\(?\s*(?:File|IO|Pathname)\b|^\s*\(?\s*\w+\.read\b/.test(args))) return false;
      return { confidence: tainted ? 'high' : 'medium' };
    },
  }),
  rb({
    id: 'sast/rb/html-safe',
    title: 'Unescaped HTML (html_safe / raw)',
    description:
      'html_safe or raw() marks a dynamic value as safe HTML, so Rails will not escape it. If it contains user input, this is cross-site scripting (XSS).',
    help: 'Let Rails escape the value (plain <%= %>), or clean it with sanitize() and build markup with content_tag / safe_join instead of html_safe.',
    cwe: ['CWE-79'],
    owasp: ['A03:2021'],
    severity: 'medium',
    confidence: 'medium',
    prefilter: ['html_safe', 'raw'],
    pattern: /\.html_safe\b(?!\?)|(?<![\w.:$@])raw\b/,
    check(m, ctx) {
      if (m[0] === 'raw') {
        const at = m.index + 3;
        // raw(x) / raw @x / raw "…" / raw user.bio — not a local variable named raw.
        if (!notMethodDef(ctx, m.index) || /[!&|]\s*$/.test(ctx.masked.slice(0, m.index))) return false;
        if (!/^(?:\(|\s+(?:[@"']|[a-z_]\w*\s*[.[(]))/.test(ctx.masked.slice(at))) return false;
        const arg = firstArg(rbArgs(ctx, at)).trim();
        if (HTML_SAFE_HELPERS.test(arg)) return false;
        const kind = exprKind(arg, 'ruby', isAllCaps);
        if (kind === 'literal' || kind === 'empty') return false;
        if (kind === 'composed' && !riskyComposed(arg)) return false;
        return { confidence: RB_SOURCE.test(arg) ? 'high' : 'medium' };
      }
      const recv = receiverBefore(ctx.masked, m.index).trim();
      if (!recv) return false;
      if (RB_SOURCE.test(recv)) return { confidence: 'high' };
      const last = recv.charAt(recv.length - 1);
      if (last === '"' || last === "'" || last === ')') {
        if (last === ')' && !recv.startsWith('"')) return false;
        return riskyComposed(recv) ? { confidence: 'medium' } : false;
      }
      if (isAllCaps(recv.replace(/^.*::/, ''))) return false;
      return { confidence: 'medium' };
    },
  }),
];
