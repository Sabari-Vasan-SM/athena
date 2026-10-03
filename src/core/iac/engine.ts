import { COMPOSE_RE, DOCKERFILE_RE, GHA_RE, K8S_SKIP } from '../analyzer/detectors/infra.js';
import { checkCompose } from './compose.js';
import { checkDockerfile } from './docker.js';
import { checkGithubActions } from './github-actions.js';
import { checkKubernetes, isKubernetesDoc, looksLikeKubernetes } from './kubernetes.js';
import { checkTerraform } from './terraform.js';
import { IacCollector, type IacFileResult, type IacKind } from './types.js';
import { parseYamlDocs } from './yaml-tree.js';

/** Files larger than this are not parsed (coverage counts them as too large). */
export const MAX_IAC_FILE_BYTES = 1024 * 1024;

/** Not Dockerfiles despite the name (docs, ignore files, backups). */
const NOT_DOCKERFILE = /\.(?:md|txt|rst|adoc|dockerignore|orig|bak|swp|json|ya?ml)$/i;

/**
 * Classify a path by name. `yaml` = a YAML file that is Kubernetes only if its content
 * says so (apiVersion + kind); decided by `analyzeIacFile`. File classification follows
 * the infrastructure detector (src/core/analyzer/detectors/infra.ts).
 */
export function classifyIacPath(file: string): IacKind | 'yaml' | null {
  if (DOCKERFILE_RE.test(file) && !NOT_DOCKERFILE.test(file)) return 'dockerfile';
  if (file.endsWith('.tf')) return 'terraform';
  if (GHA_RE.test(file)) return 'github-actions';
  if (COMPOSE_RE.test(file)) return 'compose';
  if (/\.ya?ml$/i.test(file) && !K8S_SKIP.test(file)) return 'yaml';
  return null;
}

/** Helm/Go templates: `{{ … }}` outside GitHub Actions expressions. */
const TEMPLATED = /(?<!\$)\{\{/;

/**
 * Analyze one file. `kind: null` (no skip) = not an IaC file (e.g. a YAML file that is
 * not a Kubernetes manifest): not counted anywhere.
 */
export function analyzeIacFile(file: string, text: string): IacFileResult {
  const cls = classifyIacPath(file);
  if (!cls) return { kind: null, matches: [], unknown: 0 };
  if (text.length > MAX_IAC_FILE_BYTES) return { kind: cls === 'yaml' ? null : cls, skipped: 'too-large', matches: [], unknown: 0 };
  const out = new IacCollector();
  const done = (kind: IacKind): IacFileResult => ({ kind, matches: out.matches, unknown: out.unknown, ...(out.modules ? { modules: out.modules } : {}) });

  switch (cls) {
    case 'dockerfile':
      checkDockerfile(text, out);
      return done('dockerfile');
    case 'terraform':
      checkTerraform(text, out);
      return done('terraform');
    case 'github-actions': {
      const y = parseYamlDocs(text);
      if (!y) return { kind: 'github-actions', skipped: 'parse-error', matches: [], unknown: 0 };
      checkGithubActions(y, text, out);
      return done('github-actions');
    }
    case 'compose': {
      if (TEMPLATED.test(text)) return { kind: 'compose', skipped: 'templated', matches: [], unknown: 0 };
      const y = parseYamlDocs(text);
      if (!y) return { kind: 'compose', skipped: 'parse-error', matches: [], unknown: 0 };
      checkCompose(y, out);
      return done('compose');
    }
    case 'yaml': {
      if (!looksLikeKubernetes(text)) return { kind: null, matches: [], unknown: 0 };
      // Helm chart templates: values come from the chart's values and are not evaluated.
      if (TEMPLATED.test(text)) return { kind: 'kubernetes', skipped: 'templated', matches: [], unknown: 0 };
      const y = parseYamlDocs(text);
      if (!y) return { kind: 'kubernetes', skipped: 'parse-error', matches: [], unknown: 0 };
      if (!y.docs.some(isKubernetesDoc)) return { kind: null, matches: [], unknown: 0 };
      checkKubernetes(y, out);
      return done('kubernetes');
    }
  }
  return { kind: null, matches: [], unknown: 0 };
}
