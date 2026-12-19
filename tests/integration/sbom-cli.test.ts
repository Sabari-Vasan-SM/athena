import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runPipeline } from '../../src/services/pipeline.js';
import { cleanupProjects, makeProject, runCli } from '../helpers.js';

afterAll(cleanupProjects);

describe('athena sbom', () => {
  it('writes deterministic CycloneDX 1.6 and SPDX 2.3 SBOMs', async () => {
    const dir = await makeProject({
      'package.json': JSON.stringify({ name: 'demo-shop', version: '1.2.3' }),
      'package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { name: 'demo-shop', version: '1.2.3' },
          'node_modules/zod': { version: '4.0.0', license: 'MIT', integrity: 'sha512-AQID' },
        },
      }),
    });
    await runPipeline({ root: dir, mode: 'init', agents: [] });

    const r1 = await runCli(['sbom', '--format', 'cyclonedx'], dir);
    expect(r1.code, r1.stderr).toBe(0);
    const cdx = JSON.parse(r1.stdout);
    expect(cdx.bomFormat).toBe('CycloneDX');
    expect(cdx.specVersion).toBe('1.6');
    expect(cdx.components[0]).toMatchObject({ name: 'zod', version: '4.0.0', purl: 'pkg:npm/zod@4.0.0' });

    const r2 = await runCli(['sbom', '--format', 'spdx', '-o', 'out/sbom.spdx.json'], dir);
    expect(r2.code, r2.stderr).toBe(0);
    const spdx = JSON.parse(await fs.readFile(path.join(dir, 'out/sbom.spdx.json'), 'utf8'));
    expect(spdx.spdxVersion).toBe('SPDX-2.3');
    expect(spdx.packages.some((p: { name: string }) => p.name === 'zod')).toBe(true);
  }, 60_000);
});
