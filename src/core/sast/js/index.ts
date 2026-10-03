import type { AstRule, RuleMatch } from '../rule.js';

/**
 * Parse a JavaScript/TypeScript file (or the script blocks of a .vue/.svelte file) and run
 * the AST rules on it. Returns null when the file can't be parsed.
 *
 * Stub: replaced by the Babel-based implementation.
 */
export function runJsRules(_rel: string, _text: string, _rules: AstRule[]): { matches: Array<RuleMatch & { ruleId: string }>; errors: string[] } | null {
  return { matches: [], errors: [] };
}
