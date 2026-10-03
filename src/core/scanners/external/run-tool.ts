import { spawn } from 'node:child_process';
import { createWriteStream, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { whichExecutable } from '../../util/which.js';

/**
 * One way to run an external engine (Semgrep, Gitleaks, Trivy, OSV-Scanner):
 *
 * - no shell; arguments are passed as an array;
 * - a minimal environment — PATH, home, temp, locale and proxy variables only. Tokens
 *   (GITHUB_TOKEN, NPM_TOKEN, AWS_*, SEMGREP_APP_TOKEN, …) are never forwarded;
 * - stdout (or the tool's own report file) goes to a private temp directory instead of
 *   memory, with a size cap; stderr is capped;
 * - the whole process tree is killed on timeout or abort.
 */

export const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
export const DEFAULT_MAX_STDERR_BYTES = 64 * 1024;

/** Variables copied from the parent environment. Everything else is dropped. */
const ENV_ALLOW = [
  'PATH',
  'Path',
  'PATHEXT',
  'SystemRoot',
  'SYSTEMROOT',
  'SystemDrive',
  'ComSpec',
  'WINDIR',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'XDG_CACHE_HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'REQUESTS_CA_BUNDLE',
  // Where Trivy keeps its vulnerability DB (a path, not a credential).
  'TRIVY_CACHE_DIR',
];

/** The environment an external tool gets: the allow-list above, plus explicit extras. */
export function toolEnv(extra: Record<string, string> = {}, from: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of ENV_ALLOW) {
    const v = from[k];
    if (typeof v === 'string') env[k] = v;
  }
  return { ...env, NO_COLOR: '1', ...extra };
}

export interface RunToolOptions {
  cmd: string;
  /**
   * Arguments. As a function, it receives a path in the private temp directory and the
   * tool is expected to write its report there (e.g. `--output <path>`); stdout is then
   * discarded. As an array, stdout itself is the output.
   */
  args: string[] | ((outputPath: string) => string[]);
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Extra environment variables (added to the minimal environment). */
  env?: Record<string, string>;
  maxOutputBytes?: number;
  maxStderrBytes?: number;
}

export interface ToolRun {
  /** Exit code; null when the process was killed or could not start. */
  code: number | null;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  /** The output exceeded maxOutputBytes; the process was killed. */
  outputTooLarge: boolean;
  /** Spawn error (e.g. ENOENT, EACCES). */
  spawnError?: string;
  durationMs: number;
  /** Where the output is (removed by `dispose`). May not exist if the tool wrote nothing. */
  outputFile: string;
  readText(): Promise<string | null>;
  /** Parsed JSON, or throws a short error (missing / empty / unparsable output). */
  readJson(): Promise<unknown>;
  /** Remove the temp directory. Safe to call more than once. */
  dispose(): Promise<void>;
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
    } catch {
      /* best effort */
    }
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL'); // the child leads its own process group (detached)
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

export async function runTool(opts: RunToolOptions): Promise<ToolRun> {
  const started = Date.now();
  const maxOut = opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const maxErr = opts.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-tool-'));
  const outputFile = path.join(dir, 'output.json');
  const reportMode = typeof opts.args === 'function';
  const args = typeof opts.args === 'function' ? opts.args(outputFile) : opts.args;

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  };

  const result = await new Promise<Omit<ToolRun, 'outputFile' | 'readText' | 'readJson' | 'dispose' | 'durationMs'>>((resolve) => {
    let timedOut = false;
    let aborted = false;
    let outputTooLarge = false;
    let stderr = '';
    let stderrBytes = 0;
    let outBytes = 0;
    let settled = false;
    const sink = reportMode ? null : createWriteStream(outputFile);

    if (opts.signal?.aborted) {
      sink?.destroy();
      resolve({ code: null, stderr: '', timedOut: false, aborted: true, outputTooLarge: false });
      return;
    }

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(opts.cmd, args, {
        cwd: opts.cwd,
        env: toolEnv(opts.env ?? {}),
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
    } catch (err) {
      sink?.destroy();
      resolve({ code: null, stderr: '', timedOut: false, aborted: false, outputTooLarge: false, spawnError: (err as Error).message });
      return;
    }

    const stop = () => killTree(child.pid);
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, opts.timeoutMs);
    const onAbort = () => {
      aborted = true;
      stop();
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout!.on('data', (chunk: Buffer) => {
      outBytes += chunk.length;
      if (outBytes > maxOut) {
        if (!outputTooLarge) {
          outputTooLarge = true;
          stop();
        }
        return;
      }
      sink?.write(chunk);
    });
    child.stderr!.on('data', (chunk: Buffer) => {
      if (stderrBytes >= maxErr) return;
      const take = chunk.subarray(0, maxErr - stderrBytes);
      stderrBytes += take.length;
      stderr += take.toString('utf8');
    });

    // With a report file, poll its size so a runaway report is stopped too.
    const poll = reportMode
      ? setInterval(() => {
          fs.stat(outputFile)
            .then((st) => {
              if (st.size > maxOut && !outputTooLarge) {
                outputTooLarge = true;
                stop();
              }
            })
            .catch(() => {});
        }, 500)
      : null;

    const finish = (code: number | null, spawnError?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (poll) clearInterval(poll);
      opts.signal?.removeEventListener('abort', onAbort);
      const done = () => resolve({ code, stderr, timedOut, aborted, outputTooLarge, ...(spawnError ? { spawnError } : {}) });
      if (sink) sink.end(done);
      else done();
    };
    child.on('error', (err) => finish(null, err.message));
    child.on('close', (code) => finish(code));
  });

  let outputTooLarge = result.outputTooLarge;
  if (!outputTooLarge) {
    const size = await fs.stat(outputFile).then((s) => s.size).catch(() => 0);
    if (size > maxOut) outputTooLarge = true;
  }

  const readText = async () => (disposed ? null : fs.readFile(outputFile, 'utf8').catch(() => null));
  return {
    ...result,
    outputTooLarge,
    durationMs: Date.now() - started,
    outputFile,
    readText,
    async readJson() {
      const text = await readText();
      if (text === null) throw new Error('no output');
      if (!text.trim()) throw new Error('empty output');
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new Error('output is not valid JSON');
      }
    },
    dispose,
  };
}

/** Short reason for a run that did not produce usable output, or null when it finished normally. */
export function runProblem(run: ToolRun, maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES): string | null {
  if (run.spawnError) return `could not start: ${run.spawnError}`.slice(0, 200);
  if (run.outputTooLarge) return `output exceeded ${Math.round(maxOutputBytes / (1024 * 1024))} MB`;
  return null;
}

/** First line of stderr, for failure reasons (bounded). */
export function stderrHint(stderr: string): string {
  const line = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !/^\s*(INFO|DEBUG)\b/i.test(l));
  return line ? `: ${line.slice(0, 160)}` : '';
}

export interface ToolInfo {
  path: string;
  version?: string;
}

const versions = new Map<string, Promise<string | undefined>>();

/** Resolve a tool on PATH and read its version once (cached per resolved path). Null = not installed. */
export async function detectTool(cmd: string, versionArgs: string[] = ['--version'], signal?: AbortSignal): Promise<ToolInfo | null> {
  const resolved = await whichExecutable(cmd);
  if (!resolved) return null;
  const key = `${resolved}\u0000${versionArgs.join(' ')}`;
  let pending = versions.get(key);
  if (!pending) {
    pending = (async () => {
      const run = await runTool({ cmd: resolved, args: versionArgs, cwd: os.tmpdir(), timeoutMs: 15_000, maxOutputBytes: 64 * 1024, ...(signal ? { signal } : {}) });
      try {
        const text = `${(await run.readText()) ?? ''}\n${run.stderr}`;
        return /\bv?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(text)?.[1];
      } finally {
        await run.dispose();
      }
    })();
    versions.set(key, pending);
  }
  const version = await pending;
  return { path: resolved, ...(version ? { version } : {}) };
}

/** For tests: forget cached versions. */
export function clearToolVersionCache(): void {
  versions.clear();
}

/** Compare dotted versions numerically (missing parts = 0). */
export function versionAtLeast(version: string | undefined, min: string): boolean | undefined {
  if (!version) return undefined;
  const a = version.split(/[-+]/)[0]!.split('.').map((x) => Number.parseInt(x, 10) || 0);
  const b = min.split('.').map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d > 0;
  }
  return true;
}

/**
 * Why a run cannot be used, as a coverage status + reason; null when it exited with one
 * of `okCodes` (e.g. 0 and 1 for tools that exit 1 when they found something).
 */
export function runFailure(run: ToolRun, timeoutMs: number, okCodes: number[] = [0]): { status: 'timeout' | 'failed'; reason: string } | null {
  if (run.timedOut) return { status: 'timeout', reason: `timed out after ${Math.round(timeoutMs / 1000)}s` };
  const problem = runProblem(run);
  if (problem) return { status: 'failed', reason: problem };
  if (run.code === null || !okCodes.includes(run.code)) return { status: 'failed', reason: `exited with code ${run.code ?? 'null'}${stderrHint(run.stderr)}` };
  return null;
}
