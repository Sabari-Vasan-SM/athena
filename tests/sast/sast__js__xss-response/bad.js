const express = require('express');
const app = express();

app.get('/hello', (req, res) => {
  res.send('<h1>Hello ' + req.query.name + '</h1>'); // ruleid: direct
});

app.get('/search', (req, res) => {
  const term = req.query.q;
  const html = `<p>No results for ${term}</p>`;
  res.send(html); // ruleid: via locals
});

app.get('/echo/:msg', (req, res) => {
  res.status(200);
  res.write(req.params.msg); // ruleid: write
  res.end();
});
