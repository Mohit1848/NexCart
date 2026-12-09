import { Router } from 'express';
import {
  getPaymentConfig,
  initiateCheckoutPayment,
  verifyPayment,
  cancelPayment,
  stripeWebhook
} from '../controllers/payment.controller.js';
import { authenticate } from '../middleware/authenticate.js';

const router = Router();

// Public config endpoint
router.get('/config', getPaymentConfig);

// Protected customer payment lifecycle routes
router.post('/checkout-session', authenticate, initiateCheckoutPayment);
router.post('/verify/:orderId', authenticate, verifyPayment);
router.post('/cancel/:orderId', authenticate, cancelPayment);

export { stripeWebhook };
export default router;

