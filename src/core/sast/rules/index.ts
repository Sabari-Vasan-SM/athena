import crypto from 'node:crypto';
import type { SastRule } from '../rule.js';
import { JS_RULES } from './js/index.js';
import { PATTERN_RULES } from './patterns/index.js';

export const SAST_RULES: SastRule[] = [...JS_RULES, ...PATTERN_RULES];

/** Bump when the engine changes how rules run (masking, matching, positions). */
const ENGINE_REVISION = 1;

/** Identifies the ruleset that produced cached results; any rule change invalidates them. */
export const RULESET_VERSION = `${ENGINE_REVISION};${crypto
  .createHash('sha256')
  .update(SAST_RULES.map((r) => `${r.id}@${r.version}`).sort().join(','))
  .digest('hex')
  .slice(0, 16)}`;
