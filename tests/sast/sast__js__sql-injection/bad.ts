import { Pool } from 'pg';
import knex from 'knex';
import { PrismaClient } from '@prisma/client';

const pool = new Pool();
const db = knex({ client: 'pg' });
const prisma = new PrismaClient();

export async function getUser(req: any, res: any) {
  const { rows } = await pool.query(`SELECT * FROM users WHERE id = ${req.params.id}`); // ruleid: template literal with request data
  const name = req.query.name;
  const sql = "SELECT * FROM users WHERE name = '" + name + "'";
  await pool.query(sql); // ruleid: via local
  await db.raw(`DELETE FROM sessions WHERE token = '${req.body.token}'`); // ruleid: knex.raw
  await prisma.$queryRawUnsafe(`SELECT * FROM orders WHERE status = '${req.query.status}'`); // ruleid: prisma unsafe
  res.json(rows);
}

export async function byColumn(sequelize: any, column: string) {
  return sequelize.query(`SELECT id FROM items ORDER BY ${column}`); // ruleid: non-constant interpolation, unknown origin (Potential)
}
