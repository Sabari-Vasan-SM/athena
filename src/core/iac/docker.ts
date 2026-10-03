import { jsonForm, locate, parseDockerfile, splitWords, type DockerInstruction } from './dockerfile.js';
import { hasReference, IacCollector, imageTagIssue, isSecretLikeValue, isSecretName } from './types.js';

/** A download command. */
export const DOWNLOADER = /\b(?:curl|wget)\b/;
/** What a pipe feeds into: [sudo [-flags]] [/usr]/bin/(ba|z|da|a)sh. Anchored, disjoint classes: linear. */
export const SHELL_TARGET = /^[ \t]*(?:sudo[ \t]+(?:-[A-Za-z]+[ \t]+)*)?(?:\/(?:usr\/)?bin\/)?(?:ba|z|da|a)?sh\b/;

/**
 * Offset of a curl/wget whose output is piped into a shell within the same command
 * (commands split at `;`, `&` and newlines; `||` is not a pipe), or -1. Linear: every
 * character is visited a constant number of times.
 */
export function pipeToShellAt(script: string): number {
  let start = 0;
  while (start < script.length) {
    let end = start;
    while (end < script.length && script[end] !== ';' && script[end] !== '&' && script[end] !== '\n') end++;
    const seg = script.slice(start, end);
    const m = DOWNLOADER.exec(seg);
    if (m) {
      const pieces = seg.slice(m.index).split('|');
      for (let i = 1; i < pieces.length; i++) {
        if (pieces[i] === '') {
          i++; // `||`: what follows is a fallback, not a pipe
          continue;
        }
        if (SHELL_TARGET.test(pieces[i]!)) return start + m.index;
      }
    }
    start = end + 1;
  }
  return -1;
}
/** bash <(curl …) and sh -c "$(curl …)". */
export const SUBST_TO_SHELL = /\b(?:ba|z|da|a)?sh[ \t]{1,10}(?:-[A-Za-z]{1,10}[ \t]{1,10}){0,4}(?:<\([ \t]{0,10}|["']?\$\([ \t]{0,10})(?:curl|wget)\b/;

/** Base images that run as a non-root user by default. */
const NONROOT_IMAGE = /nonroot|rootless|^cgr\.dev\/chainguard\/|^(?:docker\.io\/)?bitnami\//i;

interface Stage {
  name?: string;
  image: string;
  from: DockerInstruction;
  /** Last USER instruction of the stage. */
  user?: DockerInstruction;
}

export function checkDockerfile(text: string, out: IacCollector): void {
  const { instructions, escape } = parseDockerfile(text);
  const stages: Stage[] = [];
  const stageNames = new Set<string>();

  for (const ins of instructions) {
    switch (ins.keyword) {
      case 'FROM': {
        const words = splitWords(ins.args, escape).filter((w) => !w.text.startsWith('--'));
        const image = words[0]?.text ?? '';
        const asIdx = words.findIndex((w) => w.text.toLowerCase() === 'as');
        const name = asIdx > 0 ? words[asIdx + 1]?.text.toLowerCase() : undefined;
        stages.push({ name, image, from: ins });
        checkFromTag(ins, image, stageNames, out);
        if (name) stageNames.add(name);
        break;
      }
      case 'USER':
        if (stages.length) stages[stages.length - 1]!.user = ins;
        break;
      case 'RUN':
        checkPipeToShell(ins, out);
        break;
      case 'ENV':
      case 'ARG':
        checkSecretEnv(ins, escape, out);
        break;
      case 'ADD':
        checkAddRemote(ins, escape, out);
        break;
    }
  }
  if (stages.length) checkRootUser(stages, escape, out);
}

function checkFromTag(ins: DockerInstruction, image: string, stageNames: Set<string>, out: IacCollector): void {
  if (!image) return;
  if (image.includes('$')) return out.notEvaluated();
  const lower = image.toLowerCase();
  if (lower === 'scratch' || stageNames.has(lower)) return;
  const issue = imageTagIssue(image);
  if (!issue) return;
  out.add({
    ruleId: 'iac/docker/latest-tag',
    line: ins.line,
    message: issue === 'latest' ? `FROM ${image} uses the "latest" tag.` : `FROM ${image} has no tag, so it resolves to "latest".`,
  });
}

function checkPipeToShell(ins: DockerInstruction, out: IacCollector): void {
  const exec = jsonForm(ins.args);
  const script = exec ? exec.join(' ') : ins.args;
  if (!/curl|wget/.test(script)) return;
  let index = pipeToShellAt(script);
  if (index < 0) index = SUBST_TO_SHELL.exec(script)?.index ?? -1;
  if (index < 0) return;
  const at = exec ? { line: ins.line } : locate(ins, index);
  out.add({ ruleId: 'iac/docker/curl-pipe-shell', line: at.line, message: 'A RUN step pipes a downloaded script into a shell without verifying it.' });
}

function checkSecretEnv(ins: DockerInstruction, escape: string, out: IacCollector): void {
  const words = splitWords(ins.args, escape);
  const report = (name: string, value: string, rawStart: number, rawEnd: number) => {
    if (!isSecretName(name)) return;
    if (hasReference(value)) return out.notEvaluated();
    if (!isSecretLikeValue(value)) return;
    const at = locate(ins, rawStart);
    const end = locate(ins, rawEnd);
    out.add({
      ruleId: 'iac/docker/secret-in-env',
      line: at.line,
      column: at.col + 1,
      confidence: ins.keyword === 'ARG' ? 'medium' : 'high',
      message:
        ins.keyword === 'ARG'
          ? `ARG ${name} has a literal default value that looks like a secret (it is kept in the image build history). Athena does not store the value.`
          : `ENV ${name} sets a literal value that looks like a secret (it is stored in the image). Athena does not store the value.`,
      mask: [at.col, end.line === at.line ? end.col : at.col + (rawEnd - rawStart)],
    });
  };
  if (words.length === 0) return;
  // Legacy form: `ENV NAME value with spaces`.
  if (ins.keyword === 'ENV' && !words[0]!.text.includes('=')) {
    const rest = words.slice(1);
    if (!rest.length) return;
    report(words[0]!.text, rest.map((w) => w.text).join(' '), rest[0]!.start, rest[rest.length - 1]!.end);
    return;
  }
  for (const w of words) {
    const eq = w.text.indexOf('=');
    if (eq <= 0) continue;
    const name = w.text.slice(0, eq);
    const rawEq = ins.args.indexOf('=', w.start);
    if (rawEq < 0 || rawEq >= w.end) continue;
    report(name, w.text.slice(eq + 1), rawEq + 1, w.end);
  }
}

function checkAddRemote(ins: DockerInstruction, escape: string, out: IacCollector): void {
  const exec = jsonForm(ins.args);
  const words = exec ?? splitWords(ins.args, escape).map((w) => w.text);
  if (words.some((w) => /^--checksum=/i.test(w))) return;
  const sources = words.filter((w) => !w.startsWith('--')).slice(0, -1);
  const remote = sources.find((s) => /^https?:\/\//i.test(s));
  if (!remote) return;
  out.add({ ruleId: 'iac/docker/add-remote', line: ins.line, message: 'ADD downloads a remote URL at build time without a checksum.' });
}

/** The USER in effect at the end of a stage: its own, or inherited from the stage it builds FROM. */
function effectiveUser(stage: Stage, stages: Stage[], depth = 0): { user?: DockerInstruction; external: boolean; image: string } {
  if (stage.user) return { user: stage.user, external: false, image: stage.image };
  const parent = stages.find((s) => s !== stage && s.name === stage.image.toLowerCase() && stages.indexOf(s) < stages.indexOf(stage));
  if (parent && depth < 20) return effectiveUser(parent, stages, depth + 1);
  return { external: true, image: stage.image };
}

function checkRootUser(stages: Stage[], escape: string, out: IacCollector): void {
  const final = stages[stages.length - 1]!;
  const eff = effectiveUser(final, stages);
  if (eff.user) {
    const spec = splitWords(eff.user.args, escape)[0]?.text ?? '';
    if (spec.includes('$')) return out.notEvaluated();
    const user = spec.split(':')[0]!.toLowerCase();
    if (user !== 'root' && user !== '0') return;
    // The USER line may sit in an earlier stage the final stage builds FROM; it is still what runs.
    out.add({ ruleId: 'iac/docker/root-user', line: eff.user.line, message: 'The final stage switches to USER root, so the container runs as root.' });
    return;
  }
  if (eff.image.includes('$')) return out.notEvaluated();
  if (NONROOT_IMAGE.test(eff.image)) return;
  out.add({
    ruleId: 'iac/docker/root-user',
    line: final.from.line,
    confidence: 'medium',
    message: 'The final stage sets no USER, so the container runs as root unless the base image sets another user.',
  });
}
