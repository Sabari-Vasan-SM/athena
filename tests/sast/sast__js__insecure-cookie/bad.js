const express = require('express');
const session = require('express-session');
const app = express();

app.use(session({
  secret: process.env.SESSION_SECRET,
  cookie: { secure: false, maxAge: 3600000 }, // ruleid: session cookie over HTTP
}));

app.post('/login', (req, res) => {
  res.cookie('auth', req.user.token, { httpOnly: false, secure: true }); // ruleid: readable by scripts
  res.sendStatus(204);
});

async function koa(ctx) {
  ctx.cookies.set('sid', ctx.state.sid, { secure: false }); // ruleid: koa cookie
}

module.exports = { koa };
