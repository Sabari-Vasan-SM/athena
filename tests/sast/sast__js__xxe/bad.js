const libxmljs = require('libxmljs');
const express = require('express');
const app = express();

app.post('/import', (req, res) => {
  const doc = libxmljs.parseXml(req.body, { noent: true }); // ruleid: entity expansion on request XML
  res.send(doc.root().name());
});

function parseConfig(xml) {
  return libxmljs.parseXmlString(xml, { noent: true, dtdload: true }); // ruleid: noent on non-constant input
}

module.exports = { parseConfig };
