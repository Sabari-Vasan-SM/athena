const express = require('express');
const app = express();

app.get('/login', (req, res) => {
  res.redirect(req.query.next); // ruleid: direct
});

app.get('/out', (req, res) => {
  const dest = req.query.url;
  res.redirect(302, dest); // ruleid: via local, with status
});

app.get('/legacy', (req, res) => {
  res.setHeader('Location', '/' + req.query.to); // ruleid: protocol-relative trick
  res.statusCode = 302;
  res.end();
});

function goBack() {
  const params = new URLSearchParams(window.location.search);
  window.location.href = params.get('returnTo'); // ruleid: DOM redirect
}

module.exports = { goBack };
