import crypto from 'node:crypto';

export function createSession(user: { id: string }) {
  const sessionToken = crypto.randomBytes(32).toString('hex');
  const jitter = Math.random() * 100;
  const keyframe = Math.random();
  return { user, sessionToken, jitter, keyframe };
}

export function shuffle<T>(items: T[]): T[] {
  return items.sort(() => Math.random() - 0.5);
}

export const List = (items: string[]) => items.map((label) => ({ key: Math.random(), label }));
export const tokenizer = Math.random() > 0.5 ? 'a' : 'b';
