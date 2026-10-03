import { calls, collector, constantPrefix, fixedOrigin, guardedInFunction, jsRule, objectOf, OWASP, prop, type Node } from './util.js';

const SINKS = new Set([
  'fetch',
  'window.fetch',
  'globalThis.fetch',
  'node-fetch',
  'undici.fetch',
  'undici.request',
  'axios',
  'axios.get',
  'axios.post',
  'axios.put',
  'axios.patch',
  'axios.delete',
  'axios.head',
  'axios.options',
  'axios.request',
  'got',
  'got.get',
  'got.post',
  'got.put',
  'got.patch',
  'got.delete',
  'got.head',
  'got.stream',
  'http.get',
  'http.request',
  'https.get',
  'https.request',
  'request',
  'request.get',
  'request.post',
  'superagent.get',
  'superagent.post',
  'needle',
  'needle.get',
  'needle.post',
]);

/** Server-side request data only: a URL from the browser's own location is not SSRF. */
const SERVER = (s: string) => /^(req|request|ctx|event)\./.test(s);

export const ssrf = jsRule(
  {
    id: 'sast/js/ssrf',
    title: 'Server-side request forgery',
    description:
      'An outgoing HTTP request (fetch, axios, got, http.get, …) goes to a URL taken from the incoming request. An attacker can make the server call internal services, cloud metadata endpoints or arbitrary hosts.',
    help: 'Do not let callers choose the destination host. Keep the scheme and host fixed in code and only vary the path or query, or check the parsed URL host against an allow-list before making the request.',
    cwe: ['CWE-918'],
    owasp: [OWASP.ssrf],
    severity: 'high',
    confidence: 'high',
    prefilter: ['fetch', 'axios', 'got', 'http', 'request', 'superagent', 'needle', 'undici'],
  },
  (file) => {
    const c = collector();
    for (const call of calls(file)) {
      const name = file.resolveCallee(call);
      if (!name || !SINKS.has(name)) continue;
      const arg0 = (call.arguments as Node[])[0];
      const cfg = objectOf(file, arg0);
      const url: Node | null = cfg ? (prop(cfg, 'url') ?? prop(cfg, 'uri') ?? prop(cfg, 'host') ?? prop(cfg, 'hostname') ?? prop(cfg, 'baseURL')) : (arg0 ?? null);
      if (!url) continue;
      const taint = file.taint(url, { accept: SERVER });
      if (!taint || fixedOrigin(constantPrefix(file, url)) || guardedInFunction(file, url)) continue;
      c.push(file.at(call, { confidence: taint.level }));
    }
    return c.out;
  },
);
