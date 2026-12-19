import type { Confidence, Severity } from '../findings/finding.js';

/**
 * Athena's built-in static analysis rules. Two kinds:
 *
 * - `ast` rules (JavaScript/TypeScript): run over a Babel AST with a small scope model
 *   and local ("taint-lite") data flow inside one function. See `js/`.
 * - `pattern` rules (Python, Go, Java, PHP, Ruby): a linear regular expression applied
 *   line by line to text whose comments and string contents were masked by `text/lexer`,
 *   after a cheap substring prefilter on the raw file.
 *
 * Every rule reports the confidence of each match. `low` confidence findings are shown
 * as "Potential …" (hotspots to review), never as confirmed vulnerabilities. Athena does
 * no cross-file or cross-function taint tracking and does not claim to.
 */

export const SAST_LANGUAGES = ['javascript', 'typescript', 'python', 'go', 'java', 'php', 'ruby'] as const;
export type SastLanguage = (typeof SAST_LANGUAGES)[number];

export interface RuleMeta {
  /** `sast/<lang>/<name>`, e.g. `sast/js/eval`, `sast/py/subprocess-shell`. */
  id: string;
  /** Bump when the rule's matching changes (part of RULESET_VERSION: invalidates cached results). */
  version: number;
  languages: SastLanguage[];
  title: string;
  /** What the rule detects and why it matters. Plain text. */
  description: string;
  /** What to do about it. Plain text. */
  help: string;
  cwe: string[];
  /** OWASP Top 10 2021 ids, e.g. `A03:2021`. */
  owasp: string[];
  severity: Severity;
  /** Confidence when a match doesn't report its own. */
  confidence: Confidence;
  helpUrl?: string;
}

/** One match in one file. Lines and columns are 1-based. */
export interface RuleMatch {
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  /** Overrides the rule's default confidence (e.g. taint-lite: direct source → high, via a local → medium). */
  confidence?: Confidence;
  /** Specific message; defaults to the rule description's first sentence. Never include secret values. */
  message?: string;
  /**
   * [start, end) columns (0-based, on the match's first line) to mask before fingerprinting,
   * for rules that match a literal value (e.g. a hardcoded JWT secret). The value must
   * never reach a fingerprint, message or report.
   */
  mask?: [number, number];
}

export interface PatternContext {
  /** The raw line. Use only for positions — never copy its text into a message. */
  line: string;
  /** The same line with comments and string contents masked (same length). */
  masked: string;
  /** 0-based index of the line. */
  index: number;
  /** All masked lines of the file (for small look-arounds such as "is there an import of X"). */
  maskedLines: string[];
  /** The masked file joined by "\n" (for whole-file checks; precomputed once). */
  maskedText: string;
}

export interface PatternRule extends RuleMeta {
  kind: 'pattern';
  /** The rule runs only when the raw file contains at least one of these substrings. */
  prefilter: string[];
  /**
   * Applied to each masked line (global flag not required; the engine finds every match).
   * Must be linear-time: every built-in pattern is linted for ReDoS by the test suite.
   */
  pattern: RegExp;
  /** Optional refinement of a match: false drops it; an object adjusts it. */
  check?(m: RegExpExecArray, ctx: PatternContext): boolean | Partial<RuleMatch>;
  /** Run the pattern on the raw line instead of the masked one (rare: rules about string literals). */
  raw?: boolean;
}

/**
 * AST rule for JavaScript/TypeScript. `run` receives the parsed file from `js/` (typed
 * there as `JsFile`); kept `unknown` here so this module has no parser dependency.
 */
export interface AstRule extends RuleMeta {
  kind: 'ast';
  prefilter: string[];
  run(file: unknown): RuleMatch[];
}

export type SastRule = PatternRule | AstRule;

/** Result of analyzing one file (cached by content hash + RULESET_VERSION). */
export interface SastFileResult {
  language: SastLanguage | null;
  /** Why the file was not analyzed (minified, too large, parse failed, …). */
  skipped?: 'minified' | 'too-large' | 'parse-error' | 'unsupported';
  matches: Array<RuleMatch & { ruleId: string }>;
  /** Rules that threw on this file (their ids); reported in coverage. */
  errors?: string[];
}
