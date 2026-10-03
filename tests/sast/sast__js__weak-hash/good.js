const crypto = require('crypto');

function hashPassword(password) {
  return crypto.createHash('sha256').update(password).digest('hex');
}

function etagFor(body) {
  return crypto.createHash('md5').update(body).digest('hex');
}

const cacheKey = crypto.createHash('sha1').update('k').digest('hex');

module.exports = { hashPassword, etagFor, cacheKey };
