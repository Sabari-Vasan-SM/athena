const fs = require('fs');
const fsp = require('node:fs/promises');
const path = require('path');
const express = require('express');
const app = express();

app.get('/download', (req, res) => {
  fs.readFile('/var/data/' + req.query.file, (err, data) => res.end(data)); // ruleid: direct
});

app.get('/file', async (req, res) => {
  const target = path.join(__dirname, 'uploads', req.params.name);
  const data = await fsp.readFile(target); // ruleid: via local, fs/promises
  res.sendFile(req.query.path); // ruleid: sendFile without root
  res.end(data);
});

app.post('/upload', (req, res) => {
  const { filename } = req.body;
  fs.createWriteStream(`./uploads/${filename}`); // ruleid: write with destructured body value
  res.sendStatus(201);
});
