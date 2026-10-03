const cors = require('cors');
const express = require('express');
const app = express();

app.use(cors({ origin: true, credentials: true })); // ruleid: reflect any origin

app.use(cors({
  origin: (origin, callback) => callback(null, true), // ruleid: callback allowing all
  credentials: true,
}));

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin); // ruleid: manual reflection
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  next();
});
