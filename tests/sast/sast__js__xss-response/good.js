const express = require('express');
const escapeHtml = require('escape-html');
const app = express();

app.get('/hello', (req, res) => {
  res.send('<h1>Hello ' + escapeHtml(req.query.name) + '</h1>');
});

app.get('/api', (req, res) => {
  res.send({ name: req.query.name });
  res.send(req.body);
});

app.get('/text', (req, res) => {
  res.type('text/plain');
  res.send('You said: ' + req.query.msg);
});

app.get('/fastify-like', (request, reply) => {
  reply.send('Hi ' + request.query.name);
});
