import { pool } from '../config/db.js';

// DummyJSON is test data, not a supplier. Prices and stock are illustrative.
const response = await fetch('https://dummyjson.com/products?limit=0', {
  signal: AbortSignal.timeout(30000)
});
if (!response.ok) throw new Error(`Catalog API returned ${response.status}`);
const { products } = await response.json();
if (!Array.isArray(products) || !products.length) throw new Error('Catalog API returned no products');

const client = await pool.connect();
try {
  await client.query('BEGIN');
  let added = 0;
  for (const item of products) {
    if (!Number.isInteger(item.id) || typeof item.title !== 'string' ||
        typeof item.category !== 'string' || !Number.isFinite(item.price) ||
        item.price < 0 || !Number.isInteger(item.stock) || item.stock < 0) continue;
    const categorySlug = `demo-${item.category.replace(/[^a-z0-9-]/g, '')}`;
    const categoryName = item.category.split('-').map(word => word[0]?.toUpperCase() + word.slice(1)).join(' ');
    const category = await client.query(
      `INSERT INTO categories (name, slug, description) VALUES ($1, $2, $3)
       ON CONFLICT (slug) DO NOTHING RETURNING id`,
      [categoryName, categorySlug, 'Sample products for demonstration only.']
    );
    const categoryId = category.rows[0]?.id || (await client.query('SELECT id FROM categories WHERE slug = $1', [categorySlug])).rows[0].id;
    const result = await client.query(
      `INSERT INTO products (category_id, name, slug, description, price, stock_quantity, image_url, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, true) ON CONFLICT (slug) DO NOTHING`,
      [categoryId, item.title, `dummyjson-${item.id}`,
       `Demo listing only; not available for purchase. ${item.description || ''}`,
       (item.price * 85).toFixed(2), 0, item.thumbnail || null]
    );
    added += result.rowCount;
  }
  await client.query('COMMIT');
  console.log(`Added ${added} demo products; existing products were preserved.`);
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  client.release();
  await pool.end();
}
