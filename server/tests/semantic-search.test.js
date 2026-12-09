import { afterEach, describe, expect, it, vi } from 'vitest';
import { query } from '../src/config/db.js';
import { getProducts } from '../src/services/product.service.js';
import { semanticSearch } from '../src/services/semantic-search.service.js';

vi.mock('../src/config/db.js', () => ({ query: vi.fn() }));
vi.mock('../src/services/product.service.js', () => ({ getProducts: vi.fn() }));

const options = { search: 'laptop', page: 1, limit: 12, category: null,
  maxPrice: 50000, sortBy: 'created_at', order: 'desc' };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('semantic catalog search', () => {
  it('falls back to keyword search when the vector service is unavailable', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    getProducts.mockResolvedValueOnce({ products: [], pagination: {} });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unavailable')));
    expect((await semanticSearch(options)).searchMode).toBe('keyword');
    expect(getProducts).toHaveBeenCalledWith(options);
  });

  it('hydrates semantic matches with the live price and category filters', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    query.mockResolvedValueOnce({ rows: [{ id, name: 'Laptop', category: 'Computers' }] })
      .mockResolvedValueOnce({ rows: [{ id, price: 45000 }] });
    getProducts.mockResolvedValueOnce({ products: [] });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ids: [id] }) }));
    const result = await semanticSearch(options);
    expect(result.searchMode).toBe('semantic');
    expect(result.products[0].price).toBe(45000);
    expect(query.mock.calls[1][1]).toEqual([[id], null, 50000]);
  });
});
