const express = require('express');
const app = express();

app.get('/calc', (req, res) => {
  const result = eval(req.query.expr); // ruleid: direct request data
  res.send(String(result));
});

app.post('/rule', (req, res) => {
  const body = req.body.rule;
  const check = new Function('item', `return ${body};`); // ruleid: via a local
  res.json({ ok: check({}) });
});

function schedule(code) {
  setTimeout('run(' + code + ')', 100); // ruleid: string timer
}

module.exports = { schedule };
