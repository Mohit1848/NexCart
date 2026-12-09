import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';
import { query, pool } from '../src/config/db.js';
import { signToken } from '../src/config/jwt.js';
import * as stripeConfig from '../src/config/stripe.js';

describe('Phase 8: Stripe Payments & Safe Order Lifecycle Test Suite', () => {
  const timestamp = Date.now();
  let customerAToken = '';
  let customerBToken = '';
  let customerAId = '';
  let customerBId = '';
  let categoryId = '';
  let productId = '';
  let orderAId = '';
  let orderANumber = '';

  beforeAll(async () => {
    // 1. Create Test Customer A
    const userARes = await query(
      `INSERT INTO users (full_name, email, password_hash, role, token_version)
       VALUES ($1, $2, $3, 'customer', 1)
       RETURNING id, email, role, token_version;`,
      [`Stripe Customer A ${timestamp}`, `stripe_a_${timestamp}@example.com`, 'hashed_pw']
    );
    customerAId = userARes.rows[0].id;
    customerAToken = signToken({
      id: customerAId,
      email: userARes.rows[0].email,
      role: 'customer',
      tokenVersion: 1
    });

    // 2. Create Test Customer B (for unauthorized checks)
    const userBRes = await query(
      `INSERT INTO users (full_name, email, password_hash, role, token_version)
       VALUES ($1, $2, $3, 'customer', 1)
       RETURNING id, email, role, token_version;`,
      [`Stripe Customer B ${timestamp}`, `stripe_b_${timestamp}@example.com`, 'hashed_pw']
    );
    customerBId = userBRes.rows[0].id;
    customerBToken = signToken({
      id: customerBId,
      email: userBRes.rows[0].email,
      role: 'customer',
      tokenVersion: 1
    });

    // 3. Create Category & Product with known stock
    const catRes = await query(
      `INSERT INTO categories (name, slug, description)
       VALUES ($1, $2, $3)
       RETURNING id;`,
      [`Stripe Test Cat ${timestamp}`, `stripe-cat-${timestamp}`, 'Category for payment test']
    );
    categoryId = catRes.rows[0].id;

    const prodRes = await query(
      `INSERT INTO products (category_id, name, slug, description, price, stock_quantity, is_active)
       VALUES ($1, $2, $3, $4, 4999.00, 20, true)
       RETURNING id;`,
      [categoryId, `Stripe Product ${timestamp}`, `stripe-prod-${timestamp}`, 'Desc']
    );
    productId = prodRes.rows[0].id;

    // 4. Create an initial pending order for Customer A
    orderANumber = `ORD-STRIPE-${timestamp}`;
    const orderRes = await query(
      `INSERT INTO orders (user_id, order_number, status, payment_status, currency, subtotal, total_amount, expires_at)
       VALUES ($1, $2, 'pending', 'unpaid', 'INR', 4999.00, 4999.00, NOW() + INTERVAL '30 minutes')
       RETURNING id;`,
      [customerAId, orderANumber]
    );
    orderAId = orderRes.rows[0].id;

    await query(
      `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, line_total)
       VALUES ($1, $2, $3, 4999.00, 1, 4999.00);`,
      [orderAId, productId, `Stripe Product ${timestamp}`]
    );
  });

  afterAll(async () => {
    try {
      if (orderAId) {
        await query('DELETE FROM payments WHERE order_id = $1;', [orderAId]);
        await query('DELETE FROM order_items WHERE order_id = $1;', [orderAId]);
        await query('DELETE FROM orders WHERE id = $1;', [orderAId]);
      }
      if (categoryId) {
        await query('DELETE FROM products WHERE category_id = $1;', [categoryId]);
        await query('DELETE FROM categories WHERE id = $1;', [categoryId]);
      }
      if (customerAId || customerBId) {
        await query('DELETE FROM users WHERE id IN ($1, $2);', [customerAId, customerBId]);
      }
    } catch (err) {
      console.warn('Cleanup warning:', err.message);
    }
  });

  describe('1. Public Configuration & Safety (GET /api/payments/config)', () => {
    it('should return publishable key and configuration status without exposing secret keys', async () => {
      const res = await request(app)
        .get('/api/payments/config')
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data).toHaveProperty('configured');
      expect(res.body.data).toHaveProperty('publishableKey');
      expect(res.body.data).not.toHaveProperty('secretKey');
      expect(res.body.data).not.toHaveProperty('STRIPE_SECRET_KEY');
      expect(res.body.data).not.toHaveProperty('webhookSecret');
    });
  });

  describe('2. Authentication & Authorization Guards', () => {
    it('should reject unauthenticated POST /api/payments/checkout-session with HTTP 401', async () => {
      const res = await request(app)
        .post('/api/payments/checkout-session')
        .send({ orderId: orderAId })
        .expect(401);

      expect(res.body.success).toBe(false);
    });

    it('should reject unauthorized customer paying for another customer order with HTTP 404', async () => {
      const res = await request(app)
        .post('/api/payments/checkout-session')
        .set('Authorization', `Bearer ${customerBToken}`)
        .send({ orderId: orderAId })
        .expect(404);

      expect(res.body.success).toBe(false);
      expect(res.body.error.message).toMatch(/not found|permission/i);
    });

    it('should reject missing or invalid orderId format with HTTP 400', async () => {
      const res = await request(app)
        .post('/api/payments/checkout-session')
        .set('Authorization', `Bearer ${customerAToken}`)
        .send({ orderId: 'invalid-not-a-uuid' })
        .expect(400);

      expect(res.body.success).toBe(false);
      expect(res.body.error.message).toMatch(/order ID format/i);
    });
  });

  describe('3. Missing Stripe Configuration Handling', () => {
    it('should return safe HTTP 503 when Stripe is not configured', async () => {
      vi.spyOn(stripeConfig, 'isStripeConfigured').mockReturnValue(false);

      const res = await request(app)
        .post('/api/payments/checkout-session')
        .set('Authorization', `Bearer ${customerAToken}`)
        .send({ orderId: orderAId })
        .expect(503);

      expect(res.body.success).toBe(false);
      expect(res.body.error.message).toContain('Stripe payments are not configured');

      vi.restoreAllMocks();
    });
  });

  describe('4. Stripe Checkout Session Creation & Server-Calculated Amounts', () => {
    it('should calculate payable amounts from authoritative PostgreSQL order items and create Stripe session', async () => {
      const mockSession = {
        id: `cs_test_${timestamp}`,
        url: `https://checkout.stripe.com/c/pay/cs_test_${timestamp}`,
        expires_at: Math.floor(Date.now() / 1000) + 1800
      };

      const mockStripe = {
        checkout: {
          sessions: {
            create: vi.fn().mockResolvedValue(mockSession)
          }
        }
      };

      vi.spyOn(stripeConfig, 'isStripeConfigured').mockReturnValue(true);
      vi.spyOn(stripeConfig, 'getStripeClient').mockReturnValue(mockStripe);

      // Attempt payment - inject malicious client-supplied amounts in body
      const res = await request(app)
        .post('/api/payments/checkout-session')
        .set('Authorization', `Bearer ${customerAToken}`)
        .send({
          orderId: orderAId,
          amount: 1.00, // Malicious override attempt: client wants to pay ₹1 instead of ₹4999
          total: 1.00
        })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.sessionUrl).toBe(mockSession.url);
      expect(res.body.data.sessionId).toBe(mockSession.id);
      expect(res.body.data.amount).toBe(4999.00); // Verified database amount, not ₹1.00!
      expect(res.body.data.currency).toBe('INR');

      // Verify arguments passed to Stripe SDK
      expect(mockStripe.checkout.sessions.create).toHaveBeenCalledOnce();
      const createArgs = mockStripe.checkout.sessions.create.mock.calls[0][0];
      expect(createArgs.client_reference_id).toBe(orderAId);
      expect(createArgs.metadata.orderId).toBe(orderAId);
      expect(createArgs.metadata.userId).toBe(customerAId);

      // Exact amount in paise (₹4999 * 100 = 499900 paise)
      expect(createArgs.line_items[0].price_data.unit_amount).toBe(499900);
      expect(createArgs.line_items[0].price_data.currency).toBe('inr');

      // Verify order and payments state in PostgreSQL
      const dbOrder = (await query('SELECT stripe_session_id, payment_status FROM orders WHERE id = $1;', [orderAId])).rows[0];
      expect(dbOrder.stripe_session_id).toBe(mockSession.id);
      expect(dbOrder.payment_status).toBe('pending');

      const dbPayment = (await query('SELECT payment_status, amount, provider FROM payments WHERE order_id = $1;', [orderAId])).rows[0];
      expect(dbPayment.payment_status).toBe('pending');
      expect(Number(dbPayment.amount)).toBe(4999.00);
      expect(dbPayment.provider).toBe('stripe');

      vi.restoreAllMocks();
    });

    it('should reject payment creation if order is already paid with HTTP 400', async () => {
      // Temporarily mark order as paid
      await query("UPDATE orders SET payment_status = 'paid' WHERE id = $1;", [orderAId]);

      const res = await request(app)
        .post('/api/payments/checkout-session')
        .set('Authorization', `Bearer ${customerAToken}`)
        .send({ orderId: orderAId })
        .expect(400);

      expect(res.body.success).toBe(false);
      expect(res.body.error.message).toMatch(/already been paid/i);

      // Revert order back to pending
      await query("UPDATE orders SET payment_status = 'pending' WHERE id = $1;", [orderAId]);
    });
  });

  describe('5. Webhook Signature Verification & Idempotency', () => {
    it('should reject webhook request missing Stripe-Signature with HTTP 400', async () => {
      const res = await request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ type: 'test' }))
        .expect(400);

      expect(res.body.success).toBe(false);
      expect(res.body.error.message).toMatch(/Missing Stripe-Signature/i);
    });

    it('should reject webhook request with forged or invalid signature with HTTP 400', async () => {
      vi.spyOn(stripeConfig, 'getStripeWebhookSecret').mockReturnValue('whsec_test_secret');
      vi.spyOn(stripeConfig, 'getStripeClient').mockReturnValue({
        webhooks: {
          constructEvent: vi.fn().mockImplementation(() => {
            throw new Error('No signatures found matching the expected signature for payload');
          })
        }
      });

      const res = await request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('Stripe-Signature', 't=12345,v1=bad_sig')
        .send(Buffer.from(JSON.stringify({ id: 'evt_bad' })))
        .expect(400);

      expect(res.body.success).toBe(false);
      expect(res.body.error.message).toContain('signature verification failed');

      vi.restoreAllMocks();
    });

    it('should process checkout.session.completed event and update order to paid/processing', async () => {
      const eventId = `evt_success_${timestamp}`;
      const mockEvent = {
        id: eventId,
        type: 'checkout.session.completed',
        data: {
          object: {
            id: `cs_test_${timestamp}`,
            payment_intent: `pi_test_${timestamp}`,
            client_reference_id: orderAId,
            metadata: {
              orderId: orderAId,
              userId: customerAId
            }
          }
        }
      };

      vi.spyOn(stripeConfig, 'getStripeWebhookSecret').mockReturnValue('whsec_test_secret');
      vi.spyOn(stripeConfig, 'getStripeClient').mockReturnValue({
        webhooks: {
          constructEvent: vi.fn().mockReturnValue(mockEvent)
        }
      });

      // 1. Send webhook
      const res = await request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('Stripe-Signature', 't=12345,v1=valid_sig')
        .send(Buffer.from(JSON.stringify(mockEvent)))
        .expect(200);

      expect(res.body.received).toBe(true);

      // Verify order updated in DB
      const updatedOrder = (await query('SELECT status, payment_status, stripe_payment_intent_id FROM orders WHERE id = $1;', [orderAId])).rows[0];
      expect(updatedOrder.payment_status).toBe('paid');
      expect(updatedOrder.status).toBe('processing');
      expect(updatedOrder.stripe_payment_intent_id).toBe(`pi_test_${timestamp}`);

      // Verify payments row updated to succeeded
      const updatedPayment = (await query('SELECT payment_status FROM payments WHERE order_id = $1;', [orderAId])).rows[0];
      expect(updatedPayment.payment_status).toBe('succeeded');

      // 2. Test Idempotency: Send the EXACT same webhook event again
      const resDuplicate = await request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('Stripe-Signature', 't=12345,v1=valid_sig')
        .send(Buffer.from(JSON.stringify(mockEvent)))
        .expect(200);

      expect(resDuplicate.body.received).toBe(true);
      expect(resDuplicate.body.duplicate).toBe(true);

      // Order status should remain intact
      const orderAfterDuplicate = (await query('SELECT status, payment_status FROM orders WHERE id = $1;', [orderAId])).rows[0];
      expect(orderAfterDuplicate.payment_status).toBe('paid');
      expect(orderAfterDuplicate.status).toBe('processing');

      vi.restoreAllMocks();
    });
  });

  describe('6. Checkout Session Expiration, Inventory Safe Release & Cancellation', () => {
    let expiredOrderId = '';

    beforeAll(async () => {
      // Create a temporary order to test expiration & inventory release
      const expRes = await query(
        `INSERT INTO orders (user_id, order_number, status, payment_status, currency, subtotal, total_amount)
         VALUES ($1, $2, 'pending', 'pending', 'INR', 4999.00, 4999.00)
         RETURNING id;`,
        [customerAId, `ORD-EXP-${timestamp}`]
      );
      expiredOrderId = expRes.rows[0].id;

      await query(
        `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, line_total)
         VALUES ($1, $2, $3, 4999.00, 2, 9998.00);`,
        [expiredOrderId, productId, 'Exp Prod']
      );

      // Simulate stock reservation (decrement by 2 from 20 -> 18)
      await query('UPDATE products SET stock_quantity = stock_quantity - 2 WHERE id = $1;', [productId]);
    });

    afterAll(async () => {
      if (expiredOrderId) {
        await query('DELETE FROM payments WHERE order_id = $1;', [expiredOrderId]);
        await query('DELETE FROM order_items WHERE order_id = $1;', [expiredOrderId]);
        await query('DELETE FROM orders WHERE id = $1;', [expiredOrderId]);
      }
    });

    it('should process checkout.session.expired, cancel order, and safely restore stock', async () => {
      const stockBefore = (await query('SELECT stock_quantity FROM products WHERE id = $1;', [productId])).rows[0].stock_quantity;

      const expiredEvent = {
        id: `evt_expired_${timestamp}`,
        type: 'checkout.session.expired',
        data: {
          object: {
            id: `cs_exp_${timestamp}`,
            metadata: {
              orderId: expiredOrderId,
              userId: customerAId
            }
          }
        }
      };

      vi.spyOn(stripeConfig, 'getStripeWebhookSecret').mockReturnValue('whsec_test_secret');
      vi.spyOn(stripeConfig, 'getStripeClient').mockReturnValue({
        webhooks: {
          constructEvent: vi.fn().mockReturnValue(expiredEvent)
        }
      });

      const res = await request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('Stripe-Signature', 't=12345,v1=valid_sig')
        .send(Buffer.from(JSON.stringify(expiredEvent)))
        .expect(200);

      expect(res.body.received).toBe(true);

      // Order should be marked expired and stock_released true
      const order = (await query('SELECT status, payment_status, stock_released FROM orders WHERE id = $1;', [expiredOrderId])).rows[0];
      expect(order.status).toBe('cancelled');
      expect(order.payment_status).toBe('expired');
      expect(order.stock_released).toBe(true);

      // Stock should have been restored by 2
      const stockAfter = (await query('SELECT stock_quantity FROM products WHERE id = $1;', [productId])).rows[0].stock_quantity;
      expect(stockAfter).toBe(stockBefore + 2);

      vi.restoreAllMocks();
    });
  });

  describe('7. Customer Payment Verification & Prevention of Client-Forged Success', () => {
    it('should verify paid order and prevent Customer B from verifying Customer A order', async () => {
      // Customer B cannot verify Customer A's order
      const unauthRes = await request(app)
        .post(`/api/payments/verify/${orderAId}`)
        .set('Authorization', `Bearer ${customerBToken}`)
        .expect(404);

      expect(unauthRes.body.success).toBe(false);

      // Customer A verifies their paid order
      const res = await request(app)
        .post(`/api/payments/verify/${orderAId}`)
        .set('Authorization', `Bearer ${customerAToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.paid).toBe(true);
      expect(res.body.data.paymentStatus).toBe('paid');
      expect(res.body.data.status).toBe('processing');
    });

    it('should authoritatively query Stripe session if not yet marked paid in DB and update atomically', async () => {
      // Create another temporary order for live verification test
      const tempRes = await query(
        `INSERT INTO orders (user_id, order_number, status, payment_status, currency, subtotal, total_amount, stripe_session_id)
         VALUES ($1, $2, 'pending', 'pending', 'INR', 4999.00, 4999.00, $3)
         RETURNING id;`,
        [customerAId, `ORD-VERIFY-${timestamp}`, `cs_verify_${timestamp}`]
      );
      const verifyOrderId = tempRes.rows[0].id;

      await query(
        `INSERT INTO payments (order_id, provider, provider_reference, amount, currency, payment_status)
         VALUES ($1, 'stripe', $2, 4999.00, 'INR', 'pending');`,
        [verifyOrderId, `cs_verify_${timestamp}`]
      );

      // Mock Stripe returning paid session
      const mockStripe = {
        checkout: {
          sessions: {
            retrieve: vi.fn().mockResolvedValue({
              id: `cs_verify_${timestamp}`,
              payment_status: 'paid',
              payment_intent: `pi_verify_${timestamp}`
            })
          }
        }
      };

      vi.spyOn(stripeConfig, 'isStripeConfigured').mockReturnValue(true);
      vi.spyOn(stripeConfig, 'getStripeClient').mockReturnValue(mockStripe);

      const res = await request(app)
        .post(`/api/payments/verify/${verifyOrderId}`)
        .set('Authorization', `Bearer ${customerAToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.paid).toBe(true);
      expect(res.body.data.status).toBe('processing');
      expect(res.body.data.paymentStatus).toBe('paid');

      // Verify DB was updated
      const orderInDb = (await query('SELECT payment_status, status FROM orders WHERE id = $1;', [verifyOrderId])).rows[0];
      expect(orderInDb.payment_status).toBe('paid');
      expect(orderInDb.status).toBe('processing');

      // Cleanup
      await query('DELETE FROM payments WHERE order_id = $1;', [verifyOrderId]);
      await query('DELETE FROM orders WHERE id = $1;', [verifyOrderId]);

      vi.restoreAllMocks();
    });
  });

});