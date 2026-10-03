import { collector, isBool, jsRule, OWASP, propName, unwrap } from './util.js';

export const tlsRejectUnauthorized = jsRule(
  {
    id: 'sast/js/tls-reject-unauthorized',
    title: 'TLS certificate validation disabled',
    description:
      'TLS certificate checking is turned off (rejectUnauthorized: false, strictSSL: false, or NODE_TLS_REJECT_UNAUTHORIZED=0). Connections then accept any certificate, so anyone on the network path can intercept and modify traffic.',
    help: 'Keep certificate validation on. For private or self-signed CAs, pass the CA certificate (the ca option or NODE_EXTRA_CA_CERTS) instead of disabling validation.',
    cwe: ['CWE-295'],
    owasp: [OWASP.auth],
    severity: 'high',
    confidence: 'high',
    prefilter: ['rejectUnauthorized', 'strictSSL', 'NODE_TLS_REJECT_UNAUTHORIZED'],
  },
  (file) => {
    const c = collector();
    for (const p of file.ofType('ObjectProperty')) {
      const k = propName(p.key, p.computed);
      if ((k === 'rejectUnauthorized' || k === 'strictSSL') && isBool(p.value, false)) c.push(file.at(p));
    }
    for (const a of file.ofType('AssignmentExpression')) {
      if (a.operator !== '=') continue;
      const path = file.taintLite.rawPath(a.left)?.join('.');
      if (path !== 'process.env.NODE_TLS_REJECT_UNAUTHORIZED') continue;
      const v = unwrap(a.right);
      if (file.stringValue(v) === '0' || (v?.type === 'NumericLiteral' && v.value === 0)) c.push(file.at(a));
    }
    return c.out;
  },
);
