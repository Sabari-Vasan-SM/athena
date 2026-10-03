const cors = require('cors');
const express = require('express');
const app = express();
const allowed = ['https://app.example.com'];

app.use(cors({ origin: allowed, credentials: true }));
app.use(cors({ origin: '*' }));
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowed.includes(origin)) callback(null, true);
    else callback(new Error('Not allowed'));
  },
  credentials: true,
}));

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  next();
});
