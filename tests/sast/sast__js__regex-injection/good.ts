import escapeStringRegexp from 'escape-string-regexp';
import _ from 'lodash';

export function search(req: any, res: any, items: string[], prefix: string) {
  const re = new RegExp(escapeStringRegexp(req.query.pattern), 'i');
  const re2 = new RegExp(_.escapeRegExp(req.body.term));
  const re3 = new RegExp(req.query.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re4 = new RegExp('^' + prefix);
  const re5 = new RegExp('^[a-z]+$');
  res.json(items.filter((i) => re.test(i) || re2.test(i) || re3.test(i) || re4.test(i) || re5.test(i)));
}
