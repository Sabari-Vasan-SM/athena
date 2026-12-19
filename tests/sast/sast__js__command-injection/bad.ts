import { exec as run, spawn } from 'node:child_process';
import express from 'express';
const cp = require('child_process');
const { execSync } = require('child_process');

const app = express();

app.get('/ping', (req, res) => {
  run(`ping -c 1 ${req.query.host}`, (err, out) => res.send(out)); // ruleid: aliased import, direct source
});

app.post('/convert', (req, res) => {
  const file = req.body.file;
  const cmd = 'convert ' + file + ' out.png';
  cp.exec(cmd); // ruleid: via local, require alias
  execSync('ls ' + req.params.dir); // ruleid: destructured require
  spawn('tar', ['-xf', req.body.archive], { shell: true }); // ruleid: spawn with shell: true
  res.end();
});
