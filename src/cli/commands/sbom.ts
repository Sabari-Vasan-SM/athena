import { promises as fs } from 'node:fs';
import path from 'node:path';
import { SBOM_FORMATS, type SbomFormat } from '../../core/supply-chain/sbom.js';
import { writeFileAtomic } from '../../core/util/fs.js';
import { AthenaError, EXIT } from '../../services/errors.js';
import { generateSbom } from '../../services/sbom.js';
import { requireProjectRoot, type GlobalOptions } from '../context.js';
import * as ui from '../ui/term.js';

export interface SbomCommandOptions extends GlobalOptions {
  format?: string;
  output?: string;
  signal?: AbortSignal;
}

export async function sbomCommand(opts: SbomCommandOptions): Promise<number> {
  const rawFmt = (opts.format ?? 'cyclonedx').toLowerCase() as SbomFormat;
  if (!SBOM_FORMATS.includes(rawFmt)) {
    throw new AthenaError(`Invalid --format value: ${opts.format}`, `Use one of: ${SBOM_FORMATS.join(', ')}`);
  }
  const root = await requireProjectRoot(opts);
  const res = await generateSbom(root, { format: rawFmt, signal: opts.signal });

  if (opts.output) {
    const out = path.resolve(opts.output);
    await fs.mkdir(path.dirname(out), { recursive: true });
    await writeFileAtomic(out, res.content);
    if (!ui.isJson()) {
      ui.info(`${rawFmt} SBOM written to ${path.relative(process.cwd(), out) || out}: ${res.components.length} component(s) from ${res.lockfiles.length} lockfile(s)`);
    }
  } else {
    process.stdout.write(res.content);
  }
  return EXIT.OK;
}
