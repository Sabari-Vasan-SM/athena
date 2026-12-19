import axios from 'axios';

const ALLOWED = new Set(['https://hooks.example.com']);

export async function proxy(req: any, res: any) {
  // Fixed host, user input only in the path.
  const r = await fetch(`https://api.example.com/users/${req.params.id}`);
  await axios.get('https://api.example.com/search?q=' + encodeURIComponent(req.query.q));
  const hook = req.body.webhook;
  if (ALLOWED.has(hook)) await axios.post(hook, {});
  // Browser location is not server-side input.
  await fetch(location.hash.slice(1));
  res.send(await r.text());
}
