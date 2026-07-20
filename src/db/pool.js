// Single shared PostgreSQL pool. All queries in the codebase go through this,
// always with parameterized SQL — never raw string interpolation.
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Neon requires SSL; local dev databases usually don't support it.
  ssl: process.env.DATABASE_URL && process.env.DATABASE_URL.includes('localhost')
    ? false
    : { rejectUnauthorized: false },
});

/**
 * Run `fn(client)` inside a transaction. Commits on success, rolls back on error.
 * Every money movement in the bot uses this so a balance change and its
 * transactions-row are atomic.
 */
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { pool, withTransaction };
