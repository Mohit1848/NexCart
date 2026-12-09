import {
  createCheckoutSession,
  handleStripeWebhook,
  verifyOrderPayment,
  cancelUnpaidOrder
} from '../services/payment.service.js';
import { getStripePublishableKey, isStripeConfigured } from '../config/stripe.js';

/**
 * GET /api/payments/config
 * Returns client-facing public configuration (publishable key & status).
 * Never exposes secret keys or webhook secrets.
 */
export const getPaymentConfig = (req, res) => {
  res.status(200).json({
    success: true,
    data: {
      configured: isStripeConfigured(),
      publishableKey: getStripePublishableKey()
    }
  });
};

/**
 * POST /api/payments/checkout-session
 * Initiates a Stripe Checkout Session for a verified customer order.
 */
export const initiateCheckoutPayment = async (req, res, next) => {
  try {
    const orderId = req.body.orderId || req.params.orderId;

    if (!orderId) {
      return res.status(400).json({
        success: false,
        error: {
          message: 'orderId is required in request body.',
          statusCode: 400
        }
      });
    }

    const result = await createCheckoutSession({
      orderId,
      userId: req.user.id
    });

    res.status(200).json({
      success: true,
      message: 'Checkout session created successfully.',
      data: result
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/payments/verify/:orderId
 * Authoritatively verifies order payment status with Stripe and PostgreSQL.
 */
export const verifyPayment = async (req, res, next) => {
  try {
    const { orderId } = req.params;

    const result = await verifyOrderPayment({
      orderId,
      userId: req.user.id
    });

    res.status(200).json({
      success: true,
      data: result
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/payments/cancel/:orderId
 * Safely cancels an unpaid order and restores reserved stock.
 */
export const cancelPayment = async (req, res, next) => {
  try {
    const { orderId } = req.params;

    await cancelUnpaidOrder({
      orderId,
      userId: req.user.id
    });

    res.status(200).json({
      success: true,
      message: 'Unpaid order cancelled and reserved inventory restored successfully.'
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/payments/webhook
 * Dedicated Stripe webhook receiver with raw-body signature verification.
 */
export const stripeWebhook = async (req, res, next) => {
  try {
    const signature = req.headers['stripe-signature'];

    if (!signature) {
      return res.status(400).json({
        success: false,
        error: {
          message: 'Missing Stripe-Signature header.',
          statusCode: 400
        }
      });
    }

    let rawBody = req.body;
    if (typeof rawBody === 'string') {
      rawBody = Buffer.from(rawBody, 'utf-8');
    }

    if (!rawBody || !Buffer.isBuffer(rawBody) || rawBody.length === 0) {
      return res.status(400).json({
        success: false,
        error: {
          message: 'Raw webhook request payload required.',
          statusCode: 400
        }
      });
    }

    const result = await handleStripeWebhook({
      rawBody,
      signature
    });

    res.status(200).json(result);
  } catch (err) {
    const statusCode = err.statusCode || 500;
    res.status(statusCode).json({
      success: false,
      error: {
        message: statusCode >= 500 ? 'Webhook processing failed.' : err.message,
        statusCode
      }
    });
  }
};

export default {
  getPaymentConfig,
  initiateCheckoutPayment,
  verifyPayment,
  cancelPayment,
  stripeWebhook
};
