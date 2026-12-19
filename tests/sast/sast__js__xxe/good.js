const libxmljs = require('libxmljs');

function parse(xml) {
  const a = libxmljs.parseXml(xml);
  const b = libxmljs.parseXml(xml, { noent: false });
  const c = libxmljs.parseXml('<a>&ent;</a>', { noent: true });
  return [a, b, c];
}

module.exports = { parse };
