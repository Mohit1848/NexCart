import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerSupport } from '../src/services/support.service.js';

vi.mock('../src/config/openai.js', () => ({ isOpenAIAvailable: () => false, getOpenAIClient: vi.fn(), getOpenAIModel: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

describe('support answers', () => {
  it('returns a grounded excerpt with a citation', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url, options) => {
      const body = JSON.parse(options.body);
      const item = body.products.find(p => p.text.includes('Cart and wishlist'));
      return { ok: true, json: async () => ({ ids: [item.id] }) };
    }));
    const answer = await answerSupport('How do I use the wishlist?');
    expect(answer.reply).toMatch(/wishlist/i);
    expect(answer.citations[0].title).toBe('Cart and wishlist');
    expect(answer.citations[0].excerpt).toContain('wishlist');
  });

  it('does not invent an answer when retrieval fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const answer = await answerSupport('When will my order arrive?');
    expect(answer.reply).toMatch(/cannot confirm/i);
    expect(answer.citations).toEqual([]);
  });
});
