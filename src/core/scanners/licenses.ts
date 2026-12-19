import type { CoverageInput, FindingInput } from '../findings/finding.js';
import { packageFingerprint } from '../findings/fingerprint.js';
import { loadPolicy } from '../policy/policy.js';
import { matchLicensePolicy, resolveLocalLicenses, type LocalLicenseOptions } from '../supply-chain/licenses.js';
import { collectProjectComponents } from '../supply-chain/lockfiles/index.js';
import type { Scanner, ScanContext, ScannerOutput } from './types.js';

export const LICENSE_ENGINE = 'athena-licenses';

export interface LicenseScanOptions extends LocalLicenseOptions {
  deny?: string[];
  warn?: string[];
}

export async function scanLicenses(ctx: ScanContext, opts: LicenseScanOptions = {}): Promise<ScannerOutput> {
  const started = Date.now();
  const policy = opts.deny || opts.warn ? null : await loadPolicy(ctx.root).catch(() => null);
  const deny = opts.deny ?? policy?.licenses.deny ?? [];
  const warn = opts.warn ?? policy?.licenses.warn ?? [];

  const supply = await collectProjectComponents(ctx.root, ctx.config, ctx.signal);
  const components = await resolveLocalLicenses(ctx.root, supply.components, opts);

  const findings: FindingInput[] = [];
  let unknownCount = 0;
  let knownCount = 0;

  for (const c of components) {
    if (!c.licenses.length) {
      unknownCount++;
      continue;
    }
    knownCount++;
    const denied = matchLicensePolicy(c.licenses, deny);
    const warned = denied ? null : matchLicensePolicy(c.licenses, warn);
    const matched = denied ?? warned;
    if (!matched) continue;

    const ruleId = denied ? 'license/denied' : 'license/warned';
    findings.push({
      fingerprint: packageFingerprint({ ruleId, ecosystem: c.ecosystem, name: `${c.name}@${c.version}`, manifest: c.manifest }),
      ruleId,
      category: 'license',
      severity: denied ? 'high' : 'medium',
      confidence: 'high',
      label: 'FACT',
      potential: false,
      title: denied ? `Denied license (${matched})` : `Warned license (${matched})`,
      message: `${c.name}@${c.version} uses license ${c.licenses.join(', ')} (matched ${denied ? 'licenses.deny' : 'licenses.warn'}: ${matched}) in ${c.manifest}`,
      cwe: [],
      owasp: [],
      package: { ecosystem: c.ecosystem, name: c.name, version: c.version, manifest: c.manifest },
      engine: { id: LICENSE_ENGINE },
      help: {
        text: 'Review the dependency license against your project policy. Replace the package, obtain an exception, or update `.athena/policy.json` (`licenses.deny` / `licenses.warn`).',
      },
    });
  }

  const notes: string[] = [];
  if (!supply.lockfiles.length) notes.push('no supported lockfiles found');
  else notes.push(`${components.length} component(s) across ${supply.lockfiles.length} lockfile(s): ${knownCount} with local license, ${unknownCount} UNKNOWN`);
  if (!deny.length && !warn.length) notes.push('no licenses.deny or licenses.warn rules configured in .athena/policy.json');
  notes.push('local sources only (lockfiles, node_modules, site-packages, cargo cache); no network lookups');

  const coverage: CoverageInput = {
    engine: LICENSE_ENGINE,
    category: 'license',
    status: 'ok',
    reason: notes.join('; '),
    languages: [...new Set(components.map((c) => c.ecosystem))].sort(),
    filesScanned: supply.lockfiles.length,
    filesSkipped: { tooLarge: 0, binary: 0, minified: 0, unreadable: 0, unsupported: 0 },
    network: false,
    durationMs: Date.now() - started,
  };
  return { findings, coverage: [coverage] };
}

export const licenseScanner: Scanner = {
  id: LICENSE_ENGINE,
  category: 'license',
  title: 'Dependency license check (local only)',
  run: (ctx) => scanLicenses(ctx),
};
