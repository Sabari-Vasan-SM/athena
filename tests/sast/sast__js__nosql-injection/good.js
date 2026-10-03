const User = require('./models/user');

async function login(req, res) {
  // Cast to string: operators can't be smuggled in.
  const user = await User.findOne({ username: String(req.body.username), password: `${req.body.password}` });
  // Route params are always strings.
  const byId = await User.findOne({ _id: req.params.id });
  // Explicit operator.
  const exact = await User.find({ name: { $eq: req.query.name } });
  const list = [1, 2, 3].find((x) => x === 2);
  const docs = await User.find({ $where: function () { return this.active; } });
  res.json({ user, byId, exact, list, docs });
}

module.exports = { login };
