const express = require('express');
const app = express();
const ROUTES = { home: '/', profile: '/me' };

app.get('/login', (req, res) => {
  res.redirect('/dashboard');
  res.redirect(ROUTES[req.query.page] ? '/me' : '/');
});

app.get('/app', (req, res) => {
  // Fixed path prefix.
  res.redirect('/app/' + encodeURIComponent(req.query.section));
  res.redirect(`/items/${req.params.id}`);
});

app.get('/next', (req, res) => {
  const next = req.query.next;
  if (typeof next === 'string' && next.startsWith('/') && !next.startsWith('//')) return res.redirect(next);
  res.redirect('/');
});
