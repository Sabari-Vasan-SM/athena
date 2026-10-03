const serialize = require('node-serialize');
const yaml = require('js-yaml');
const vm = require('vm');
const express = require('express');
const app = express();

app.post('/profile', (req, res) => {
  const cookie = Buffer.from(req.cookies.profile, 'base64').toString();
  const profile = serialize.unserialize(cookie); // ruleid: node-serialize
  const doc = yaml.load(req.body.config, { schema: yaml.DEFAULT_FULL_SCHEMA }); // ruleid: js-yaml full schema
  const out = vm.runInNewContext(req.body.expr, {}); // ruleid: vm on request data
  res.json({ profile, doc, out });
});
