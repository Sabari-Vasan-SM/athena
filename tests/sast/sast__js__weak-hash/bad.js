const crypto = require('crypto');
const { createHash } = require('node:crypto');

function hashPassword(password) {
  return crypto.createHash('md5').update(password).digest('hex'); // ruleid: md5 password
}

function signPayload(payload) {
  const signature = createHash('sha1').update(payload).digest('base64'); // ruleid: sha1 via destructured import
  return signature;
}

module.exports = { hashPassword, signPayload };
