import { hasReference, IacCollector } from './types.js';
import { asMap, asSeq, get, scalar, str, type ParsedYaml } from './yaml-tree.js';

const DOCKER_SOCKET = /^(?:\/var)?\/run\/docker\.sock$/;

export function checkCompose(y: ParsedYaml, out: IacCollector): void {
  const at = (offset: number) => y.pos(offset).line;
  for (const doc of y.docs) {
    const services = asMap(get(doc, 'services'));
    for (const [name, { value: svc }] of services?.entries ?? []) {
      const priv = get(svc, 'privileged');
      if (scalar(priv) === true) out.add({ ruleId: 'iac/compose/privileged', line: at(priv!.start), message: `Service "${name}" runs privileged.` });
      else if (typeof scalar(priv) === 'string' && hasReference(String(scalar(priv)))) out.notEvaluated();

      for (const vol of asSeq(get(svc, 'volumes'))?.items ?? []) {
        let source: string | undefined;
        const short = str(vol);
        if (short !== undefined) source = short.split(':')[0];
        else if (vol.t === 'map') source = str(get(vol, 'source'));
        if (source === undefined) continue;
        if (hasReference(source)) {
          out.notEvaluated();
          continue;
        }
        if (DOCKER_SOCKET.test(source.trim())) {
          out.add({ ruleId: 'iac/compose/docker-socket', line: at(vol.start), message: `Service "${name}" mounts the Docker socket.` });
        }
      }
    }
  }
}
