import { pool } from '../config/db.js';

const client = await pool.connect();
try {
  await client.query('BEGIN');
  const products = await client.query("UPDATE products SET name = substring(name from 8) WHERE slug ~ '^dummyjson-[0-9]+$' AND name LIKE '[Demo] %'");
  const categories = await client.query("UPDATE categories SET name = substring(name from 7) WHERE slug LIKE 'demo-%' AND name LIKE 'Demo: %'");
  await client.query('COMMIT');
  console.log(`Updated ${products.rowCount} product names and ${categories.rowCount} category names.`);
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  client.release();
  await pool.end();
}
