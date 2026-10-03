const crypto = require('crypto');

function encrypt(text, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return { iv, enc, tag: cipher.getAuthTag() };
}

function decrypt(key, iv, data) {
  return crypto.createDecipheriv('chacha20-poly1305', key, iv, { authTagLength: 16 }).update(data);
}

module.exports = { encrypt, decrypt };
