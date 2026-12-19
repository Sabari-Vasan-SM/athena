import type { ComponentHash, SupplyEcosystem } from './types.js';

const enc = (s: string): string => encodeURIComponent(s).replace(/%2F/gi, '/');

/**
 * Build a Package URL (https://github.com/package-url/purl-spec) for a resolved component.
 * Scoped npm names (`@scope/pkg`) encode `@` as `%40` per spec.
 */
export function buildPurl(ecosystem: SupplyEcosystem, name: string, version: string): string {
  const v = version ? `@${encodeURIComponent(version)}` : '';
  switch (ecosystem) {
    case 'npm': {
      if (name.startsWith('@') && name.includes('/')) {
        const [scope, pkg] = name.split('/', 2);
        return `pkg:npm/%40${encodeURIComponent(scope!.slice(1))}/${encodeURIComponent(pkg!)}${v}`;
      }
      return `pkg:npm/${encodeURIComponent(name)}${v}`;
    }
    case 'pypi':
      return `pkg:pypi/${encodeURIComponent(name.toLowerCase().replace(/[_.]+/g, '-'))}${v}`;
    case 'golang':
      return `pkg:golang/${enc(name)}${v}`;
    case 'cargo':
      return `pkg:cargo/${encodeURIComponent(name)}${v}`;
    case 'composer':
      return `pkg:composer/${enc(name.toLowerCase())}${v}`;
    case 'gem':
      return `pkg:gem/${encodeURIComponent(name)}${v}`;
  }
}

/** Parse SRI integrity string (`sha512-...` or `sha256-...`) into hex ComponentHash. */
export function parseSriIntegrity(raw: string | undefined): ComponentHash[] {
  if (!raw) return [];
  const out: ComponentHash[] = [];
  for (const part of raw.trim().split(/\s+/)) {
    const m = part.match(/^(sha512|sha256|sha1)-([A-Za-z0-9+/=]+)$/i);
    if (!m) continue;
    const alg = m[1]!.toUpperCase().replace('SHA', 'SHA-') as ComponentHash['alg'];
    const hex = Buffer.from(m[2]!, 'base64').toString('hex');
    if (hex) out.push({ alg, value: hex });
  }
  return out;
}

/** Parse `h1:<base64>` (go.sum) or `sha256:<hex>` / bare 64-hex string into ComponentHash. */
export function parseHexOrGoHash(raw: string | undefined): ComponentHash[] {
  if (!raw) return [];
  const s = raw.trim();
  if (s.startsWith('h1:')) {
    const hex = Buffer.from(s.slice(3), 'base64').toString('hex');
    return hex ? [{ alg: 'SHA-256', value: hex }] : [];
  }
  const m = s.match(/^(?:(sha256|sha512|sha1|md5)[:=-])?([a-f0-9]{32,128})$/i);
  if (!m) return [];
  const hex = m[2]!.toLowerCase();
  const alg: ComponentHash['alg'] = m[1]
    ? (m[1].toUpperCase().replace('SHA', 'SHA-') as ComponentHash['alg'])
    : hex.length === 128
      ? 'SHA-512'
      : hex.length === 64
        ? 'SHA-256'
        : hex.length === 40
          ? 'SHA-1'
          : 'MD5';
  return [{ alg, value: hex }];
}
