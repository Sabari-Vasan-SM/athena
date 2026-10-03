const _ = require('lodash');
const express = require('express');
const app = express();
const settings = Object.create(null);
const counts = {};

app.post('/settings', (req, res) => {
  _.set(settings, 'theme.color', req.body.color);
  _.merge(settings, { theme: 'dark' });
  counts[req.body.kind] = (counts[req.body.kind] || 0) + 1;
  res.sendStatus(204);
});

function safeMerge(target, source) {
  for (const key of Object.keys(source)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (typeof source[key] === 'object') {
      target[key] = safeMerge(target[key] || {}, source[key]);
    } else {
      target[key] = source[key];
    }
  }
  return target;
}

function copy(target, source) {
  for (const key in source) target[key] = source[key];
  return target;
}

const grid = [[0, 1], [1, 0]];
for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) grid[i][j] = 0;

module.exports = { safeMerge, copy };
