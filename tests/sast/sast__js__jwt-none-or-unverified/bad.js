const jwt = require('jsonwebtoken');

function issue(user) {
  return jwt.sign({ sub: user.id }, '', { algorithm: 'none' }); // ruleid: alg none
}

function check(token, key) {
  return jwt.verify(token, key, { algorithms: ['HS256', 'none'] }); // ruleid: verify allows none
}

module.exports = { issue, check };
