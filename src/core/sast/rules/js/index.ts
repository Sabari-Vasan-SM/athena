import type { AstRule } from '../../rule.js';
import { commandInjection } from './command-injection.js';
import { corsCredentialsWildcard } from './cors-credentials-wildcard.js';
import { evalRule } from './eval.js';
import { hardcodedJwtSecret } from './hardcoded-jwt-secret.js';
import { insecureCookie } from './insecure-cookie.js';
import { insecureRandom } from './insecure-random.js';
import { jwtNoneOrUnverified } from './jwt-none-or-unverified.js';
import { nosqlInjection } from './nosql-injection.js';
import { openRedirect } from './open-redirect.js';
import { pathTraversal } from './path-traversal.js';
import { prototypePollution } from './prototype-pollution.js';
import { regexInjection } from './regex-injection.js';
import { sqlInjection } from './sql-injection.js';
import { ssrf } from './ssrf.js';
import { tlsRejectUnauthorized } from './tls-reject-unauthorized.js';
import { unsafeDeserialize } from './unsafe-deserialize.js';
import { weakCipher } from './weak-cipher.js';
import { weakHash } from './weak-hash.js';
import { xssDangerouslySetInnerHtml } from './xss-dangerously-set-inner-html.js';
import { xssDom } from './xss-dom.js';
import { xssResponse } from './xss-response.js';
import { xxe } from './xxe.js';

/** JavaScript/TypeScript AST rules. */
export const JS_RULES: AstRule[] = [
  evalRule,
  commandInjection,
  sqlInjection,
  nosqlInjection,
  pathTraversal,
  ssrf,
  openRedirect,
  xssDangerouslySetInnerHtml,
  xssDom,
  xssResponse,
  prototypePollution,
  regexInjection,
  weakHash,
  weakCipher,
  jwtNoneOrUnverified,
  tlsRejectUnauthorized,
  corsCredentialsWildcard,
  insecureCookie,
  unsafeDeserialize,
  hardcodedJwtSecret,
  xxe,
  insecureRandom,
];
