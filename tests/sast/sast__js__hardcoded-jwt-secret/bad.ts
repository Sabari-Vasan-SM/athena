import jwt from 'jsonwebtoken';
import { expressjwt } from 'express-jwt';

const SECRET = 'super-secret-signing-key-2024'; // ruleid: via const (reported at the literal)

export function issue(userId: string) {
  return jwt.sign({ sub: userId }, SECRET, { expiresIn: '1h' });
}

export function check(token: string) {
  return jwt.verify(token, 'another-hardcoded-key', { algorithms: ['HS256'] }); // ruleid: inline literal
}

export const auth = expressjwt({ secret: process.env.JWT_SECRET || 'dev-fallback-secret', algorithms: ['HS256'] }); // ruleid: literal fallback
