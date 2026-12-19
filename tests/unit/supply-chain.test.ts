import { afterAll, describe, expect, it } from 'vitest';
import { AthenaConfig } from '../../src/core/config.js';
import { scanLicenses } from '../../src/core/scanners/licenses.js';
import { matchLicensePolicy, resolveLocalLicenses } from '../../src/core/supply-chain/licenses.js';
import { parseLockfile } from '../../src/core/supply-chain/lockfiles/index.js';
import { buildPurl } from '../../src/core/supply-chain/purl.js';
import { renderCycloneDx, renderSpdx } from '../../src/core/supply-chain/sbom.js';
import { cleanupProjects, makeProject } from '../helpers.js';

afterAll(cleanupProjects);

describe('purl', () => {
  it('encodes scoped npm names and normalizes pypi names', () => {
    expect(buildPurl('npm', '@babel/parser', '8.0.5')).toBe('pkg:npm/%40babel/parser@8.0.5');
    expect(buildPurl('pypi', 'My_Pkg.Name', '1.2.3')).toBe('pkg:pypi/my-pkg-name@1.2.3');
    expect(buildPurl('golang', 'github.com/gin-gonic/gin', 'v1.9.1')).toBe('pkg:golang/github.com/gin-gonic/gin@v1.9.1');
  });
});

describe('lockfile parsers', () => {
  it('parses npm package-lock v3, pnpm-lock, and yarn.lock (v1 + berry)', () => {
    const pkgLock = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { name: 'app', version: '1.0.0' },
        'node_modules/zod': { version: '4.0.0', license: 'MIT', integrity: 'sha512-AQID' },
        'node_modules/vitest': { version: '5.0.0', dev: true },
      },
    });
    const r1 = parseLockfile('package-lock.json', pkgLock)!;
    expect(r1.components).toHaveLength(2);
    expect(r1.components[0]).toMatchObject({ name: 'zod', version: '4.0.0', scope: 'prod', licenses: ['MIT'] });
    expect(r1.components[0]?.hashes[0]).toEqual({ alg: 'SHA-512', value: '010203' });
    expect(r1.components[1]?.scope).toBe('dev');

    const pnpm = `lockfileVersion: '9.0'\npackages:\n  '@scope/pkg@1.2.0':\n    resolution: {integrity: sha512-AQID}\n    dev: false\n`;
    const r2 = parseLockfile('pnpm-lock.yaml', pnpm)!;
    expect(r2.components[0]).toMatchObject({ name: '@scope/pkg', version: '1.2.0', purl: 'pkg:npm/%40scope/pkg@1.2.0', scope: 'prod' });

    const yarnV1 = `# yarn lockfile v1\n\nlodash@^4.17.21:\n  version "4.17.21"\n  integrity sha512-AQID\n`;
    const r3 = parseLockfile('yarn.lock', yarnV1)!;
    expect(r3.components[0]).toMatchObject({ name: 'lodash', version: '4.17.21' });

    const yarnBerry = `__metadata:\n  version: 8\n"chalk@npm:^5.0.0":\n  version: 5.3.0\n  checksum: 10/deadbeef\n`;
    const r4 = parseLockfile('yarn.lock', yarnBerry)!;
    expect(r4.components[0]).toMatchObject({ name: 'chalk', version: '5.3.0' });
  });

  it('parses poetry.lock, uv.lock, Pipfile.lock, and requirements.txt', () => {
    const poetry = `[[package]]\nname = "requests"\nversion = "2.31.0"\ncategory = "main"\nfiles = [{file = "r.whl", hash = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}]\n`;
    expect(parseLockfile('poetry.lock', poetry)!.components[0]).toMatchObject({ ecosystem: 'pypi', name: 'requests', version: '2.31.0', scope: 'prod' });

    const uv = `[[package]]\nname = "pytest"\nversion = "8.0.0"\nsdist = {hash = "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}\n`;
    expect(parseLockfile('uv.lock', uv)!.components[0]).toMatchObject({ ecosystem: 'pypi', name: 'pytest', version: '8.0.0' });

    const pipfile = JSON.stringify({ default: { flask: { version: '==3.0.0' } }, develop: { ruff: { version: '==0.5.0' } } });
    const pf = parseLockfile('Pipfile.lock', pipfile)!;
    expect(pf.components).toHaveLength(2);
    expect(pf.components.find((c) => c.name === 'ruff')?.scope).toBe('dev');

    const reqs = `# comment\n-r base.txt\ndjango==5.0.1 ; python_version >= "3.10"\n`;
    expect(parseLockfile('requirements.txt', reqs)!.components[0]).toMatchObject({ name: 'django', version: '5.0.1' });
  });

  it('parses go.sum, Cargo.lock, composer.lock, and Gemfile.lock', () => {
    const gosum = `github.com/pkg/errors v0.9.1 h1:AQID\ngithub.com/pkg/errors v0.9.1/go.mod h1:BAUG\n`;
    const gs = parseLockfile('go.sum', gosum)!;
    expect(gs.components).toHaveLength(1);
    expect(gs.components[0]?.hashes[0]?.value).toBe('010203');

    const cargo = `[[package]]\nname = "serde"\nversion = "1.0.200"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"\n`;
    expect(parseLockfile('Cargo.lock', cargo)!.components[0]).toMatchObject({ ecosystem: 'cargo', name: 'serde', version: '1.0.200' });

    const composer = JSON.stringify({
      packages: [{ name: 'monolog/monolog', version: '3.5.0', license: ['MIT'], dist: { shasum: '0123456789abcdef0123456789abcdef01234567' } }],
      'packages-dev': [{ name: 'phpunit/phpunit', version: '11.0.0', license: ['BSD-3-Clause'] }],
    });
    const comp = parseLockfile('composer.lock', composer)!;
    expect(comp.components).toHaveLength(2);
    expect(comp.components[0]?.licenses).toEqual(['MIT']);
    expect(comp.components[1]?.scope).toBe('dev');

    const gem = `GEM\n  specs:\n    rack (3.0.9)\n    rails (7.1.3)\n`;
    expect(parseLockfile('Gemfile.lock', gem)!.components).toHaveLength(2);
  });
});

describe('local licenses & policy', () => {
  it('resolves licenses from node_modules, site-packages, and cargo cache without network', async () => {
    const dir = await makeProject({
      'node_modules/alpha/package.json': JSON.stringify({ name: 'alpha', version: '1.0.0', license: 'GPL-3.0-only' }),
      'site-packages/demo-1.0.0.dist-info/METADATA': 'Metadata-Version: 2.1\nName: demo\nVersion: 1.0.0\nLicense-Expression: Apache-2.0\n\n',
      'cargo/registry/src/index/tiny-0.1.0/Cargo.toml': '[package]\nname = "tiny"\nversion = "0.1.0"\nlicense = "MIT OR Apache-2.0"\n',
      'package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { name: 'proj', version: '1.0.0' },
          'node_modules/alpha': { version: '1.0.0' },
          'node_modules/unknown-pkg': { version: '1.0.0' },
        },
      }),
    });

    const enriched = await resolveLocalLicenses(
      dir,
      [
        { ecosystem: 'npm', name: 'alpha', version: '1.0.0', purl: buildPurl('npm', 'alpha', '1.0.0'), scope: 'prod', licenses: [], hashes: [], manifest: 'package-lock.json', packagePath: 'node_modules/alpha' },
        { ecosystem: 'pypi', name: 'demo', version: '1.0.0', purl: buildPurl('pypi', 'demo', '1.0.0'), scope: 'prod', licenses: [], hashes: [], manifest: 'requirements.txt' },
        { ecosystem: 'cargo', name: 'tiny', version: '0.1.0', purl: buildPurl('cargo', 'tiny', '0.1.0'), scope: 'unknown', licenses: [], hashes: [], manifest: 'Cargo.lock' },
        { ecosystem: 'npm', name: 'unknown-pkg', version: '1.0.0', purl: buildPurl('npm', 'unknown-pkg', '1.0.0'), scope: 'prod', licenses: [], hashes: [], manifest: 'package-lock.json', packagePath: 'node_modules/unknown-pkg' },
      ],
      { cargoHome: `${dir}/cargo`, sitePackagesDirs: [`${dir}/site-packages`] },
    );

    expect(enriched[0]?.licenses).toEqual(['GPL-3.0-only']);
    expect(enriched[1]?.licenses).toEqual(['Apache-2.0']);
    expect(enriched[2]?.licenses).toEqual(['MIT OR Apache-2.0']);
    expect(enriched[3]?.licenses).toEqual([]);
    expect(matchLicensePolicy(['MIT OR Apache-2.0'], ['Apache-2.0'])).toBe('Apache-2.0');

    const scan = await scanLicenses({ root: dir, config: AthenaConfig.parse({}), mode: 'all' }, { deny: ['GPL-3.0-only'], warn: ['MIT'] });
    expect(scan.findings).toHaveLength(1);
    expect(scan.findings[0]).toMatchObject({ ruleId: 'license/denied', severity: 'high', label: 'FACT' });
    expect(scan.coverage[0]?.reason).toContain('1 UNKNOWN');
  });
});

describe('SBOM rendering', () => {
  it('produces deterministic CycloneDX 1.6 and SPDX 2.3 JSON with purl, scope, and hashes', () => {
    const components = [
      {
        ecosystem: 'npm' as const,
        name: 'zod',
        version: '4.0.0',
        purl: 'pkg:npm/zod@4.0.0',
        scope: 'prod' as const,
        licenses: ['MIT'],
        hashes: [{ alg: 'SHA-512' as const, value: 'abcd' }],
        manifest: 'package-lock.json',
      },
    ];
    const cdx1 = renderCycloneDx(components, { projectName: 'demo', projectVersion: '1.0.0', toolVersion: '0.5.0' });
    const cdx2 = renderCycloneDx(components, { projectName: 'demo', projectVersion: '1.0.0', toolVersion: '0.5.0' });
    expect(cdx1).toEqual(cdx2);
    expect(cdx1).toMatchObject({ bomFormat: 'CycloneDX', specVersion: '1.6' });

    const spdx1 = renderSpdx(components, { projectName: 'demo', projectVersion: '1.0.0', toolVersion: '0.5.0' });
    const spdx2 = renderSpdx(components, { projectName: 'demo', projectVersion: '1.0.0', toolVersion: '0.5.0' });
    expect(spdx1).toEqual(spdx2);
    expect(spdx1).toMatchObject({ spdxVersion: 'SPDX-2.3', dataLicense: 'CC0-1.0' });
  });
});
