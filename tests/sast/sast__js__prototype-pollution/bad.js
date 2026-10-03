const _ = require('lodash');
const express = require('express');
const app = express();
const settings = {};

app.post('/settings', (req, res) => {
  const { section, key, value } = req.body;
  settings[section][key] = value; // ruleid: nested write with user keys
  _.set(settings, req.body.path, req.body.value); // ruleid: lodash.set with user path
  _.merge(settings, req.body); // ruleid: lodash.merge with body
  res.sendStatus(204);
});

function merge(target, source) {
  for (const key in source) {
    if (typeof source[key] === 'object' && source[key] !== null) {
      if (!target[key]) target[key] = {};
      merge(target[key], source[key]);
    } else {
      target[key] = source[key]; // ruleid: unsafe recursive merge
    }
  }
  return target;
}

module.exports = { merge };
