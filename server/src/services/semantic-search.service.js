import { query } from '../config/db.js';
import { getProducts } from './product.service.js';

export async function semanticSearch(options) {
  const fallback = async () => ({ ...(await getProducts(options)), searchMode: 'keyword' });
  if (!options.search) return fallback();
  const catalog = await query(`SELECT p.id, p.name, p.description, c.name AS category
    FROM products p JOIN categories c ON c.id=p.category_id WHERE p.is_active=true
    ORDER BY p.id LIMIT 5001`);
  if (catalog.rows.length > 5000) return fallback();
  try {
    const response = await fetch(`${process.env.SEMANTIC_SERVICE_URL || 'http://127.0.0.1:8001'}/search`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: options.search, products: catalog.rows.map(p => ({
        id: p.id, text: `${p.name} ${p.category} ${p.description || ''}`.slice(0, 5000)
      })) }), signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error('semantic service unavailable');
    const data = await response.json();
    if (!Array.isArray(data.ids) || data.ids.some(id => typeof id !== 'string' || !catalog.rows.some(p => p.id === id))) throw new Error('invalid search results');
    const keywords = await getProducts({ ...options, page: 1, limit: 50 });
    const ids = [...new Set([...keywords.products.map(p => p.id), ...data.ids])];
    const sort = { price: 'p.price', name: 'p.name', created_at: 'p.created_at' }[options.sortBy];
    const order = options.order === 'asc' ? 'ASC' : 'DESC';
    const sortSql = options.sortBy === 'created_at' && options.order === 'desc'
      ? 'array_position($1::uuid[], p.id)' : `${sort} ${order}, p.id ASC`;
    const result = await query(`SELECT p.id, p.category_id AS "categoryId", c.name AS "categoryName",
      c.slug AS "categorySlug", p.name, p.slug, p.description, p.price::float AS price,
      p.stock_quantity AS "stockQuantity", p.image_url AS "imageUrl", p.is_active AS "isActive",
      p.created_at AS "createdAt", p.updated_at AS "updatedAt"
      FROM products p JOIN categories c ON c.id=p.category_id
      WHERE p.is_active=true AND p.id = ANY($1::uuid[])
      AND ($2::text IS NULL OR c.slug = $2 OR c.id::text = $2)
      AND ($3::numeric IS NULL OR p.price <= $3)
      ORDER BY ${sortSql}`, [ids, options.category, options.maxPrice]);
    const totalItems = result.rows.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / options.limit));
    return { products: result.rows.slice((options.page - 1) * options.limit, options.page * options.limit),
      pagination: { totalItems, totalPages, currentPage: options.page, limit: options.limit,
        hasNextPage: options.page < totalPages, hasPrevPage: options.page > 1 }, searchMode: 'semantic' };
  } catch (error) {
    console.warn('[Semantic search] Falling back to keyword search:', error.message);
    return fallback();
  }
}
