import { calls, collector, jsRule, OWASP, type Node } from './util.js';

const WEAK_ALG = /^(des|des3|des-|rc2|rc4|bf|blowfish|cast|idea|seed)|-ecb$|^aes-?\d*-?ecb/i;

export const weakCipher = jsRule(
  {
    id: 'sast/js/weak-cipher',
    title: 'Weak or broken cipher',
    description:
      'Data is encrypted with a broken construction: crypto.createCipher/createDecipher (no IV, MD5-based key derivation, removed in Node 22), or a weak algorithm or mode such as DES, 3DES, RC4, Blowfish or ECB.',
    help: 'Use crypto.createCipheriv with an authenticated mode such as aes-256-gcm, a random 12-byte IV per message and a key from a KDF (scrypt/HKDF), and check the auth tag on decryption.',
    cwe: ['CWE-327'],
    owasp: [OWASP.crypto],
    severity: 'high',
    confidence: 'high',
    prefilter: ['createCipher', 'createDecipher'],
  },
  (file) => {
    const c = collector();
    for (const call of calls(file)) {
      const name = file.resolveCallee(call) ?? '';
      const short = name.startsWith('crypto.') ? name.slice(7) : name;
      if (short === 'createCipher' || short === 'createDecipher') {
        if (name === short && !/\bcrypto\b/.test(file.text)) continue;
        c.push(file.at(call, { message: `crypto.${short} derives the key with MD5 and uses no IV; use createCipheriv with aes-256-gcm.` }));
      } else if (short === 'createCipheriv' || short === 'createDecipheriv') {
        const alg = file.stringValue((call.arguments as Node[])[0]);
        if (alg && WEAK_ALG.test(alg)) c.push(file.at(call, { message: `The cipher "${alg}" is weak or uses ECB mode; use aes-256-gcm.` }));
      }
    }
    return c.out;
  },
);
