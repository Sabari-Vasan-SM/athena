export function search(req: any, res: any, items: string[]) {
  const re = new RegExp(req.query.pattern, 'i'); // ruleid: direct
  const term = req.body.term;
  const re2 = RegExp('^' + term); // ruleid: via local
  res.json(items.filter((i) => re.test(i) || re2.test(i)));
}
