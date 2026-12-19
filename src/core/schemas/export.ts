import { z } from 'zod';
import { Baseline } from '../findings/baseline.js';
import { Finding, ScanResult } from '../findings/finding.js';
import { Triage } from '../findings/triage.js';
import { Policy } from '../policy/policy.js';

export const PUBLIC_SCHEMAS = {
  'finding.schema.json': Finding,
  'scan-result.schema.json': ScanResult,
  'policy.schema.json': Policy,
  'baseline.schema.json': Baseline,
  'triage.schema.json': Triage,
} as const;

export function renderPublicSchema(name: keyof typeof PUBLIC_SCHEMAS): string {
  const json = z.toJSONSchema(PUBLIC_SCHEMAS[name]);
  return `${JSON.stringify(json, null, 2)}\n`;
}
