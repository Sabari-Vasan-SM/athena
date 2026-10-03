const fs = require('fs');
const path = require('path');
const express = require('express');
const app = express();
const BASE = path.resolve(__dirname, 'uploads');

app.get('/download', (req, res) => {
  // basename strips directories
  fs.readFile(path.join(BASE, path.basename(req.query.file)), (err, data) => res.end(data));
});

app.get('/file', (req, res) => {
  const target = path.resolve(BASE, req.params.name);
  if (!target.startsWith(BASE + path.sep)) return res.sendStatus(403);
  fs.createReadStream(target).pipe(res);
});

app.get('/static', (req, res) => {
  // root option: send() refuses paths outside root
  res.sendFile(req.params.name, { root: BASE });
  fs.readFileSync(path.join(__dirname, 'config.json'));
});
