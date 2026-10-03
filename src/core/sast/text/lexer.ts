import type { SastLanguage } from '../rule.js';

/**
 * Mask comments and the contents of string literals so pattern rules don't match inside
 * them. The output has exactly the same length and line breaks as the input (masked
 * characters become spaces; string delimiters are kept), so positions stay valid.
 *
 * Stub: replaced by the per-language lexer.
 */
export function maskSource(text: string, _language: SastLanguage): string {
  return text;
}
