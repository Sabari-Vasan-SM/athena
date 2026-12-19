import https from 'node:https';
import { Pool } from 'pg';

const agent = new https.Agent({ rejectUnauthorized: false }); // ruleid: agent without validation

export const pool = new Pool({ ssl: { rejectUnauthorized: false } }); // ruleid: pg ssl

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // ruleid: global switch

export { agent };
