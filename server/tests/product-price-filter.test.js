import { describe, expect, it } from 'vitest';
import { validateProductQuery } from '../src/validators/product.validators.js';

describe('product budget filter', () => {
  it('accepts a zero or decimal maximum price', () => {
    expect(validateProductQuery({ maxPrice: '0' }).data.maxPrice).toBe(0);
    expect(validateProductQuery({ maxPrice: '499.99' }).data.maxPrice).toBe(499.99);
  });

  it.each(['-1', '1.234', '12abc', '', 'Infinity'])(
    'rejects invalid maximum price %s', (maxPrice) => {
      expect(validateProductQuery({ maxPrice }).isValid).toBe(false);
    }
  );
});
