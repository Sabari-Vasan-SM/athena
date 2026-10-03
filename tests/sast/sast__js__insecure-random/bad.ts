export function createSession(user: { id: string }) {
  const sessionToken = Math.random().toString(36).slice(2); // ruleid: session token
  return { user, sessionToken };
}

export function generatePassword(length = 12) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let password = '';
  for (let i = 0; i < length; i++) password += chars[Math.floor(Math.random() * chars.length)]; // ruleid: password characters
  return password;
}

export const generateResetCode = () => Math.floor(Math.random() * 1e6).toString(); // ruleid: function named like a token generator

export const config = {
  apiKey: Math.random().toString(16), // ruleid: property
};
