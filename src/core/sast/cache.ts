import { promises as fs } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '../util/fs.js';
import type { SastFileResult } from './rule.js';

/**
 * Per-file SAST results in `.athena/cache/v1/sast/` (gitignored), keyed by content hash.
 * The whole cache is discarded when RULESET_VERSION changes. Results hold rule ids,
 * positions and normalized (value-masked) line text for fingerprints — never file text.
 */
export interface CachedResult extends SastFileResult {
  /** Normalized, masked line text per match (same order as `matches`), for fingerprints. */
  lines: string[];
}

type Shard = Record<string, CachedResult>;

export class SastCache {
  private readonly shards = new Map<string, Shard>();
  private readonly dirty = new Set<string>();
  private valid: boolean | null = null;

  constructor(
    /** `.athena/` or null to keep everything in memory. */
    private readonly athena: string | null,
    private readonly ruleset: string,
  ) {}

  private get dir(): string | null {
    return this.athena ? path.join(this.athena, 'cache', 'v1', 'sast') : null;
  }

  private async checkVersion(): Promise<boolean> {
    if (this.valid !== null) return this.valid;
    if (!this.dir) return (this.valid = false);
    try {
      const v = JSON.parse(await fs.readFile(path.join(this.dir, 'version.json'), 'utf8')) as { ruleset?: string };
      this.valid = v.ruleset === this.ruleset;
    } catch {
      this.valid = false;
    }
    return this.valid;
  }

  private async shard(prefix: string): Promise<Shard> {
    let s = this.shards.get(prefix);
    if (s) return s;
    s = {};
    if (this.dir && (await this.checkVersion())) {
      try {
        const parsed = JSON.parse(await fs.readFile(path.join(this.dir, `${prefix}.json`), 'utf8')) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) s = parsed as Shard;
      } catch {
        /* missing or corrupt shard: recompute */
      }
    }
    this.shards.set(prefix, s);
    return s;
  }

  async get(hash: string): Promise<CachedResult | undefined> {
    const r = (await this.shard(hash.slice(0, 2)))[hash];
    return r && Array.isArray(r.matches) && Array.isArray(r.lines) ? r : undefined;
  }

  async set(hash: string, result: CachedResult): Promise<void> {
    const prefix = hash.slice(0, 2);
    (await this.shard(prefix))[hash] = result;
    this.dirty.add(prefix);
  }

  /** Persist changed shards; with `live`, drop results for content no longer in the project. */
  async save(live?: Set<string>): Promise<void> {
    const dir = this.dir;
    if (!dir) return;
    const valid = await this.checkVersion();
    if (!valid) await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
    if (live) {
      for (const [prefix, shard] of this.shards) {
        for (const h of Object.keys(shard)) if (!live.has(h)) (delete shard[h], this.dirty.add(prefix));
      }
    }
    await Promise.all(
      [...this.dirty].map(async (prefix) => {
        const shard = this.shards.get(prefix) ?? {};
        const file = path.join(dir, `${prefix}.json`);
        if (!Object.keys(shard).length) await fs.rm(file, { force: true });
        else await writeFileAtomic(file, JSON.stringify(shard));
      }),
    );
    if (!valid) await writeFileAtomic(path.join(dir, 'version.json'), JSON.stringify({ ruleset: this.ruleset }));
    this.valid = true;
    this.dirty.clear();
  }
}
