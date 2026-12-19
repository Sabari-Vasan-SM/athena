const User = require('./models/user');

async function login(req, res) {
  const user = await User.findOne({ username: req.body.username, password: req.body.password }); // ruleid: operator injection via JSON body
  res.json(user);
}

async function search(req, res) {
  const filter = req.query;
  const items = await User.find(filter); // ruleid: whole query object as filter
  const { email } = req.body;
  await User.deleteOne({ email }); // ruleid: destructured body value
  const docs = await User.find({ $where: `this.name == '${req.query.name}'` }); // ruleid: $where built from input
  res.json({ items, docs });
}

module.exports = { login, search };
