import jwt from 'jsonwebtoken';
import { expressjwt } from 'express-jwt';

const secret = process.env.JWT_SECRET;
if (!secret) throw new Error('JWT_SECRET is required');

export function issue(userId: string) {
  return jwt.sign({ sub: userId }, secret, { expiresIn: '1h' });
}

export function check(token: string, key: string) {
  return jwt.verify(token, key, { algorithms: ['HS256'] });
}

export const auth = expressjwt({ secret, algorithms: ['HS256'] });
