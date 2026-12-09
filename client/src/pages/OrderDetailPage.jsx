import React, { useState, useEffect } from 'react';
import { useParams, Link, useSearchParams } from 'react-router-dom';
import {
  Package,
  ArrowLeft,
  Calendar,
  Clock,
  CheckCircle2,
  AlertCircle,
  Truck,
  RotateCcw,
  ShieldCheck,
  Receipt,
  Loader2,
  ShoppingBag,
  CreditCard,
  ExternalLink,
  Ban
} from 'lucide-react';
import {
  fetchOrderByIdApi,
  formatCurrency,
  verifyPaymentApi,
  createCheckoutSessionApi,
  cancelPaymentApi
} from '../api/client';
import { useAuth } from '../context/AuthContext';

export const OrderDetailPage = () => {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();

  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [verifyingPayment, setVerifyingPayment] = useState(false);
  const [paymentNotice, setPaymentNotice] = useState(null);
  const [initiatingPayment, setInitiatingPayment] = useState(false);
  const [cancellingOrder, setCancellingOrder] = useState(false);

  const paymentParam = searchParams.get('payment');
  const sessionIdParam = searchParams.get('session_id');

  // Load and verify order on mount
  useEffect(() => {
    let isMounted = true;

    const loadAndVerifyOrder = async () => {
      setLoading(true);
      setError(null);

      try {
        let orderData = await fetchOrderByIdApi(id);

        // If returned from Stripe with success or session_id, verify authoritatively with Stripe
        if (paymentParam === 'success' || sessionIdParam) {
          setVerifyingPayment(true);
          try {
            const verifyResult = await verifyPaymentApi(id);
            if (verifyResult?.paid) {
              setPaymentNotice({
                type: 'success',
                message: 'Stripe payment verified successfully! Your order is now processing.'
              });
              // Reload order data to reflect paid status
              orderData = await fetchOrderByIdApi(id);
            }
          } catch (vErr) {
            console.warn('Payment verification notice:', vErr.message);
          } finally {
            if (isMounted) setVerifyingPayment(false);
          }
        } else if (paymentParam === 'cancelled') {
          setPaymentNotice({
            type: 'warning',
            message: 'Stripe payment was cancelled. Your order remains pending and items reserved for 30 minutes. You can complete payment below.'
          });
        }

        if (isMounted) {
          setOrder(orderData);
        }
      } catch (err) {
        if (isMounted) {
          console.error('Failed to load order details:', err);
          setError(
            err.response?.status === 404
              ? 'Order not found or you do not have permission to view it.'
              : err.response?.data?.error?.message || err.message || 'Failed to retrieve order details.'
          );
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    loadAndVerifyOrder();

    return () => {
      isMounted = false;
    };
  }, [id, paymentParam, sessionIdParam]);

  // Handle customer paying for an unpaid pending order
  const handlePayNow = async () => {
    try {
      setInitiatingPayment(true);
      setPaymentNotice(null);
      const sessionData = await createCheckoutSessionApi(order.id);
      if (sessionData?.sessionUrl) {
        window.location.href = sessionData.sessionUrl;
      }
    } catch (err) {
      console.error('Failed to initiate payment:', err);
      setPaymentNotice({
        type: 'error',
        message:
          err.response?.data?.error?.message ||
          'Unable to initiate Stripe payment session. Please try again.'
      });
    } finally {
      setInitiatingPayment(false);
    }
  };

  // Handle customer cancelling an unpaid pending order and releasing stock
  const handleCancelOrder = async () => {
    if (!window.confirm('Are you sure you want to cancel this order and release the reserved items?')) {
      return;
    }

    try {
      setCancellingOrder(true);
      await cancelPaymentApi(order.id);
      const refreshed = await fetchOrderByIdApi(id);
      setOrder(refreshed);
      setPaymentNotice({
        type: 'info',
        message: 'Order cancelled successfully and reserved inventory was restored.'
      });
    } catch (err) {
      console.error('Failed to cancel order:', err);
      setPaymentNotice({
        type: 'error',
        message: err.response?.data?.error?.message || 'Failed to cancel order.'
      });
    } finally {
      setCancellingOrder(false);
    }
  };

  const getStatusBadge = (status) => {
    switch (status?.toLowerCase()) {
      case 'delivered':
        return (
          <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
            <CheckCircle2 className="w-4 h-4" />
            <span className="capitalize">Delivered</span>
          </span>
        );
      case 'shipped':
        return (
          <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-purple-50 text-purple-700 border border-purple-200">
            <Truck className="w-4 h-4" />
            <span className="capitalize">Shipped</span>
          </span>
        );
      case 'processing':
        return (
          <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200">
            <RotateCcw className="w-4 h-4 animate-spin" />
            <span className="capitalize">Processing</span>
          </span>
        );
      case 'cancelled':
        return (
          <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200">
            <AlertCircle className="w-4 h-4" />
            <span className="capitalize">Cancelled</span>
          </span>
        );
      case 'pending':
      default:
        return (
          <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
            <Clock className="w-4 h-4" />
            <span className="capitalize">Pending</span>
          </span>
        );
    }
  };

  const getPaymentBadge = (paymentStatus) => {
    switch (paymentStatus?.toLowerCase()) {
      case 'paid':
        return (
          <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>Paid (Stripe Verified)</span>
          </span>
        );
      case 'failed':
        return (
          <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-800 border border-rose-200">
            <AlertCircle className="w-3.5 h-3.5" />
            <span>Payment Failed</span>
          </span>
        );
      case 'expired':
        return (
          <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-100 text-slate-700 border border-slate-300">
            <Clock className="w-3.5 h-3.5" />
            <span>Payment Expired</span>
          </span>
        );
      case 'cancelled':
        return (
          <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-100 text-slate-700 border border-slate-300">
            <Ban className="w-3.5 h-3.5" />
            <span>Payment Cancelled</span>
          </span>
        );
      case 'pending':
      case 'unpaid':
      default:
        return (
          <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200">
            <CreditCard className="w-3.5 h-3.5" />
            <span>Payment Pending</span>
          </span>
        );
    }
  };

  const formatDate = (dateString) => {
    if (!dateString) return 'N/A';
    try {
      const d = new Date(dateString);
      return d.toLocaleDateString('en-IN', {
        weekday: 'short',
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      return dateString;
    }
  };

  if (loading) {
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-16 text-center">
        <Loader2 className="w-8 h-8 text-blue-600 animate-spin mx-auto mb-3" />
        <p className="text-sm font-medium text-slate-500">Loading order receipt and item details...</p>
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="max-w-xl mx-auto px-4 py-16 text-center">
        <div className="w-14 h-14 rounded-2xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center mx-auto mb-4">
          <AlertCircle className="w-7 h-7" />
        </div>
        <h1 className="text-xl font-bold text-slate-900 mb-2">Order Not Available</h1>
        <p className="text-sm text-slate-600 mb-6">{error || 'Unable to display order details.'}</p>
        <Link
          to="/orders"
          className="inline-flex items-center space-x-2 px-5 py-2.5 rounded-xl bg-blue-600 text-white font-semibold text-sm hover:bg-blue-700 transition-colors shadow-sm"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Return to Order History</span>
        </Link>
      </div>
    );
  }

  const items = order.items || [];
  const totalItemCount = items.reduce((acc, itm) => acc + (itm.quantity || 0), 0);
  const isUnpaid = order.paymentStatus !== 'paid' && order.status !== 'cancelled';

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12">
      {/* Back Navigation */}
      <div className="mb-6">
        <Link
          to="/orders"
          className="inline-flex items-center space-x-2 text-sm font-semibold text-slate-600 hover:text-slate-900 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to All Orders</span>
        </Link>
      </div>

      {/* Payment Notification Banner */}
      {paymentNotice && (
        <div
          className={`mb-6 p-4 rounded-xl text-sm flex items-start space-x-3 shadow-xs animate-fade-in ${
            paymentNotice.type === 'success'
              ? 'bg-emerald-50 border border-emerald-200 text-emerald-800'
              : paymentNotice.type === 'warning'
              ? 'bg-amber-50 border border-amber-200 text-amber-800'
              : paymentNotice.type === 'info'
              ? 'bg-blue-50 border border-blue-200 text-blue-800'
              : 'bg-rose-50 border border-rose-200 text-rose-800'
          }`}
        >
          {paymentNotice.type === 'success' ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          )}
          <div className="flex-1">
            <p className="font-semibold">{paymentNotice.message}</p>
          </div>
          <button onClick={() => setPaymentNotice(null)} className="font-bold opacity-60 hover:opacity-100">
            ×
          </button>
        </div>
      )}

      {/* Main Order Card */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm mb-8">
        {/* Order Header */}
        <div className="p-6 sm:p-8 bg-slate-50/80 border-b border-slate-200">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <div className="flex items-center space-x-2 mb-1">
                <Receipt className="w-5 h-5 text-blue-600" />
                <span className="text-xs font-bold uppercase tracking-wider text-slate-400">Order Confirmation</span>
              </div>
              <h1 className="text-2xl font-bold text-slate-900 font-mono">{order.orderNumber}</h1>
              <p className="text-xs text-slate-500 mt-1 flex items-center space-x-1.5">
                <Calendar className="w-3.5 h-3.5 text-slate-400" />
                <span>Placed on {formatDate(order.createdAt)}</span>
              </p>
            </div>

            <div className="flex flex-col items-start sm:items-end space-y-2">
              <div className="flex items-center space-x-2">
                {getStatusBadge(order.status)}
                {getPaymentBadge(order.paymentStatus)}
              </div>
              <span className="text-xs text-slate-500">
                Currency:{' '}
                <span className="font-semibold text-slate-700 uppercase">{order.currency || 'INR'}</span>
              </span>
            </div>
          </div>
        </div>

        {/* Customer Information Banner */}
        <div className="px-6 sm:px-8 py-4 bg-blue-50/40 border-b border-slate-200 flex flex-wrap items-center justify-between text-xs text-slate-600 gap-2">
          <div className="flex items-center space-x-2">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <span>Verified Customer Account:</span>
            <span className="font-semibold text-slate-900">{user?.email || 'Authenticated Owner'}</span>
          </div>
          <span className="text-slate-400">PostgreSQL Immutable Snapshot</span>
        </div>

        {/* Unpaid Action Callout */}
        {isUnpaid && (
          <div className="p-6 bg-gradient-to-r from-indigo-50/70 to-blue-50/70 border-b border-indigo-100 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div>
              <div className="flex items-center space-x-2 text-indigo-950 font-bold text-sm">
                <CreditCard className="w-4 h-4 text-indigo-600" />
                <span>Complete Payment with Stripe</span>
              </div>
              <p className="text-xs text-slate-600 mt-0.5">
                Items remain reserved in stock for this order. Click below to open secure Stripe Checkout.
              </p>
            </div>

            <div className="flex items-center space-x-2.5">
              <button
                onClick={handleCancelOrder}
                disabled={cancellingOrder || initiatingPayment}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 transition-colors disabled:opacity-50"
              >
                {cancellingOrder ? 'Cancelling...' : 'Cancel Order'}
              </button>
              <button
                onClick={handlePayNow}
                disabled={initiatingPayment || cancellingOrder}
                className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white font-bold text-xs shadow-md shadow-blue-500/20 transition-all active:scale-95 disabled:opacity-50"
              >
                {initiatingPayment ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Connecting to Stripe...</span>
                  </>
                ) : (
                  <>
                    <span>Pay {formatCurrency(order.totalAmount || order.total)}</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* Itemized Table */}
        <div className="p-6 sm:p-8">
          <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider mb-4 flex items-center justify-between">
            <span>Purchased Items ({totalItemCount})</span>
          </h2>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-semibold text-slate-400 uppercase tracking-wider">
                  <th className="pb-3 pr-4">Product Name</th>
                  <th className="pb-3 px-4 text-center">Qty</th>
                  <th className="pb-3 px-4 text-right">Unit Price</th>
                  <th className="pb-3 pl-4 text-right">Line Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((item, index) => (
                  <tr key={item.id || index} className="hover:bg-slate-50/50 transition-colors">
                    <td className="py-4 pr-4">
                      <div className="font-medium text-slate-900">{item.productName}</div>
                      <div className="text-xs text-slate-400 mt-0.5">Snapshot from time of purchase</div>
                    </td>
                    <td className="py-4 px-4 text-center">
                      <span className="inline-block px-2.5 py-0.5 rounded-lg bg-slate-100 font-semibold text-slate-700 text-xs">
                        {item.quantity}
                      </span>
                    </td>
                    <td className="py-4 px-4 text-right text-slate-700 font-mono">
                      {formatCurrency(item.unitPrice)}
                    </td>
                    <td className="py-4 pl-4 text-right font-bold text-slate-900 font-mono">
                      {formatCurrency(item.lineTotal || item.unitPrice * item.quantity)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Financial Summary */}
        <div className="p-6 sm:p-8 bg-slate-50/50 border-t border-slate-200">
          <div className="max-w-xs ml-auto space-y-2 text-sm">
            <div className="flex justify-between text-slate-600">
              <span>Subtotal</span>
              <span className="font-mono text-slate-800">
                {formatCurrency(order.subtotal || order.totalAmount || 0)}
              </span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span>Shipping & Handling</span>
              <span className="text-emerald-600 font-medium">Free</span>
            </div>
            <div className="pt-3 border-t border-slate-200 flex justify-between text-base font-bold text-slate-900">
              <span>Order Total</span>
              <span className="font-mono text-blue-600 text-lg">
                {formatCurrency(order.totalAmount || order.total || 0)}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default OrderDetailPage;
