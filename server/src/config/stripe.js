import Stripe from 'stripe';

let cachedStripe = null;

/**
 * Checks whether Stripe integration is configured with an active secret key.
 *
 * @returns {boolean}
 */
export const isStripeConfigured = () => {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key || typeof key !== 'string') return false;
  const trimmed = key.trim();
  if (trimmed === '' || trimmed.startsWith('sk_test_placeholder') || trimmed.includes('your_stripe_secret_key')) {
    return false;
  }
  return true;
};

/**
 * Returns the Stripe publishable key if configured, or null.
 *
 * @returns {string | null}
 */
export const getStripePublishableKey = () => {
  const key = process.env.STRIPE_PUBLISHABLE_KEY;
  if (!key || typeof key !== 'string') return null;
  const trimmed = key.trim();
  if (trimmed === '' || trimmed.startsWith('pk_test_placeholder') || trimmed.includes('your_stripe_publishable_key')) {
    return null;
  }
  return trimmed;
};

/**
 * Returns the configured Stripe webhook signing secret or null.
 *
 * @returns {string | null}
 */
export const getStripeWebhookSecret = () => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || typeof secret !== 'string') return null;
  const trimmed = secret.trim();
  if (trimmed === '' || trimmed.startsWith('whsec_placeholder') || trimmed.includes('your_stripe_webhook_secret')) {
    return null;
  }
  return trimmed;
};

/**
 * Returns a singleton instance of the official Stripe SDK client.
 *
 * @returns {Stripe}
 */
export const getStripeClient = () => {
  if (!isStripeConfigured()) {
    const error = new Error('Stripe is not configured. Set STRIPE_SECRET_KEY in server environment.');
    error.statusCode = 503;
    error.code = 'STRIPE_NOT_CONFIGURED';
    throw error;
  }

  if (!cachedStripe) {
    cachedStripe = new Stripe(process.env.STRIPE_SECRET_KEY.trim(), {
      apiVersion: '2024-12-18.acacia'
    });
  }

  return cachedStripe;
};

export default {
  isStripeConfigured,
  getStripePublishableKey,
  getStripeWebhookSecret,
  getStripeClient
};

