import { afterAll, describe, expect, it } from 'vitest';
import { AthenaConfig } from '../../src/core/config.js';
import { scanSast } from '../../src/core/scanners/sast.js';
import { cleanupProjects, makeProject } from '../helpers.js';

afterAll(cleanupProjects);

describe('scanSast', () => {
  it('skips test files by default and analyzes them when includeTests is true', async () => {
    const dir = await makeProject({
      'src/app.js': 'export function run(req) { return eval(req.query.x); }\n',
      'tests/app.test.js': 'export function run(req) { return eval(req.query.x); }\n',
    });
    const config = AthenaConfig.parse({});

    const skipped = await scanSast({ root: dir, config, mode: 'all' }, { noCache: true });
    expect(skipped.findings.map((f) => f.location?.file)).toEqual(['src/app.js']);
    expect(skipped.coverage[0]?.filesScanned).toBe(1);
    expect(skipped.coverage[0]?.reason).toContain('1 test file(s) not analyzed (use --include-tests to analyze them)');

    const included = await scanSast({ root: dir, config, mode: 'all', includeTests: true }, { noCache: true });
    expect(included.findings.map((f) => f.location?.file).sort()).toEqual(['src/app.js', 'tests/app.test.js']);
    expect(included.coverage[0]?.filesScanned).toBe(2);
    expect(included.coverage[0]?.reason).not.toContain('test file(s) not analyzed');
  });
});
