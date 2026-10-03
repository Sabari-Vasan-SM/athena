const jwt = require('jsonwebtoken');

function authenticate(req, res, next) {
  const token = req.headers.authorization.replace('Bearer ', '');
  const claims = jwt.decode(token); // ruleid: decode used as verification
  if (!claims) return res.sendStatus(401);
  req.user = claims;
  next();
}

module.exports = { authenticate };
