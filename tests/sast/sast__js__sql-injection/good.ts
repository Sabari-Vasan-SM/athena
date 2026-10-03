import { Pool } from 'pg';
import knex from 'knex';
import { PrismaClient } from '@prisma/client';
import sql from 'sql-template-strings';

const pool = new Pool();
const db = knex({ client: 'pg' });
const prisma = new PrismaClient();
const TABLE = 'users';

export async function getUser(req: any, res: any) {
  // Parameterized.
  await pool.query('SELECT * FROM users WHERE id = $1', [req.params.id]);
  const q = 'SELECT * FROM users WHERE name = $1';
  await pool.query(q, [req.query.name]);
  // Tagged templates parameterize.
  await pool.query(sql`SELECT * FROM users WHERE id = ${req.params.id}`);
  await prisma.$queryRaw`SELECT * FROM orders WHERE status = ${req.query.status}`;
  // Constant interpolation.
  await pool.query(`SELECT count(*) FROM ${TABLE}`);
  await db.raw('select * from users where id = ?', [req.params.id]);
  // Numeric cast.
  await pool.query(`SELECT * FROM users LIMIT ${parseInt(req.query.limit, 10)}`);
  // Not SQL.
  const r = await fetch(`https://api.example.com/users/${req.params.id}`);
  res.json(await r.json());
}
