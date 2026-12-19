const crypto = require('crypto');

function encrypt(text, password) {
  const cipher = crypto.createCipher('aes-256-cbc', password); // ruleid: deprecated createCipher
  return cipher.update(text, 'utf8', 'hex') + cipher.final('hex');
}

function legacy(key, iv, data) {
  const des = crypto.createCipheriv('des-ede3-cbc', key, iv); // ruleid: DES
  const ecb = crypto.createCipheriv('aes-128-ecb', key, null); // ruleid: ECB mode
  return [des.update(data), ecb.update(data)];
}

module.exports = { encrypt, legacy };
