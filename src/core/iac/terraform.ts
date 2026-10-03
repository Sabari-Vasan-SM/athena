import { hclBool, hclNum, hclStr, isUnknown, parseHcl, toJs, UNKNOWN, type HclAttr, type HclBlock, type HclValue } from './hcl-lite.js';
import { IacCollector, isSecretLikeValue } from './types.js';

const OPEN_CIDRS = new Set(['0.0.0.0/0', '::/0']);
const WEB_PORTS = new Set([80, 443]);
const PUBLIC_ACLS = new Set(['public-read', 'public-read-write']);
const ENCRYPTED_DB = new Set(['aws_db_instance', 'aws_rds_cluster', 'aws_docdb_cluster', 'aws_neptune_cluster']);
const POLICY_RESOURCES = new Set(['aws_iam_policy', 'aws_iam_role_policy', 'aws_iam_user_policy', 'aws_iam_group_policy']);
const PROVIDER_CREDENTIALS = new Set(['access_key', 'secret_key', 'token', 'password', 'client_secret', 'api_key', 'api_token']);

export function checkTerraform(text: string, out: IacCollector): void {
  const blocks = parseHcl(text);
  for (const b of blocks) {
    if (b.type === 'module') {
      out.modules++;
      continue;
    }
    if (b.type === 'provider') {
      checkProvider(b, out);
      continue;
    }
    const rtype = b.labels[0] ?? '';
    if (b.type === 'resource') {
      if (rtype === 'aws_security_group') {
        for (const ing of b.blocks.filter((x) => x.type === 'ingress')) checkIngress(ing, out);
        out.notEvaluated(b.blocks.filter((x) => x.type === 'dynamic' && x.labels[0] === 'ingress').length);
        const attr = b.attrs.get('ingress');
        if (attr) checkIngressAttr(attr, out);
      } else if (rtype === 'aws_security_group_rule') {
        const type = b.attrs.get('type');
        if (isUnknown(type?.value)) out.notEvaluated();
        else if (hclStr(type?.value) === 'ingress') checkIngress(b, out);
      } else if (rtype === 'aws_vpc_security_group_ingress_rule') {
        checkIngress(b, out);
      } else if (rtype === 'aws_s3_bucket' || rtype === 'aws_s3_bucket_acl') {
        checkAcl(b, out);
      } else if (rtype === 'aws_s3_bucket_public_access_block') {
        for (const key of ['block_public_acls', 'block_public_policy', 'ignore_public_acls', 'restrict_public_buckets']) {
          const a = b.attrs.get(key);
          if (!a) continue;
          if (isUnknown(a.value)) out.notEvaluated();
          else if (hclBool(a.value) === false) out.add({ ruleId: 'iac/terraform/s3-public', line: a.line, message: `${key} = false turns off an S3 public access protection.` });
        }
      } else if (ENCRYPTED_DB.has(rtype)) {
        flagFalse(b.attrs.get('storage_encrypted'), 'iac/terraform/rds-unencrypted', `${rtype} sets storage_encrypted = false.`, out);
      } else if (rtype === 'aws_ebs_volume' || rtype === 'aws_efs_file_system') {
        flagFalse(b.attrs.get('encrypted'), 'iac/terraform/storage-unencrypted', `${rtype} sets encrypted = false.`, out);
      } else if (rtype === 'aws_instance' || rtype === 'aws_launch_template' || rtype === 'aws_launch_configuration') {
        for (const dev of deviceBlocks(b)) flagFalse(dev.attrs.get('encrypted'), 'iac/terraform/storage-unencrypted', `A ${dev.type} block of ${rtype} sets encrypted = false.`, out);
      } else if (POLICY_RESOURCES.has(rtype)) {
        checkPolicyAttr(b.attrs.get('policy'), out);
      } else if (rtype === 'aws_iam_role') {
        for (const inline of b.blocks.filter((x) => x.type === 'inline_policy')) checkPolicyAttr(inline.attrs.get('policy'), out);
      }
    } else if (b.type === 'data' && rtype === 'aws_iam_policy_document') {
      checkPolicyDocument(b, out);
    }
  }
}

function flagFalse(a: HclAttr | undefined, ruleId: string, message: string, out: IacCollector): void {
  if (!a) return;
  if (isUnknown(a.value)) out.notEvaluated();
  else if (hclBool(a.value) === false) out.add({ ruleId, line: a.line, message });
}

/** root_block_device / ebs_block_device, also nested in launch templates' block_device_mappings { ebs { … } }. */
function deviceBlocks(b: HclBlock): HclBlock[] {
  const out: HclBlock[] = [];
  for (const x of b.blocks) {
    if (x.type === 'root_block_device' || x.type === 'ebs_block_device') out.push(x);
    if (x.type === 'block_device_mappings') out.push(...x.blocks.filter((e) => e.type === 'ebs'));
  }
  return out;
}

function checkProvider(b: HclBlock, out: IacCollector): void {
  for (const [name, a] of b.attrs) {
    if (!PROVIDER_CREDENTIALS.has(name)) continue;
    if (isUnknown(a.value)) {
      out.notEvaluated();
      continue;
    }
    const v = a.value;
    if (v.k !== 'str' || !isSecretLikeValue(v.v)) continue;
    out.add({
      ruleId: 'iac/terraform/hardcoded-credentials',
      line: v.line,
      column: v.col + 1,
      message: `provider "${b.labels[0] ?? '?'}" sets ${name} to a literal value. Athena does not store the value.`,
      mask: [v.col, v.endCol],
    });
  }
}

// --- Ingress ---------------------------------------------------------------------------------

interface Ingress {
  from?: HclValue;
  to?: HclValue;
  protocol?: HclValue;
  cidrAttrs: HclAttr[];
}

function checkIngress(b: HclBlock, out: IacCollector): void {
  evaluateIngress(
    {
      from: b.attrs.get('from_port')?.value,
      to: b.attrs.get('to_port')?.value,
      protocol: (b.attrs.get('protocol') ?? b.attrs.get('ip_protocol'))?.value,
      cidrAttrs: ['cidr_blocks', 'ipv6_cidr_blocks', 'cidr_ipv4', 'cidr_ipv6'].map((k) => b.attrs.get(k)).filter((a): a is HclAttr => !!a),
    },
    out,
  );
}

/** `ingress = [ { from_port = …, cidr_blocks = […] } ]` (attribute syntax). */
function checkIngressAttr(attr: HclAttr, out: IacCollector): void {
  if (attr.value.k !== 'list') {
    if (isUnknown(attr.value)) out.notEvaluated();
    return;
  }
  for (const item of attr.value.items) {
    if (item.k !== 'obj') {
      if (isUnknown(item)) out.notEvaluated();
      continue;
    }
    const e = item.entries;
    const cidrAttrs = ['cidr_blocks', 'ipv6_cidr_blocks'].flatMap((k) => {
      const v = e.get(k);
      return v ? [{ name: k, line: v.line, value: v }] : [];
    });
    evaluateIngress({ from: e.get('from_port'), to: e.get('to_port'), protocol: e.get('protocol'), cidrAttrs }, out);
  }
}

function evaluateIngress(r: Ingress, out: IacCollector): void {
  let openAttr: HclAttr | undefined;
  let unknownCidr = false;
  for (const a of r.cidrAttrs) {
    const vals = a.value.k === 'list' ? a.value.items : [a.value];
    for (const v of vals) {
      if (v.k === 'unknown') unknownCidr = true;
      else if (v.k === 'str' && OPEN_CIDRS.has(v.v.trim())) openAttr ??= a;
    }
  }
  if (!openAttr) {
    if (unknownCidr) out.notEvaluated();
    return;
  }
  const proto = r.protocol?.k === 'num' ? String(r.protocol.v) : hclStr(r.protocol)?.toLowerCase();
  if (isUnknown(r.protocol)) return out.notEvaluated();
  if (proto === 'icmp' || proto === 'icmpv6' || proto === '1' || proto === '58') return;
  const all = proto === '-1' || proto === 'all';
  let desc: string;
  if (all) desc = 'all ports';
  else {
    const from = hclNum(r.from);
    const to = hclNum(r.to);
    if (from === undefined || to === undefined) {
      if (isUnknown(r.from) || isUnknown(r.to)) out.notEvaluated();
      return;
    }
    if (from === to && WEB_PORTS.has(from)) return;
    desc = from === to ? `port ${from}` : from <= 0 && to >= 65535 ? 'all ports' : `ports ${from}-${to}`;
  }
  out.add({ ruleId: 'iac/terraform/open-ingress', line: openAttr.line, message: `Ingress from the whole internet is allowed on ${desc}.` });
}

// --- S3 ACL ---------------------------------------------------------------------------------

function checkAcl(b: HclBlock, out: IacCollector): void {
  const a = b.attrs.get('acl');
  if (!a) return;
  if (isUnknown(a.value)) return out.notEvaluated();
  const acl = hclStr(a.value);
  if (acl && PUBLIC_ACLS.has(acl)) out.add({ ruleId: 'iac/terraform/s3-public', line: a.line, message: `The bucket ACL is ${acl}.` });
}

// --- IAM --------------------------------------------------------------------------------------

const hasStar = (v: unknown): boolean | null => {
  if (v === UNKNOWN) return null;
  if (v === '*') return true;
  if (Array.isArray(v)) {
    if (v.includes('*')) return true;
    return v.includes(UNKNOWN) ? null : false;
  }
  return false;
};

function checkPolicyAttr(a: HclAttr | undefined, out: IacCollector): void {
  if (!a) return;
  const v = a.value;
  if (v.k === 'unknown') return out.notEvaluated();
  let doc: unknown;
  if (v.k === 'str') {
    try {
      doc = JSON.parse(v.v);
    } catch {
      return;
    }
  } else if (v.k === 'json') doc = toJs(v.v);
  else return;
  if (typeof doc !== 'object' || doc === null) return;
  const st = (doc as Record<string, unknown>).Statement;
  const statements = Array.isArray(st) ? st : st && typeof st === 'object' ? [st] : st === UNKNOWN ? null : [];
  if (!statements) return out.notEvaluated();
  for (const s of statements) {
    if (s === UNKNOWN) {
      out.notEvaluated();
      continue;
    }
    if (typeof s !== 'object' || s === null) continue;
    const r = s as Record<string, unknown>;
    if (r.Effect === UNKNOWN) {
      out.notEvaluated();
      continue;
    }
    if (r.Effect !== 'Allow') continue;
    const action = hasStar(r.Action);
    const resource = hasStar(r.Resource);
    if (action === null || resource === null) {
      if (action !== false && resource !== false) out.notEvaluated();
      continue;
    }
    if (action && resource) {
      out.add({ ruleId: 'iac/terraform/iam-wildcard', line: a.line, message: 'An IAM policy statement allows Action "*" on Resource "*".' });
      return;
    }
  }
}

function checkPolicyDocument(b: HclBlock, out: IacCollector): void {
  for (const s of b.blocks.filter((x) => x.type === 'statement')) {
    const effect = s.attrs.get('effect');
    if (effect && isUnknown(effect.value)) {
      out.notEvaluated();
      continue;
    }
    if (effect && hclStr(effect.value) !== 'Allow') continue; // default effect is Allow
    const actions = s.attrs.get('actions');
    const resources = s.attrs.get('resources');
    if (!actions || !resources) continue;
    const a = hasStar(toJs(actions.value));
    const r = hasStar(toJs(resources.value));
    if (a === null || r === null) {
      if (a !== false && r !== false) out.notEvaluated();
      continue;
    }
    if (a && r) out.add({ ruleId: 'iac/terraform/iam-wildcard', line: actions.line, message: 'An aws_iam_policy_document statement allows actions ["*"] on resources ["*"].' });
  }
}
