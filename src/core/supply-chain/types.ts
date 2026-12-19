export type SupplyEcosystem = 'npm' | 'pypi' | 'golang' | 'cargo' | 'composer' | 'gem';

export type ComponentScope = 'prod' | 'dev' | 'unknown';

export type HashAlgorithm = 'SHA-256' | 'SHA-512' | 'SHA-1' | 'MD5';

export interface ComponentHash {
  alg: HashAlgorithm;
  value: string;
}

export interface Component {
  ecosystem: SupplyEcosystem;
  name: string;
  version: string;
  purl: string;
  scope: ComponentScope;
  /** SPDX license ids or expressions, empty when unknown locally. */
  licenses: string[];
  hashes: ComponentHash[];
  /** Relative path to the lockfile/manifest that declared this component. */
  manifest: string;
  /** Relative path to local installed directory when known (e.g. node_modules/foo). */
  packagePath?: string;
}

export interface LockfileParseResult {
  ecosystem: SupplyEcosystem;
  manifest: string;
  components: Component[];
  /** Non-fatal parser warnings (e.g. malformed lockfile). */
  warnings: string[];
}
