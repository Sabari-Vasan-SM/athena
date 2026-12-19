import { hasReference, IacCollector, imageTagIssue, isSecretLikeValue, isSecretName } from './types.js';
import { asMap, asSeq, get, keyStart, path, scalar, str, type ParsedYaml, type YNode } from './yaml-tree.js';

/** Workload kinds whose pod spec is at spec.template.spec. */
const TEMPLATED = new Set(['Deployment', 'StatefulSet', 'DaemonSet', 'Job', 'ReplicaSet', 'ReplicationController']);

/** Does a YAML text look like a Kubernetes manifest (cheap prefilter before parsing)? */
export function looksLikeKubernetes(text: string): boolean {
  return /^\s*apiVersion\s*:/m.test(text) && /^\s*kind\s*:/m.test(text);
}

/** A K8s manifest (any document) — has string apiVersion and kind. */
export function isKubernetesDoc(doc: YNode): boolean {
  return typeof str(get(doc, 'apiVersion')) === 'string' && typeof str(get(doc, 'kind')) === 'string';
}

function podSpecOf(doc: YNode): YNode | undefined {
  const kind = str(get(doc, 'kind')) ?? '';
  if (kind === 'Pod') return get(doc, 'spec');
  if (kind === 'CronJob') return path(doc, ['spec', 'jobTemplate', 'spec', 'template', 'spec']);
  if (kind === 'PodTemplate') return path(doc, ['template', 'spec']);
  if (TEMPLATED.has(kind)) return path(doc, ['spec', 'template', 'spec']);
  return undefined;
}

export function checkKubernetes(y: ParsedYaml, out: IacCollector): void {
  const at = (offset: number) => y.pos(offset).line;
  const visit = (doc: YNode, depth: number) => {
    if (str(get(doc, 'kind')) === 'List' && depth < 5) {
      for (const item of asSeq(get(doc, 'items'))?.items ?? []) visit(item, depth + 1);
      return;
    }
    const spec = asMap(podSpecOf(doc));
    if (spec) checkPodSpec(spec, at, y, out);
  };
  for (const doc of y.docs) visit(doc, 0);
}

function checkPodSpec(spec: YNode, at: (o: number) => number, y: ParsedYaml, out: IacCollector): void {
  // Host namespaces.
  for (const key of ['hostNetwork', 'hostPID', 'hostIPC']) {
    const v = get(spec, key);
    if (scalar(v) === true) out.add({ ruleId: 'iac/k8s/host-namespaces', line: at(v!.start), message: `The pod sets ${key}: true.` });
  }
  // hostPath volumes.
  for (const vol of asSeq(get(spec, 'volumes'))?.items ?? []) {
    const hp = get(vol, 'hostPath');
    if (!hp) continue;
    const p = str(get(hp, 'path')) ?? '';
    const sensitive = /docker\.sock|containerd\.sock|crio\.sock/.test(p) || p === '/' || p === '/etc' || p === '/proc' || p === '/var/run' || p === '/run';
    out.add({
      ruleId: 'iac/k8s/host-path',
      line: at(keyStart(vol, 'hostPath')!),
      ...(sensitive ? { severity: 'high' as const } : {}),
      message: p && !hasReference(p) ? `A hostPath volume mounts ${p} from the node.` : 'A hostPath volume mounts a directory from the node.',
    });
  }

  const containers = (asSeq(get(spec, 'containers'))?.items ?? []).filter((c) => c.t === 'map');
  const inits = (asSeq(get(spec, 'initContainers'))?.items ?? []).filter((c) => c.t === 'map');
  const all = [...containers, ...inits];

  // Pod-level runAsUser: 0 / runAsNonRoot: false — unless every container overrides it.
  const podSc = get(spec, 'securityContext');
  for (const key of ['runAsUser', 'runAsNonRoot'] as const) {
    const v = get(podSc, key);
    const bad = key === 'runAsUser' ? scalar(v) === 0 : scalar(v) === false;
    if (!bad) continue;
    const overridden = all.length > 0 && all.every((c) => {
      const cv = scalar(get(get(c, 'securityContext'), key));
      return key === 'runAsUser' ? typeof cv === 'number' && cv !== 0 : cv === true;
    });
    if (!overridden) runAsRoot(key, v!, at, 'pod', out);
  }

  for (const c of all) checkContainer(c, containers.includes(c), at, y, out);
}

function runAsRoot(key: 'runAsUser' | 'runAsNonRoot', v: YNode, at: (o: number) => number, where: string, out: IacCollector): void {
  out.add({
    ruleId: 'iac/k8s/run-as-root',
    line: at(v.start),
    ...(key === 'runAsNonRoot' ? { severity: 'medium' as const, confidence: 'medium' as const } : {}),
    message: key === 'runAsUser' ? `The ${where} securityContext sets runAsUser: 0 (root).` : `The ${where} securityContext sets runAsNonRoot: false, so running as root is allowed.`,
  });
}

function checkContainer(c: YNode, regular: boolean, at: (o: number) => number, y: ParsedYaml, out: IacCollector): void {
  const name = str(get(c, 'name'));
  const label = name ? `Container "${name}"` : 'A container';
  const sc = get(c, 'securityContext');
  const priv = get(sc, 'privileged');
  if (scalar(priv) === true) out.add({ ruleId: 'iac/k8s/privileged', line: at(priv!.start), message: `${label} runs privileged.` });
  const esc = get(sc, 'allowPrivilegeEscalation');
  if (scalar(esc) === true) out.add({ ruleId: 'iac/k8s/allow-privilege-escalation', line: at(esc!.start), message: `${label} sets allowPrivilegeEscalation: true.` });
  const ru = get(sc, 'runAsUser');
  if (scalar(ru) === 0) runAsRoot('runAsUser', ru!, at, 'container', out);
  const rn = get(sc, 'runAsNonRoot');
  if (scalar(rn) === false) runAsRoot('runAsNonRoot', rn!, at, 'container', out);

  // Image tag.
  const imageNode = get(c, 'image');
  const image = str(imageNode);
  if (image !== undefined) {
    if (hasReference(image)) out.notEvaluated();
    else {
      const issue = imageTagIssue(image);
      if (issue) out.add({ ruleId: 'iac/k8s/latest-tag', line: at(imageNode!.start), message: `${label} uses image ${image}${issue === 'latest' ? '' : ' without a tag'}.` });
    }
  } else if (imageNode) out.notEvaluated();

  // Resource limits (regular containers only).
  if (regular) {
    const res = get(c, 'resources');
    const limits = get(res, 'limits');
    if (res && res.t !== 'map' && !(res.t === 'scalar' && res.value == null)) out.notEvaluated();
    else if (limits && limits.t !== 'map' && !(limits.t === 'scalar' && limits.value == null)) out.notEvaluated();
    else if (!limits || limits.t !== 'map' || limits.entries.size === 0) {
      out.add({ ruleId: 'iac/k8s/no-resource-limits', line: at(c.start), message: `${label} sets no resources.limits.` });
    }
  }

  // Literal secret env values.
  for (const e of asSeq(get(c, 'env'))?.items ?? []) {
    const envName = str(get(e, 'name'));
    const valueNode = get(e, 'value');
    if (!envName || !valueNode || !isSecretName(envName)) continue;
    const value = scalar(valueNode);
    if (typeof value !== 'string') {
      if (valueNode.t !== 'scalar') out.notEvaluated();
      continue;
    }
    if (hasReference(value)) {
      out.notEvaluated();
      continue;
    }
    if (!isSecretLikeValue(value)) continue;
    const p = y.pos(valueNode.start);
    const endPos = y.pos(valueNode.end);
    out.add({
      ruleId: 'iac/k8s/literal-secret-env',
      line: p.line,
      column: p.col + 1,
      message: `${label} sets ${envName} to a literal value. Athena does not store the value.`,
      mask: [p.col, endPos.line === p.line ? endPos.col : Number.MAX_SAFE_INTEGER],
    });
  }
}
