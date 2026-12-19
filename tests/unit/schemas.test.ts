import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PUBLIC_SCHEMAS, renderPublicSchema } from '../../src/core/schemas/export.js';
import { REPO_ROOT } from '../helpers.js';

describe('schemas/', () => {
  it.each(Object.keys(PUBLIC_SCHEMAS) as Array<keyof typeof PUBLIC_SCHEMAS>)('%s matches Zod schema', async (name) => {
    await expect(renderPublicSchema(name)).toMatchFileSnapshot(path.join(REPO_ROOT, 'schemas', name));
  });
});
