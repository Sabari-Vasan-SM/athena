import type { Confidence, Severity } from '../findings/finding.js';

/**
 * Athena's built-in infrastructure-as-code checks.
 *
 * Honesty rules (they shape every check):
 * - Only LITERAL configuration is evaluated. A value that comes from a variable, a module,
 *   a function call, string interpolation, a build argument or a template is UNKNOWN: it
 *   is never flagged, and it is counted in coverage as "not evaluated".
 * - Precision over recall: a check fires on explicit, readable evidence. Where a safe
 *   default could be set elsewhere (another resource, a namespace policy, the base image),
 *   the check either stays silent or reports medium confidence.
 * - Literal secret values never reach a message, title or fingerprint (they are masked).
 */

export const IAC_KINDS = ['dockerfile', 'kubernetes', 'terraform', 'github-actions', 'compose'] as const;
export type IacKind = (typeof IAC_KINDS)[number];

/** Same shape as SAST RuleMeta (src/core/sast/rule.ts), so the rule catalog can list both. */
export interface IacRuleMeta {
  /** `iac/<area>/<name>`, e.g. `iac/docker/root-user`, `iac/k8s/privileged`. */
  id: string;
  /** Bump when the rule's matching changes. */
  version: number;
  /** The IaC kind the rule applies to. */
  kind: IacKind;
  title: string;
  /** What the rule detects and why it matters. Plain text. */
  description: string;
  /** What to do about it. Plain text. */
  help: string;
  cwe: string[];
  /** OWASP Top 10 2021 ids, e.g. `A05:2021`. */
  owasp: string[];
  severity: Severity;
  /** Default confidence (a match may lower it). Only high/medium ship. */
  confidence: Confidence;
  helpUrl?: string;
}

/** One match in one file. Lines and columns are 1-based. */
export interface IacMatch {
  ruleId: string;
  line: number;
  column?: number;
  /** Overrides the rule's default severity (e.g. official actions → low). */
  severity?: Severity;
  confidence?: Confidence;
  /** Specific message. Never includes a secret value. */
  message?: string;
  /** [start, end) 0-based columns on `line` to mask before fingerprinting (literal values). */
  mask?: [number, number];
}

export type IacSkip = 'templated' | 'parse-error' | 'too-large';

export interface IacFileResult {
  kind: IacKind | null;
  skipped?: IacSkip;
  matches: IacMatch[];
  /** Rule-relevant values that were not literal (variables, modules, expressions, substitution). */
  unknown: number;
  /** Terraform module calls (their resources live elsewhere and are not evaluated). */
  modules?: number;
}

/** Collects matches and UNKNOWN counts while a file is checked. */
export class IacCollector {
  readonly matches: IacMatch[] = [];
  unknown = 0;
  modules = 0;
  add(m: IacMatch): void {
    this.matches.push(m);
  }
  notEvaluated(n = 1): void {
    this.unknown += n;
  }
}

// ---------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------

export const SECRET_WORD = /(?:^|_)(?:passwd|password|pass|secret|token|api_?key|access_?key|secret_?key|private_?key|client_?secret|auth_?token|credentials?)(?:$|_)/;
/** Names that are about a secret but don't hold one (a path, a URL, a length, an id, …). */
export const NOT_A_SECRET_SUFFIX =
  /(?:^|_)(?:file|path|url|uri|endpoint|dir|name|length|len|header|type|id|ttl|expiry|expires|timeout|enabled|enable|mode|ref|version|policy|rotation|count|max|min|algorithm|alg|issuer|audience|scope|scopes|prefix|suffix|format|size|limit|lifetime|duration|host|port|user|username|provider|store|backend|location|cookie|required|reset|hint|label|field|env|var|source)$/;

/** Normalize `dbPassword`, `db-password`, `DB.PASSWORD` to `db_password`. */
function snake(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[-.]/g, '_')
    .toLowerCase();
}

/** Does a variable name look like it holds a credential (DB_PASSWORD, API_KEY, githubToken)? */
export function isSecretName(name: string): boolean {
  if (name.length > 120) return false;
  const n = snake(name);
  return SECRET_WORD.test(n) && !NOT_A_SECRET_SUFFIX.test(n);
}

/**
 * Is a literal value plausibly a credential (rather than a placeholder, flag, number,
 * reference or path)? Values with `$` are references and are handled as UNKNOWN by callers.
 */
export function isSecretLikeValue(value: string): boolean {
  const v = value.trim();
  if (v.length < 4) return false;
  if (/^(?:true|false|yes|no|on|off|null|none|nil|undefined)$/i.test(v)) return false;
  if (/^\d+$/.test(v)) return false;
  if (v.startsWith('/') || v.startsWith('./')) return false;
  if (/^<[^>]*>$/.test(v)) return false;
  return true;
}

/** True when a string contains a variable/expression reference rather than a literal. */
export function hasReference(value: string): boolean {
  return value.includes('${') || value.includes('$(') || value.includes('{{') || /\$[A-Za-z_]/.test(value);
}

export type ImageTagIssue = 'latest' | 'untagged' | null;

/**
 * Classify a container image reference. `null` = pinned to a tag or digest. Callers check
 * for references (`$`) first: those are UNKNOWN.
 */
export function imageTagIssue(image: string): ImageTagIssue {
  const ref = image.trim();
  if (!ref || ref.includes('@')) return null;
  const last = ref.slice(ref.lastIndexOf('/') + 1);
  const colon = last.indexOf(':');
  if (colon < 0) return 'untagged';
  return last.slice(colon + 1).toLowerCase() === 'latest' ? 'latest' : null;
}
