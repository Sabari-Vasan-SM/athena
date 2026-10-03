const yaml = require('js-yaml');
const vm = require('vm');
const express = require('express');
const app = express();

app.post('/profile', (req, res) => {
  const profile = JSON.parse(req.body.profile);
  // js-yaml 4: load() uses the safe default schema.
  const doc = yaml.load(req.body.config);
  const doc2 = yaml.load(req.body.config, { schema: yaml.JSON_SCHEMA });
  const n = vm.runInNewContext('1 + 2', {});
  res.json({ profile, doc, doc2, n });
});
