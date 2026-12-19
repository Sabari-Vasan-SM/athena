const express = require('express');
const session = require('express-session');
const app = express();

app.use(session({
  secret: process.env.SESSION_SECRET,
  cookie: { secure: process.env.NODE_ENV === 'production', httpOnly: true, sameSite: 'lax' },
}));

app.post('/login', (req, res) => {
  res.cookie('auth', req.user.token, { httpOnly: true, secure: true, sameSite: 'strict' });
  // CSRF double-submit token is meant to be readable by the page.
  res.cookie('XSRF-TOKEN', req.csrfToken(), { httpOnly: false, secure: true });
  res.sendStatus(204);
});
