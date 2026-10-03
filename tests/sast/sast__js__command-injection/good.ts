import { execFile, spawn, exec } from 'node:child_process';
import express from 'express';

const app = express();

app.get('/ping', (req, res) => {
  // Arguments are passed without a shell.
  execFile('ping', ['-c', '1', String(req.query.host)], (err, out) => res.send(out));
  spawn('tar', ['-xf', req.body.archive]);
  exec('git rev-parse HEAD');
  const re = /a(b)/;
  re.exec(req.query.text as string);
});
