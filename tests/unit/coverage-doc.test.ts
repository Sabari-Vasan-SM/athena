import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderCoverageMatrix } from '../../src/core/report/coverage-matrix.js';
import { REPO_ROOT } from '../helpers.js';

describe('docs/coverage.md', () => {
  it('matches the rule registries (run `npm run docs:coverage` to regenerate)', async () => {
    await expect(renderCoverageMatrix()).toMatchFileSnapshot(path.join(REPO_ROOT, 'docs', 'coverage.md'));
  });
});
