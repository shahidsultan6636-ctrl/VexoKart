import { Router, type Response, type NextFunction } from 'express';
import {
  createAnonSupabaseClient,
  createServiceSupabaseClient,
  createUserSupabaseClient,
} from './supabaseClient.js';
import { sanitizeText } from './security.js';
import { requireAdmin, type AdminAuthedRequest } from './adminRoutes.js';
import {
  adminCreateReplacementOrder,
  adminProcessRefund,
  adminUpdateReturnRequestStatus,
  cancelCustomerReturnRequest,
  createCustomerReturnRequest,
  getReturnPolicy,
  updateReturnPolicy,
} from './returnsAndRefundsService.js';
import {
  adminApproveOrRetryCancellationRequest,
  adminCancelOrderDirect,
  adminRejectCancellationRequest,
  executeCustomerCancellation,
  getAdminCancellationsPayload,
  hydrateCancellationRequestRow,
} from './cancellationService.js';
import { getRazorpayMode } from './razorpayService.js';
import { resolveEffectiveShiprocketMode } from './shiprocketService.js';
import type { ReturnRequestStatus } from '../types/vexokart.js';

interface AuthedRequest extends AdminAuthedRequest {}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extractBearerToken(req: any): string | null {
  const authHeader = req.headers?.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token.length > 10 ? token : null;
}

async function requireCustomerAuth(req: any, res: Response, next: NextFunction) {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({ error: 'Authentication required. Please sign in.' });
    }
    const anon = createAnonSupabaseClient();
    if (!anon) {
      return res.status(503).json({ error: 'Supabase client unavailable.' });
    }
    const { data, error } = await anon.auth.getUser(token);
    if (error || !data?.user) {
      return res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    }
    req.accessToken = token;
    req.userId = data.user.id;
    req.userEmail = data.user.email ?? undefined;
    return next();
  } catch (err: any) {
    return res.status(502).json({ error: 'Authentication verification failed. Please retry.' });
  }
}

function wrapAsync(fn: (req: any, res: Response) => Promise<any>) {
  return (req: any, res: Response, next: any) => {
    fn(req, res).catch(next);
  };
}

export function createReturnsRouter(): Router {
  const router = Router();

  // ─────────────────────────────────────────────────────────────────────────
  // PUBLIC / CUSTOMER POLICY ENDPOINT
  // ─────────────────────────────────────────────────────────────────────────
  router.get(
    '/policy',
    wrapAsync(async (_req, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });
      const policy = await getReturnPolicy(serviceClient);
      return res.json({ policy });
    })
  );

  // ─────────────────────────────────────────────────────────────────────────
  // CUSTOMER ENDPOINTS (requireCustomerAuth)
  // ─────────────────────────────────────────────────────────────────────────

  // 1. List customer's own return/cancellation requests
  router.get(
    '/my-requests',
    requireCustomerAuth,
    wrapAsync(async (req: AuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });
      if (!req.userId) return res.status(401).json({ error: 'Authentication required.' });

      const { data: requests, error } = await serviceClient
        .from('return_requests')
        .select(`
          *,
          return_items (*),
          orders (
            id, order_number, status, payment_method, payment_status, total_amount, created_at, address_snapshot
          )
        `)
        .eq('user_id', req.userId)
        .order('created_at', { ascending: false });

      if (error) return res.status(400).json({ error: error.message });

      return res.json({
        requests: (requests ?? []).map((r: any) => hydrateCancellationRequestRow(r)),
      });
    })
  );

  // 2. Submit customer return or replacement request
  router.post(
    '/request',
    requireCustomerAuth,
    wrapAsync(async (req: AuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });
      if (!req.userId) return res.status(401).json({ error: 'Authentication required.' });

      const orderId = sanitizeText(req.body?.orderId, 64);
      const type = sanitizeText(req.body?.type, 20) as 'return' | 'replacement';
      const reason = sanitizeText(req.body?.reason, 120);
      const customerNotes = sanitizeText(req.body?.customerNotes, 400);
      const images = Array.isArray(req.body?.images) ? req.body.images : [];
      const items = Array.isArray(req.body?.items) ? req.body.items : [];

      const result = await createCustomerReturnRequest({
        serviceClient,
        userId: req.userId,
        orderId,
        type,
        reason,
        customerNotes,
        images,
        items,
      });

      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }

      return res.status(201).json({ request: result.request });
    })
  );

  // 3. Customer cancel order request (Unified Phase 11 Smart Cancellation)
  router.post(
    '/cancel-order',
    requireCustomerAuth,
    wrapAsync(async (req: AuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });
      if (!req.userId) return res.status(401).json({ error: 'Authentication required.' });

      const orderId = sanitizeText(req.body?.orderId, 64);
      const reason = sanitizeText(req.body?.reason, 160) || 'Cancelled by customer';
      const notes = sanitizeText(req.body?.notes, 400);
      const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
      const simulateShiprocketFailure =
        modeInfo.isTestMode
          ? sanitizeText(req.body?.simulateShiprocketFailure || req.headers['x-vexokart-test-simulate-sr-fail'], 160) || null
          : null;
      const simulateRefundTest =
        getRazorpayMode() === 'test' && Boolean(req.body?.simulateRefundTest);

      const result = await executeCustomerCancellation({
        serviceClient,
        userId: req.userId,
        orderId,
        reason,
        notes,
        simulateShiprocketFailure,
        simulateRefundTest,
      });

      if (!result.ok) {
        return res.status(result.status).json({
          error: result.error,
          request: result.request ?? null,
          order: result.order ?? null,
          canRetry: Boolean(result.canRetry),
          blockedDispatched: Boolean(result.blockedDispatched),
        });
      }

      return res.status(result.status).json({
        request: result.request,
        order: result.order,
        refundRecord: result.refundRecord,
        stockRestoredQty: result.stockRestoredQty,
        pendingVerification: Boolean(result.pendingVerification),
      });
    })
  );

  // 4. Customer cancel own pending return request
  router.post(
    '/:id/cancel',
    requireCustomerAuth,
    wrapAsync(async (req: AuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });
      if (!req.userId) return res.status(401).json({ error: 'Authentication required.' });

      const requestId = sanitizeText(req.params.id, 64);
      const result = await cancelCustomerReturnRequest({
        serviceClient,
        userId: req.userId,
        requestId,
      });

      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }

      return res.json({ message: result.message });
    })
  );

  // 5. Customer list own refund records
  router.get(
    '/my-refunds',
    requireCustomerAuth,
    wrapAsync(async (req: AuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });
      if (!req.userId) return res.status(401).json({ error: 'Authentication required.' });

      const { data: refunds, error } = await serviceClient
        .from('refund_records')
        .select(`
          *,
          orders (id, order_number, total_amount, payment_method, created_at)
        `)
        .eq('user_id', req.userId)
        .order('created_at', { ascending: false });

      if (error) return res.status(400).json({ error: error.message });
      return res.json({ refunds: refunds ?? [] });
    })
  );

  return router;
}

// ─────────────────────────────────────────────────────────────────────────────
// ADMIN SMART CANCELLATION MANAGEMENT ROUTER (Protected by requireAdmin)
// ─────────────────────────────────────────────────────────────────────────────

export function createAdminCancellationsRouter(): Router {
  const router = Router();
  router.use(requireAdmin);

  // 1. Get unified admin cancellation management queue + cancelled orders + audit trail
  router.get(
    '/',
    wrapAsync(async (_req: AdminAuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });
      const payload = await getAdminCancellationsPayload(serviceClient);
      return res.json(payload);
    })
  );

  // 2. Approve cancellation request (enforces pre-dispatch & Shiprocket verification)
  router.post(
    '/:id/approve',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const requestId = sanitizeText(req.params.id, 64);
      const adminNotes = sanitizeText(req.body?.adminNotes, 400);
      const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
      const simulateShiprocketFailure =
        modeInfo.isTestMode
          ? sanitizeText(req.body?.simulateShiprocketFailure, 160) || null
          : null;
      const simulateRefundTest =
        getRazorpayMode() === 'test' && Boolean(req.body?.simulateRefundTest);

      const result = await adminApproveOrRetryCancellationRequest({
        serviceClient,
        adminId: req.userId!,
        requestId,
        adminNotes,
        mode: 'approve',
        simulateShiprocketFailure,
        simulateRefundTest,
      });

      if (!result.ok) {
        return res.status(result.status).json({
          error: result.error,
          blockedDispatched: Boolean((result as any).blockedDispatched),
        });
      }

      return res.json({
        request: result.request,
        order: result.order,
        refundRecord: result.refundRecord,
        stockRestoredQty: result.stockRestoredQty,
      });
    })
  );

  // 3. Reject cancellation request with reason & notify customer
  router.post(
    '/:id/reject',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const requestId = sanitizeText(req.params.id, 64);
      const rejectionReason = sanitizeText(req.body?.rejectionReason || req.body?.reason, 300);
      const adminNotes = sanitizeText(req.body?.adminNotes, 400);

      const result = await adminRejectCancellationRequest({
        serviceClient,
        adminId: req.userId!,
        requestId,
        rejectionReason,
        adminNotes,
      });

      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }
      return res.json({ request: result.request });
    })
  );

  // 4. Retry failed/pending Shiprocket cancellation safely
  router.post(
    '/:id/retry-shiprocket',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const requestId = sanitizeText(req.params.id, 64);
      const adminNotes = sanitizeText(req.body?.adminNotes, 400);
      const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
      const simulateShiprocketFailure =
        modeInfo.isTestMode
          ? sanitizeText(req.body?.simulateShiprocketFailure, 160) || null
          : null;
      const simulateRefundTest =
        getRazorpayMode() === 'test' && Boolean(req.body?.simulateRefundTest);

      const result = await adminApproveOrRetryCancellationRequest({
        serviceClient,
        adminId: req.userId!,
        requestId,
        adminNotes,
        mode: 'retry',
        simulateShiprocketFailure,
        simulateRefundTest,
      });

      if (!result.ok) {
        return res.status(result.status).json({
          error: result.error,
          blockedDispatched: Boolean((result as any).blockedDispatched),
        });
      }

      return res.json({
        request: result.request,
        order: result.order,
        refundRecord: result.refundRecord,
        stockRestoredQty: result.stockRestoredQty,
      });
    })
  );

  // 5. Direct admin order cancel endpoint (strictly blocked if dispatched)
  router.post(
    '/orders/:id/cancel',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const orderId = sanitizeText(req.params.id, 64);
      const reason = sanitizeText(req.body?.reason, 160) || 'Cancelled by Admin prior to dispatch';
      const adminNotes = sanitizeText(req.body?.adminNotes, 400);
      const simulateRefundTest =
        getRazorpayMode() === 'test' && Boolean(req.body?.simulateRefundTest);

      const result = await adminCancelOrderDirect({
        serviceClient,
        adminId: req.userId!,
        orderId,
        reason,
        adminNotes,
        simulateRefundTest,
      });

      if (!result.ok) {
        return res.status(result.status).json({
          error: result.error,
          blockedDispatched: Boolean((result as any).blockedDispatched),
        });
      }

      return res.json({
        order: result.order,
        refundRecord: result.refundRecord,
        stockRestoredQty: result.stockRestoredQty,
      });
    })
  );

  return router;
}


// ─────────────────────────────────────────────────────────────────────────────
// ADMIN RETURNS & REFUNDS ROUTER (Protected by requireAdmin)
// ─────────────────────────────────────────────────────────────────────────────

export function createAdminReturnsRouter(): Router {
  const router = Router();
  router.use(requireAdmin);

  // 1. List all return & cancellation requests with filters and stats
  router.get(
    '/',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const statusFilter = sanitizeText(req.query.status, 40);
      const typeFilter = sanitizeText(req.query.type, 30);
      const search = sanitizeText(req.query.q, 80).toLowerCase();

      let query = serviceClient
        .from('return_requests')
        .select(`
          *,
          return_items (*),
          orders (
            id, order_number, status, payment_method, payment_status, total_amount, created_at, address_snapshot,
            payments (*)
          ),
          profiles:user_id (id, full_name, email, phone)
        `)
        .order('created_at', { ascending: false })
        .limit(100);

      if (statusFilter && statusFilter !== 'all') {
        query = query.eq('status', statusFilter);
      }
      if (typeFilter && typeFilter !== 'all') {
        query = query.eq('type', typeFilter);
      }

      const { data, error } = await query;
      if (error) return res.status(400).json({ error: error.message });

      let filtered = data ?? [];
      if (search) {
        filtered = filtered.filter((r: any) => {
          const reqNum = (r.request_number || '').toLowerCase();
          const ordNum = (r.orders?.order_number || '').toLowerCase();
          const custName = (r.profiles?.full_name || '').toLowerCase();
          const custEmail = (r.profiles?.email || '').toLowerCase();
          return (
            reqNum.includes(search) ||
            ordNum.includes(search) ||
            custName.includes(search) ||
            custEmail.includes(search)
          );
        });
      }

      // Calculate stats
      const { data: allReqs } = await serviceClient
        .from('return_requests')
        .select('id, type, status, requested_refund_amount, approved_refund_amount');

      const { data: allRefunds } = await serviceClient
        .from('refund_records')
        .select('amount')
        .eq('status', 'completed');

      const totalRefundedAmount = (allRefunds ?? []).reduce(
        (acc: number, r: any) => acc + Number(r.amount || 0),
        0
      );

      const stats = {
        totalRequests: (allReqs ?? []).length,
        pendingApprovals: (allReqs ?? []).filter((r: any) => r.status === 'requested').length,
        activeReturns: (allReqs ?? []).filter(
          (r: any) => r.type === 'return' && ['approved', 'pickup_scheduled', 'picked_up', 'received'].includes(r.status)
        ).length,
        activeReplacements: (allReqs ?? []).filter(
          (r: any) => r.type === 'replacement' && ['approved', 'pickup_scheduled', 'picked_up', 'received'].includes(r.status)
        ).length,
        pendingCancellations: (allReqs ?? []).filter(
          (r: any) => r.type === 'cancellation' && r.status === 'requested'
        ).length,
        totalRefundedAmount,
      };

      return res.json({
        requests: filtered.map((r: any) => {
          const hydrated = hydrateCancellationRequestRow(r);
          return {
            ...hydrated,
            order: hydrated.orders,
            user_name: hydrated.profiles?.full_name || 'Customer',
            user_email: hydrated.profiles?.email || null,
          };
        }),
        stats,
      });
    })
  );

  // 2. Update request status (approve, reject, schedule pickup, mark received, complete)
  router.post(
    '/:id/status',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const requestId = sanitizeText(req.params.id, 64);
      const status = sanitizeText(req.body?.status, 30) as ReturnRequestStatus;
      const rejectionReason = sanitizeText(req.body?.rejectionReason, 300);
      const adminNotes = sanitizeText(req.body?.adminNotes, 500);
      const inspectionNotes = sanitizeText(req.body?.inspectionNotes, 500);
      const pickupDetails = req.body?.pickupDetails && typeof req.body.pickupDetails === 'object' ? req.body.pickupDetails : undefined;
      const restockItemIds = Array.isArray(req.body?.restockItemIds) ? req.body.restockItemIds : undefined;

      const validStatuses: ReturnRequestStatus[] = [
        'approved',
        'rejected',
        'pickup_scheduled',
        'picked_up',
        'received',
        'completed',
        'cancelled',
      ];
      if (!validStatuses.includes(status)) {
        return res.status(400).json({ error: `Invalid status "${status}".` });
      }

      const result = await adminUpdateReturnRequestStatus({
        serviceClient,
        adminId: req.userId!,
        requestId,
        status,
        rejectionReason,
        adminNotes,
        inspectionNotes,
        pickupDetails,
        restockItemIds,
      });

      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }

      return res.json({ request: result.request });
    })
  );

  // 3. Create replacement order for a replacement request
  router.post(
    '/:id/create-replacement',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const requestId = sanitizeText(req.params.id, 64);
      const result = await adminCreateReplacementOrder({
        serviceClient,
        adminId: req.userId!,
        requestId,
      });

      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }

      return res.json({ replacementOrder: result.replacementOrder });
    })
  );

  // 4. Process online Razorpay refund or record manual COD refund
  router.post(
    '/refunds/process',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const orderId = sanitizeText(req.body?.orderId, 64);
      const returnRequestId = sanitizeText(req.body?.returnRequestId, 64) || null;
      const amountRupees = Number(req.body?.amountRupees || 0);
      const refundGateway = sanitizeText(req.body?.refundGateway, 20) as 'razorpay' | 'cod_manual';
      const providerReference = sanitizeText(req.body?.providerReference, 80);
      const notes = sanitizeText(req.body?.notes, 400);

      if (!['razorpay', 'cod_manual'].includes(refundGateway)) {
        return res.status(400).json({ error: 'Select either Razorpay or COD Manual as the refund gateway.' });
      }

      const result = await adminProcessRefund({
        serviceClient,
        adminId: req.userId!,
        orderId,
        returnRequestId,
        amountRupees,
        refundGateway,
        providerReference,
        notes,
      });

      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }

      return res.json({ refundRecord: result.refundRecord, order: result.order });
    })
  );

  // 5. List all refund records with filters
  router.get(
    '/refunds',
    wrapAsync(async (_req: AdminAuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const { data: refunds, error } = await serviceClient
        .from('refund_records')
        .select(`
          *,
          orders (id, order_number, total_amount, payment_method, payment_status, created_at),
          profiles:user_id (id, full_name, email)
        `)
        .order('created_at', { ascending: false })
        .limit(100);

      if (error) return res.status(400).json({ error: error.message });

      const totalAmount = (refunds ?? []).reduce(
        (acc: number, r: any) => acc + (r.status === 'completed' ? Number(r.amount || 0) : 0),
        0
      );

      return res.json({
        refunds: (refunds ?? []).map((r: any) => ({
          ...r,
          order_number: r.orders?.order_number,
          customer_name: r.profiles?.full_name || 'Customer',
        })),
        totalAmount,
      });
    })
  );

  // 6. Return Policy Config endpoints
  router.get(
    '/policy',
    wrapAsync(async (_req: AdminAuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });
      const policy = await getReturnPolicy(serviceClient);
      return res.json({ policy });
    })
  );

  router.patch(
    '/policy',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const policy = await updateReturnPolicy(serviceClient, req.body || {});
      return res.json({ policy });
    })
  );

  return router;
}
