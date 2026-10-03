import axios from 'axios';
import http from 'node:http';
import got from 'got';

export async function proxy(req: any, res: any) {
  const r = await fetch(req.query.url); // ruleid: fetch with request URL
  const target = req.body.webhook;
  await axios.post(target, { ok: true }); // ruleid: axios via local
  http.get(`http://${req.query.host}/status`, () => {}); // ruleid: host interpolated
  await got({ url: req.body.callback }); // ruleid: got with options object
  res.send(await r.text());
}
