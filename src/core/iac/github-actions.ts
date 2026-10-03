import { IacCollector } from './types.js';
import { asMap, asSeq, get, keyStart, scalar, str, type ParsedYaml, type YNode } from './yaml-tree.js';

/**
 * Attacker-controllable GitHub contexts (GitHub Security Lab's list). Only these are
 * flagged — not every `github.event.*` (numbers, SHAs and repository ids are safe).
 * `[^.\s}]+` matches one path element such as `*` or `[0]`; linear.
 */
export const UNTRUSTED =
  /\bgithub\.head_ref\b|\bgithub\.event\.(?:issue\.(?:title|body)|pull_request\.(?:title|body|head\.(?:ref|label|repo\.default_branch))|comment\.body|review\.body|review_comment\.body|discussion\.(?:title|body)|pages\.[^.\s}]+\.page_name|commits\.[^.\s}]+\.(?:message|author\.(?:email|name))|head_commit\.(?:message|author\.(?:email|name))|workflow_run\.(?:head_branch|display_title|head_commit\.(?:message|author\.(?:email|name))|pull_requests\.[^.\s}]+\.head\.ref))\b/;

/** Expressions that resolve to the pull request's head (for checkout under pull_request_target). */
export const PR_HEAD = /\bgithub\.event\.pull_request\.head\.(?:sha|ref|repo\.full_name)\b|\bgithub\.head_ref\b|refs\/pull\//;

const SHA = /@[0-9a-f]{40}$/;

export function checkGithubActions(y: ParsedYaml, text: string, out: IacCollector): void {
  const wf = asMap(y.docs[0]);
  if (!wf) return;
  const at = (offset: number) => y.pos(offset).line;

  checkPermissions(wf, at, out);
  const prTarget = triggers(get(wf, 'on')).has('pull_request_target');

  const jobs = asMap(get(wf, 'jobs'));
  for (const job of jobs?.entries.values() ?? []) {
    const j = job.value;
    checkPermissions(j, at, out);
    // Reusable workflow call at job level.
    const jobUses = get(j, 'uses');
    if (typeof scalar(jobUses) === 'string') checkUses(String(scalar(jobUses)), jobUses!, at, out);
    for (const step of asSeq(get(j, 'steps'))?.items ?? []) {
      const usesNode = get(step, 'uses');
      const uses = str(usesNode);
      if (uses !== undefined) checkUses(uses, usesNode!, at, out);
      const run = get(step, 'run');
      if (run?.t === 'scalar' && typeof run.value === 'string') checkInjection(run, text, at, 'run', out);
      if (uses && /^actions\/github-script@/i.test(uses)) {
        const script = get(get(step, 'with'), 'script');
        if (script?.t === 'scalar' && typeof script.value === 'string') checkInjection(script, text, at, 'github-script', out);
      }
      if (prTarget && uses && /^actions\/checkout@/i.test(uses)) {
        const w = get(step, 'with');
        for (const key of ['ref', 'repository']) {
          const v = str(get(w, key));
          if (v && PR_HEAD.test(v)) {
            out.add({
              ruleId: 'iac/gha/pull-request-target-checkout',
              line: at(keyStart(w, key)!),
              message: 'A pull_request_target workflow checks out the pull request head, which runs with secrets and a write token.',
            });
            break;
          }
        }
      }
    }
  }
}

function triggers(on: YNode | undefined): Set<string> {
  const v = scalar(on);
  if (typeof v === 'string') return new Set([v]);
  const seq = asSeq(on);
  if (seq) return new Set(seq.items.map((i) => scalar(i)).filter((x): x is string => typeof x === 'string'));
  const map = asMap(on);
  return new Set(map ? map.entries.keys() : []);
}

function checkPermissions(n: YNode, at: (o: number) => number, out: IacCollector): void {
  const p = get(n, 'permissions');
  if (scalar(p) === 'write-all') out.add({ ruleId: 'iac/gha/write-all-permissions', line: at(p!.start), message: 'permissions: write-all grants the token write access to every scope.' });
}

function checkUses(uses: string, node: YNode, at: (o: number) => number, out: IacCollector): void {
  const ref = uses.trim();
  if (!ref || ref.startsWith('./') || ref.startsWith('docker://')) return;
  if (ref.includes('${{')) return out.notEvaluated();
  if (SHA.test(ref)) return;
  const official = /^(?:actions|github)\//i.test(ref);
  out.add({
    ruleId: 'iac/gha/unpinned-action',
    line: at(node.start),
    ...(official ? { severity: 'low' as const } : {}),
    message: `${ref} is not pinned to a commit SHA.`,
  });
}

/** Find `${{ … }}` expressions in the raw source of a scalar and flag untrusted contexts. */
function checkInjection(node: YNode, text: string, at: (o: number) => number, where: string, out: IacCollector): void {
  const raw = text.slice(node.start, node.end);
  let i = raw.indexOf('${{');
  while (i >= 0) {
    const close = raw.indexOf('}}', i + 3);
    if (close < 0) break;
    const expr = raw.slice(i + 3, close);
    const m = UNTRUSTED.exec(expr);
    if (m) {
      out.add({
        ruleId: 'iac/gha/script-injection',
        line: at(node.start + i),
        message: `${m[0]} is expanded directly into a ${where === 'run' ? 'run script' : 'github-script script'}; pass it through an environment variable instead.`,
      });
    }
    i = raw.indexOf('${{', close + 2);
  }
}
