import type { PatternRule } from '../../rule.js';
import { GO_RULES } from './go.js';
import { JAVA_RULES } from './java.js';
import { PHP_RULES } from './php.js';
import { PYTHON_RULES } from './python.js';
import { RUBY_RULES } from './ruby.js';

/** Pattern rules for Python, Go, Java, PHP and Ruby. */
export const PATTERN_RULES: PatternRule[] = [...PYTHON_RULES, ...GO_RULES, ...JAVA_RULES, ...PHP_RULES, ...RUBY_RULES];
