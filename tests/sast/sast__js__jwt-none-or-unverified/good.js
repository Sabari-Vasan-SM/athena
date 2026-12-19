const jwt = require('jsonwebtoken');

function authenticate(req, res, next) {
  const token = req.headers.authorization.replace('Bearer ', '');
  const claims = jwt.verify(token, process.env.JWT_PUBLIC_KEY, { algorithms: ['RS256'] });
  // decode after verify, for the header only
  const { header } = jwt.decode(token, { complete: true });
  req.user = claims;
  req.kid = header.kid;
  next();
}

function verifyLoose(token) {
  return jwt.verify(token, process.env.JWT_SECRET);
}

module.exports = { authenticate, verifyLoose };
