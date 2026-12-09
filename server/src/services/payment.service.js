import { query, pool } from '../config/db.js';
import { getStripeClient, isStripeConfigured, getStripeWebhookSecret } from '../config/stripe.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Initiates a Stripe Checkout Session for a valid customer order.
 * All amounts and line items are authoritatively calculated from PostgreSQL order records.
 *
 * @param {Object} params
 * @param {string} params.orderId UUID of the order
 * @param {string} params.userId UUID of the authenticated customer
 * @returns {Promise<{ sessionUrl: string, sessionId: string, orderId: string, orderNumber: string, amount: number, currency: string }>}
 */
export const createCheckoutSession = async ({ orderId, userId }) => {
  if (!orderId || !UUID_REGEX.test(orderId)) {
    const error = new Error('Invalid order ID format');
    error.statusCode = 400;
    throw error;
  }

  // 1. Fetch order authoritatively scoped to user
  const orderRes = await query(
    `SELECT 
       o.id,
       o.user_id,
       o.order_number,
       o.status,
       o.payment_status,
       o.total_amount::float AS total_amount,
       o.currency,
       o.stripe_session_id,
       o.expires_at,
       u.email,
       u.full_name
     FROM orders o
     INNER JOIN users u ON u.id = o.user_id
     WHERE o.id = $1 AND o.user_id = $2;`,
    [orderId, userId]
  );

  if (orderRes.rows.length === 0) {
    const error = new Error('Order not found or you do not have permission to access it.');
    error.statusCode = 404;
    throw error;
  }

  const order = orderRes.rows[0];

  // 2. Validate current payment and lifecycle state
  if (order.payment_status === 'paid') {
    const error = new Error('Order has already been paid.');
    error.statusCode = 400;
    throw error;
  }

  if (order.status === 'cancelled' || order.payment_status === 'cancelled' || order.payment_status === 'expired') {
    const error = new Error('Order is cancelled or expired and cannot be paid.');
    error.statusCode = 400;
    throw error;
  }

  // 3. Fetch order items snapshot from database
  const itemsRes = await query(
    `SELECT product_name, unit_price::float AS unit_price, quantity, line_total::float AS line_total
     FROM order_items
     WHERE order_id = $1
     ORDER BY id ASC;`,
    [orderId]
  );

  if (itemsRes.rows.length === 0) {
    const error = new Error('Order has no items.');
    error.statusCode = 400;
    throw error;
  }

  const items = itemsRes.rows;

  // 4. Verify Stripe configuration
  if (!isStripeConfigured()) {
    const error = new Error('Stripe payments are not configured on this server. Please contact administrator.');
    error.statusCode = 503;
    error.code = 'STRIPE_NOT_CONFIGURED';
    throw error;
  }

  const stripe = getStripeClient();
  const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';

  // 5. Build line items with exact integer amounts in paise/cents (INR)
  const lineItems = items.map((item) => ({
    price_data: {
      currency: (order.currency || 'INR').toLowerCase(),
      product_data: {
        name: item.product_name
      },
      unit_amount: Math.round(item.unit_price * 100)
    },
    quantity: item.quantity
  }));

  // Leave time for network latency: Stripe requires at least 30 minutes.
  const sessionExpiresAtUnix = Math.floor(Date.now() / 1000) + 1860;

  // 6. Create Stripe Checkout Session with server-verified metadata
  const session = await stripe.checkout.sessions.create({
    payment_method_types: ['card'],
    line_items: lineItems,
    mode: 'payment',
    customer_email: order.email,
    client_reference_id: order.id,
    metadata: {
      orderId: order.id,
      userId: String(userId),
      orderNumber: order.order_number
    },
    success_url: `${clientUrl}/orders/${order.id}?payment=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${clientUrl}/orders/${order.id}?payment=cancelled`,
    expires_at: sessionExpiresAtUnix
  });

  // 7. Persist Stripe session and payment tracking in PostgreSQL
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Update order with session id, pending payment status, and expiration
    await client.query(
      `UPDATE orders
       SET stripe_session_id = $1,
           payment_status = 'pending',
           expires_at = to_timestamp($2),
           updated_at = NOW()
       WHERE id = $3;`,
      [session.id, sessionExpiresAtUnix, order.id]
    );

    // Record or update payment intent in payments table
    const existingPayment = await client.query(
      `SELECT id FROM payments WHERE order_id = $1 AND provider = 'stripe';`,
      [order.id]
    );

    if (existingPayment.rows.length > 0) {
      await client.query(
        `UPDATE payments
         SET provider_reference = $1,
             provider_session_id = $1,
             amount = $2::numeric,
             currency = $3,
             payment_status = 'pending',
             updated_at = NOW()
         WHERE id = $4;`,
        [session.id, order.total_amount, order.currency || 'INR', existingPayment.rows[0].id]
      );
    } else {
      await client.query(
        `INSERT INTO payments (
           order_id,
           provider,
           provider_reference,
           provider_session_id,
           amount,
           currency,
           payment_status
         ) VALUES ($1, 'stripe', $2, $2, $3::numeric, $4, 'pending');`,
        [order.id, session.id, order.total_amount, order.currency || 'INR']
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  return {
    sessionUrl: session.url,
    sessionId: session.id,
    orderId: order.id,
    orderNumber: order.order_number,
    amount: order.total_amount,
    currency: order.currency || 'INR',
    expiresAt: new Date(sessionExpiresAtUnix * 1000).toISOString()
  };
};

/**
 * Handles incoming raw Stripe webhook notifications with signature verification
 * and idempotent transaction management.
 *
 * @param {Object} params
 * @param {Buffer} params.rawBody Raw unparsed HTTP request body
 * @param {string} params.signature Stripe-Signature HTTP header
 * @returns {Promise<{ received: boolean, eventType?: string, duplicate?: boolean }>}
 */
export const handleStripeWebhook = async ({ rawBody, signature }) => {
  const webhookSecret = getStripeWebhookSecret();
  if (!webhookSecret) {
    const error = new Error('Stripe webhook signing secret is not configured.');
    error.statusCode = 503;
    throw error;
  }

  const stripe = getStripeClient();
  let event;

  try {
    event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  } catch (err) {
    const error = new Error(`Webhook signature verification failed: ${err.message}`);
    error.statusCode = 400;
    throw error;
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Record the event in the same transaction as its effects so failed
    // processing can be retried safely by Stripe.
    const eventCheck = await client.query(
      `INSERT INTO processed_webhook_events (event_id, event_type)
       VALUES ($1, $2)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING id;`,
      [event.id, event.type]
    );
    if (eventCheck.rowCount === 0) {
      await client.query('COMMIT');
      return { received: true, eventType: event.type, duplicate: true };
    }

    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object;
        const orderId = session.metadata?.orderId || session.client_reference_id;

        if (orderId && UUID_REGEX.test(orderId)) {
          // Lock order for update
          const orderRes = await client.query(
            `SELECT id, status, payment_status, total_amount FROM orders WHERE id = $1 FOR UPDATE;`,
            [orderId]
          );

          if (orderRes.rows.length > 0) {
            const currentOrder = orderRes.rows[0];

            // Only transition if not already paid
            if (currentOrder.payment_status !== 'paid') {
              const paymentIntentId = typeof session.payment_intent === 'string' ? session.payment_intent : null;

              await client.query(
                `UPDATE orders
                 SET payment_status = 'paid',
                     status = 'processing',
                     stripe_payment_intent_id = COALESCE($1, stripe_payment_intent_id),
                     expires_at = NULL,
                     updated_at = NOW()
                 WHERE id = $2;`,
                [paymentIntentId, orderId]
              );

              // Update payment tracking
              await client.query(
                `UPDATE payments
                 SET payment_status = 'succeeded',
                     stripe_event_id = $1,
                     provider_reference = COALESCE($2, provider_reference),
                     updated_at = NOW()
                 WHERE order_id = $3 AND provider = 'stripe';`,
                [event.id, paymentIntentId || session.id, orderId]
              );
            }
          }
        }
        break;
      }

      case 'checkout.session.expired': {
        const session = event.data.object;
        const orderId = session.metadata?.orderId || session.client_reference_id;

        if (orderId && UUID_REGEX.test(orderId)) {
          const orderRes = await client.query(
            `SELECT id, status, payment_status, stock_released FROM orders WHERE id = $1 FOR UPDATE;`,
            [orderId]
          );

          if (orderRes.rows.length > 0) {
            const currentOrder = orderRes.rows[0];

            // If order was never paid and inventory has not been restored yet:
            if (currentOrder.payment_status !== 'paid' && !currentOrder.stock_released) {
              // 1. Mark order cancelled and expired
              await client.query(
                `UPDATE orders
                 SET status = 'cancelled',
                     payment_status = 'expired',
                     stock_released = TRUE,
                     updated_at = NOW()
                 WHERE id = $1;`,
                [orderId]
              );

              // 2. Safely restore reserved stock for each item
              const itemsRes = await client.query(
                `SELECT product_id, quantity FROM order_items WHERE order_id = $1;`,
                [orderId]
              );

              for (const item of itemsRes.rows) {
                if (item.product_id) {
                  await client.query(
                    `UPDATE products
                     SET stock_quantity = stock_quantity + $1
                     WHERE id = $2;`,
                    [item.quantity, item.product_id]
                  );
                }
              }

              // 3. Mark payment as failed
              await client.query(
                `UPDATE payments
                 SET payment_status = 'failed',
                     stripe_event_id = $1,
                     updated_at = NOW()
                 WHERE order_id = $2 AND provider = 'stripe';`,
                [event.id, orderId]
              );
            }
          }
        }
        break;
      }

      case 'payment_intent.payment_failed': {
        const pi = event.data.object;
        const orderId = pi.metadata?.orderId;

        if (orderId && UUID_REGEX.test(orderId)) {
          const orderRes = await client.query(
            `SELECT id, payment_status FROM orders WHERE id = $1 FOR UPDATE;`,
            [orderId]
          );

          if (orderRes.rows.length > 0 && orderRes.rows[0].payment_status !== 'paid') {
            await client.query(
              `UPDATE orders
               SET payment_status = 'failed',
                   updated_at = NOW()
               WHERE id = $1;`,
              [orderId]
            );

            await client.query(
              `UPDATE payments
               SET payment_status = 'failed',
                   stripe_event_id = $1,
                   updated_at = NOW()
               WHERE order_id = $2 AND provider = 'stripe';`,
              [event.id, orderId]
            );
          }
        }
        break;
      }

      default:
        // Ignore unhandled event types cleanly
        break;
    }

    await client.query('COMMIT');
    return { received: true, eventType: event.type, duplicate: false };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

/**
 * Verifies the payment status of an order directly against Stripe's API.
 * Provides immediate confirmation when the customer returns to the application
 * before webhook delivery completes. Never trusts client-supplied success claims.
 *
 * @param {Object} params
 * @param {string} params.orderId
 * @param {string} params.userId
 * @returns {Promise<{ paid: boolean, status: string, paymentStatus: string, orderNumber: string }>}
 */
export const verifyOrderPayment = async ({ orderId, userId }) => {
  if (!orderId || !UUID_REGEX.test(orderId)) {
    const error = new Error('Invalid order ID format');
    error.statusCode = 400;
    throw error;
  }

  const orderRes = await query(
    `SELECT 
       id,
       order_number,
       status,
       payment_status,
       stripe_session_id,
       stripe_payment_intent_id,
       total_amount::float AS total_amount
     FROM orders
     WHERE id = $1 AND user_id = $2;`,
    [orderId, userId]
  );

  if (orderRes.rows.length === 0) {
    const error = new Error('Order not found');
    error.statusCode = 404;
    throw error;
  }

  const order = orderRes.rows[0];

  // If already verified as paid in PostgreSQL, return immediately
  if (order.payment_status === 'paid') {
    return {
      paid: true,
      status: order.status,
      paymentStatus: 'paid',
      orderNumber: order.order_number
    };
  }

  // If not yet paid and a Stripe session ID is present, verify authoritatively with Stripe
  if (order.stripe_session_id && isStripeConfigured()) {
    try {
      const stripe = getStripeClient();
      const session = await stripe.checkout.sessions.retrieve(order.stripe_session_id);

      if (session.payment_status === 'paid') {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');

          const paymentIntentId = typeof session.payment_intent === 'string' ? session.payment_intent : null;

          await client.query(
            `UPDATE orders
             SET payment_status = 'paid',
                 status = 'processing',
                 stripe_payment_intent_id = COALESCE($1, stripe_payment_intent_id),
                 expires_at = NULL,
                 updated_at = NOW()
             WHERE id = $2;`,
            [paymentIntentId, order.id]
          );

          await client.query(
            `UPDATE payments
             SET payment_status = 'succeeded',
                 provider_reference = COALESCE($1, provider_reference),
                 updated_at = NOW()
             WHERE order_id = $2 AND provider = 'stripe';`,
            [paymentIntentId || session.id, order.id]
          );

          await client.query('COMMIT');

          return {
            paid: true,
            status: 'processing',
            paymentStatus: 'paid',
            orderNumber: order.order_number
          };
        } catch (dbErr) {
          await client.query('ROLLBACK');
          throw dbErr;
        } finally {
          client.release();
        }
      }
    } catch (stripeErr) {
      console.warn('[Stripe Verification Warning] Could not retrieve session from Stripe:', stripeErr.message);
    }
  }

  return {
    paid: false,
    status: order.status,
    paymentStatus: order.payment_status,
    orderNumber: order.order_number
  };
};

/**
 * Cancels an unpaid pending order upon customer request (e.g. clicking Cancel on Stripe)
 * and safely restores reserved inventory back to the catalog.
 *
 * @param {Object} params
 * @param {string} params.orderId
 * @param {string} params.userId
 * @returns {Promise<{ cancelled: boolean }>}
 */
export const cancelUnpaidOrder = async ({ orderId, userId }) => {
  if (!orderId || !UUID_REGEX.test(orderId)) {
    const error = new Error('Invalid order ID format');
    error.statusCode = 400;
    throw error;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const orderRes = await client.query(
      `SELECT id, status, payment_status, stock_released
       FROM orders
       WHERE id = $1 AND user_id = $2
       FOR UPDATE;`,
      [orderId, userId]
    );

    if (orderRes.rows.length === 0) {
      const error = new Error('Order not found');
      error.statusCode = 404;
      throw error;
    }

    const order = orderRes.rows[0];

    if (order.payment_status === 'paid') {
      const error = new Error('Cannot cancel a paid order via payment cancellation.');
      error.statusCode = 400;
      throw error;
    }

    if (!order.stock_released) {
      // 1. Mark order cancelled and release flag true
      await client.query(
        `UPDATE orders
         SET status = 'cancelled',
             payment_status = 'cancelled',
             stock_released = TRUE,
             updated_at = NOW()
         WHERE id = $1;`,
        [order.id]
      );

      // 2. Restore items to product inventory
      const itemsRes = await client.query(
        `SELECT product_id, quantity FROM order_items WHERE order_id = $1;`,
        [order.id]
      );

      for (const item of itemsRes.rows) {
        if (item.product_id) {
          await client.query(
            `UPDATE products
             SET stock_quantity = stock_quantity + $1
             WHERE id = $2;`,
            [item.quantity, item.product_id]
          );
        }
      }

      // 3. Mark payment as failed/cancelled
      await client.query(
        `UPDATE payments
         SET payment_status = 'failed',
             updated_at = NOW()
         WHERE order_id = $1 AND provider = 'stripe';`,
        [order.id]
      );
    }

    await client.query('COMMIT');
    return { cancelled: true };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export default {
  createCheckoutSession,
  handleStripeWebhook,
  verifyOrderPayment,
  cancelUnpaidOrder
};
