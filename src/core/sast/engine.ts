import type { PatternContext, PatternRule, RuleMatch, SastFileResult, SastLanguage, SastRule } from './rule.js';
import { runJsRules } from './js/index.js';
import { maskSource } from './text/lexer.js';
import { SAST_RULES } from './rules/index.js';

/** Files larger than this are not analyzed (reported as skipped: too large). */
export const MAX_SAST_FILE_BYTES = 1_000_000;
/** Pattern rules stop on a file after this long (the remaining rules are reported as errors). */
export const PATTERN_BUDGET_MS = 2_000;

const EXT: Record<string, SastLanguage> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescript',
  vue: 'javascript',
  svelte: 'javascript',
  py: 'python',
  pyw: 'python',
  go: 'go',
  java: 'java',
  php: 'php',
  rb: 'ruby',
  rake: 'ruby',
};

/** The language Athena analyzes a file as, or null when no rules apply to it. */
export function languageOf(rel: string): SastLanguage | null {
  const base = rel.slice(rel.lastIndexOf('/') + 1).toLowerCase();
  if (base.endsWith('.d.ts') || base.endsWith('.d.mts') || base.endsWith('.d.cts')) return null;
  if (/\.min\.(js|mjs|cjs)$/.test(base)) return null;
  if (base === 'gemfile' || base === 'rakefile') return 'ruby';
  const dot = base.lastIndexOf('.');
  return dot < 0 ? null : (EXT[base.slice(dot + 1)] ?? null);
}

/** Generated or minified code: very long lines dominate. Not analyzed (and reported). */
export function looksMinified(text: string): boolean {
  if (text.length < 2_000) return false;
  let lines = 1;
  let longest = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      longest = Math.max(longest, i - start);
      start = i + 1;
      lines++;
    }
  }
  longest = Math.max(longest, text.length - start);
  return longest > 5_000 || text.length / lines > 400;
}

const firstSentence = (s: string) => (s.match(/^.*?[.!?](?:\s|$)/)?.[0] ?? s).trim();

function runPatternRules(text: string, language: SastLanguage, rules: PatternRule[]): { matches: Array<RuleMatch & { ruleId: string }>; errors: string[] } {
  const matches: Array<RuleMatch & { ruleId: string }> = [];
  const errors: string[] = [];
  if (!rules.length) return { matches, errors };
  const maskedText = maskSource(text, language);
  const rawLines = text.split('\n');
  const maskedLines = maskedText.split('\n');
  const started = Date.now();
  for (const rule of rules) {
    if (Date.now() - started > PATTERN_BUDGET_MS) {
      errors.push(rule.id);
      continue;
    }
    try {
      const re = new RegExp(rule.pattern.source, rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`);
      for (let i = 0; i < maskedLines.length; i++) {
        const target = rule.raw ? rawLines[i]! : maskedLines[i]!;
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(target)) !== null) {
          if (m[0].length === 0) re.lastIndex++;
          const ctx: PatternContext = { line: rawLines[i]!, masked: maskedLines[i]!, index: i, maskedLines, maskedText };
          const verdict = rule.check ? rule.check(m, ctx) : true;
          if (verdict === false) continue;
          const extra = typeof verdict === 'object' ? verdict : {};
          matches.push({ ruleId: rule.id, line: i + 1, column: m.index + 1, endLine: i + 1, endColumn: m.index + m[0].length + 1, ...extra });
        }
      }
    } catch {
      errors.push(rule.id);
    }
  }
  return { matches, errors };
}

/**
 * Analyze one file's text with every rule for its language. Pure: same input, same output
 * (results are cached by content hash and RULESET_VERSION).
 */
export function analyzeFile(rel: string, text: string, rules: SastRule[] = SAST_RULES): SastFileResult {
  const language = languageOf(rel);
  if (!language) return { language: null, skipped: 'unsupported', matches: [] };
  if (Buffer.byteLength(text) > MAX_SAST_FILE_BYTES) return { language, skipped: 'too-large', matches: [] };
  if (looksMinified(text)) return { language, skipped: 'minified', matches: [] };
  const applicable = rules.filter((r) => r.languages.includes(language) && r.prefilter.some((p) => text.includes(p)));
  const ast = applicable.filter((r): r is Extract<SastRule, { kind: 'ast' }> => r.kind === 'ast');
  const patterns = applicable.filter((r): r is PatternRule => r.kind === 'pattern');
  const matches: Array<RuleMatch & { ruleId: string }> = [];
  const errors: string[] = [];
  if (ast.length) {
    const r = runJsRules(rel, text, ast);
    if (!r) return { language, skipped: 'parse-error', matches: [] };
    matches.push(...r.matches);
    errors.push(...r.errors);
  }
  const p = runPatternRules(text, language, patterns);
  matches.push(...p.matches);
  errors.push(...p.errors);
  matches.sort((a, b) => a.line - b.line || a.column - b.column || a.ruleId.localeCompare(b.ruleId));
  return { language, matches, ...(errors.length ? { errors: [...new Set(errors)].sort() } : {}) };
}

export const defaultMessage = (rule: SastRule): string => firstSentence(rule.description);
