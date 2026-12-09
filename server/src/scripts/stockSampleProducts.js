import { pool } from '../config/db.js';

try {
  const result = await pool.query(
    "UPDATE products SET stock_quantity = 10, description = replace(description, 'Demo listing only; not available for purchase.', 'Sample product; price and stock are illustrative.') WHERE slug ~ '^dummyjson-[0-9]+$' AND stock_quantity = 0"
  );
  console.log(`Set illustrative stock for ${result.rowCount} sample products.`);
} finally {
  await pool.end();
}
