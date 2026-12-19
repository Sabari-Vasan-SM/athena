import https from 'node:https';
import fs from 'node:fs';

const agent = new https.Agent({ rejectUnauthorized: true, ca: fs.readFileSync('ca.pem') });
const devAgent = new https.Agent({ rejectUnauthorized: process.env.NODE_ENV === 'production' });
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '1';

export { agent, devAgent };
