import type { Scanner } from '../types.js';
import type { ExternalOptions } from './common.js';
import { gitleaksScanner } from './gitleaks.js';
import { osvScanner } from './osv-scanner.js';
import { semgrepScanner } from './semgrep.js';
import { trivyScanner } from './trivy.js';

export type { ExternalOptions, ToolEvent, ParseContext } from './common.js';
export { DEFAULT_EXTERNAL_TIMEOUT_MS } from './common.js';
export { runTool, toolEnv, detectTool, runFailure, type RunToolOptions, type ToolRun, type ToolInfo } from './run-tool.js';
export { semgrepScanner, parseSemgrep, findSemgrepConfigs, semgrepArgs } from './semgrep.js';
export { gitleaksScanner, parseGitleaks, gitleaksArgs } from './gitleaks.js';
export { trivyScanner, parseTrivy, trivyArgs, hasCachedTrivyDb } from './trivy.js';
export { osvScanner, parseOsv, osvArgs } from './osv-scanner.js';
export { mergeAcrossEngines } from './dedupe.js';

/**
 * Optional external engines, in run order. Each one runs only when installed and not
 * `off` in policy; otherwise it records `unavailable` / `skipped` coverage.
 */
export function externalScanners(opts: ExternalOptions): Scanner[] {
  return [semgrepScanner(opts), gitleaksScanner(opts), trivyScanner(opts), osvScanner(opts)];
}
