import net from 'net';
import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import { createServiceSupabaseClient } from './supabaseClient.js';
import { sanitizeText } from './security.js';
import type {
  GstInvoiceLineItem,
  GstInvoiceRecord,
  GstRegisteredAddress,
  GstSellerConfig,
  GstSupplyType,
} from '../types/vexokart.js';

const IN_FLIGHT_INVOICE_LOCKS = new Map<string, Promise<EnsureInvoiceResult>>();

export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export interface GstStateEntry {
  code: string;
  name: string;
  aliases: string[];
}

export const INDIAN_GST_STATES: GstStateEntry[] = [
  { code: '01', name: 'Jammu and Kashmir', aliases: ['jammu & kashmir', 'j&k', 'jk'] },
  { code: '02', name: 'Himachal Pradesh', aliases: ['hp'] },
  { code: '03', name: 'Punjab', aliases: ['pb'] },
  { code: '04', name: 'Chandigarh', aliases: ['ch'] },
  { code: '05', name: 'Uttarakhand', aliases: ['uttaranchal', 'uk', 'ua'] },
  { code: '06', name: 'Haryana', aliases: ['hr'] },
  { code: '07', name: 'Delhi', aliases: ['new delhi', 'nct of delhi', 'dl'] },
  { code: '08', name: 'Rajasthan', aliases: ['rj'] },
  { code: '09', name: 'Uttar Pradesh', aliases: ['up'] },
  { code: '10', name: 'Bihar', aliases: ['br'] },
  { code: '11', name: 'Sikkim', aliases: ['sk'] },
  { code: '12', name: 'Arunachal Pradesh', aliases: ['ar'] },
  { code: '13', name: 'Nagaland', aliases: ['nl'] },
  { code: '14', name: 'Manipur', aliases: ['mn'] },
  { code: '15', name: 'Mizoram', aliases: ['mz'] },
  { code: '16', name: 'Tripura', aliases: ['tr'] },
  { code: '17', name: 'Meghalaya', aliases: ['ml'] },
  { code: '18', name: 'Assam', aliases: ['as'] },
  { code: '19', name: 'West Bengal', aliases: ['wb'] },
  { code: '20', name: 'Jharkhand', aliases: ['jh'] },
  { code: '21', name: 'Odisha', aliases: ['orissa', 'od', 'or'] },
  { code: '22', name: 'Chhattisgarh', aliases: ['chattisgarh', 'cg'] },
  { code: '23', name: 'Madhya Pradesh', aliases: ['mp'] },
  { code: '24', name: 'Gujarat', aliases: ['gj'] },
  {
    code: '26',
    name: 'Dadra and Nagar Haveli and Daman and Diu',
    aliases: ['dadra and nagar haveli', 'daman and diu', 'dnhdd', 'dd', 'dn'],
  },
  { code: '27', name: 'Maharashtra', aliases: ['mh'] },
  { code: '29', name: 'Karnataka', aliases: ['ka'] },
  { code: '30', name: 'Goa', aliases: ['ga'] },
  { code: '31', name: 'Lakshadweep', aliases: ['ld'] },
  { code: '32', name: 'Kerala', aliases: ['kl'] },
  { code: '33', name: 'Tamil Nadu', aliases: ['tn', 'tamilnadu'] },
  { code: '34', name: 'Puducherry', aliases: ['pondicherry', 'py'] },
  { code: '35', name: 'Andaman and Nicobar Islands', aliases: ['andaman and nicobar', 'an'] },
  { code: '36', name: 'Telangana', aliases: ['ts', 'tg'] },
  { code: '37', name: 'Andhra Pradesh', aliases: ['ap'] },
  { code: '38', name: 'Ladakh', aliases: ['la'] },
];

export function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function validateGstinFormat(raw?: string | null): { valid: boolean; normalized: string; stateCode: string | null } {
  const normalized = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
  if (!GSTIN_REGEX.test(normalized)) {
    return { valid: false, normalized, stateCode: null };
  }
  const code = normalized.slice(0, 2);
  const matchedState = INDIAN_GST_STATES.find((s) => s.code === code);
  return {
    valid: Boolean(matchedState),
    normalized,
    stateCode: matchedState ? code : null,
  };
}

export function resolveIndianGstState(
  stateName?: string | null,
  explicitCode?: string | null,
  pincode?: string | null
): { stateName: string; stateCode: string } {
  const cleanCode = String(explicitCode || '').trim().padStart(2, '0');
  if (cleanCode && /^\d{2}$/.test(cleanCode)) {
    const byCode = INDIAN_GST_STATES.find((s) => s.code === cleanCode);
    if (byCode) {
      return { stateName: byCode.name, stateCode: byCode.code };
    }
  }

  const norm = String(stateName || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  if (norm) {
    const exact = INDIAN_GST_STATES.find(
      (s) => s.name.toLowerCase() === norm || s.aliases.includes(norm)
    );
    if (exact) return { stateName: exact.name, stateCode: exact.code };

    const partial = INDIAN_GST_STATES.find(
      (s) =>
        norm.includes(s.name.toLowerCase()) ||
        s.name.toLowerCase().includes(norm)
    );
    if (partial) return { stateName: partial.name, stateCode: partial.code };
  }

  // Postal PIN fallback for major regions if state text was abbreviated
  const pin = String(pincode || '').trim();
  if (/^[1-9]\d{5}$/.test(pin)) {
    const p2 = Number(pin.slice(0, 2));
    if (pin.startsWith('11')) return { stateName: 'Delhi', stateCode: '07' };
    if (p2 >= 12 && p2 <= 13) return { stateName: 'Haryana', stateCode: '06' };
    if (p2 >= 14 && p2 <= 16) return { stateName: 'Punjab', stateCode: '03' };
    if (p2 === 17) return { stateName: 'Himachal Pradesh', stateCode: '02' };
    if (p2 >= 18 && p2 <= 19) return { stateName: 'Jammu and Kashmir', stateCode: '01' };
    if (p2 >= 20 && p2 <= 28) return { stateName: 'Uttar Pradesh', stateCode: '09' };
    if (p2 >= 30 && p2 <= 34) return { stateName: 'Rajasthan', stateCode: '08' };
    if (p2 >= 36 && p2 <= 39) return { stateName: 'Gujarat', stateCode: '24' };
    if (p2 >= 40 && p2 <= 44) return { stateName: 'Maharashtra', stateCode: '27' };
    if (p2 >= 45 && p2 <= 48) return { stateName: 'Madhya Pradesh', stateCode: '23' };
    if (p2 === 49) return { stateName: 'Chhattisgarh', stateCode: '22' };
    if (p2 === 50) return { stateName: 'Telangana', stateCode: '36' };
    if (p2 >= 51 && p2 <= 53) return { stateName: 'Andhra Pradesh', stateCode: '37' };
    if (p2 >= 56 && p2 <= 59) return { stateName: 'Karnataka', stateCode: '29' };
    if (p2 >= 60 && p2 <= 64) return { stateName: 'Tamil Nadu', stateCode: '33' };
    if (p2 >= 67 && p2 <= 69) return { stateName: 'Kerala', stateCode: '32' };
    if (p2 >= 70 && p2 <= 74) return { stateName: 'West Bengal', stateCode: '19' };
    if (p2 >= 75 && p2 <= 77) return { stateName: 'Odisha', stateCode: '21' };
    if (p2 === 78) return { stateName: 'Assam', stateCode: '18' };
    if (p2 >= 80 && p2 <= 85) return { stateName: 'Bihar', stateCode: '10' };
  }

  return {
    stateName: sanitizeText(stateName, 60) || 'Unknown State',
    stateCode: '',
  };
}

export function getIndianFinancialYear(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = date.getMonth() + 1; // 1..12
  if (month >= 4) {
    return `${year}-${String((year + 1) % 100).padStart(2, '0')}`;
  }
  return `${year - 1}-${String(year % 100).padStart(2, '0')}`;
}

export function formatInvoiceNumber(prefix: string, fy: string, seq: number, sep = '/'): string {
  const cleanPrefix = (prefix || 'VK').toUpperCase().replace(/[^A-Z0-9-]/g, '') || 'VK';
  const cleanSep = sep === '-' ? '-' : '/';
  return `${cleanPrefix}${cleanSep}${fy}${cleanSep}${String(seq).padStart(4, '0')}`;
}

export function validateSellerGstConfig(rawSettings: any): GstSellerConfig {
  const pickup = (rawSettings?.pickup_address && typeof rawSettings.pickup_address === 'object'
    ? rawSettings.pickup_address
    : {}) as Record<string, any>;
  const reg = (rawSettings?.registered_address && typeof rawSettings.registered_address === 'object'
    ? rawSettings.registered_address
    : {}) as Record<string, any>;

  const storeName = sanitizeText(rawSettings?.store_name, 80) || 'VexoKart';
  const legalName = sanitizeText(rawSettings?.legal_business_name, 140);
  const gstinCheck = validateGstinFormat(rawSettings?.gstin);

  const addressLine1 = sanitizeText(reg.address_line1 || pickup.address_line1, 200);
  const addressLine2 = sanitizeText(reg.address_line2 || pickup.address_line2, 200);
  const city = sanitizeText(reg.city || pickup.city, 80);
  const pincode = sanitizeText(reg.pincode || pickup.pincode, 10);
  const rawState = sanitizeText(rawSettings?.seller_state || reg.state || pickup.state, 60);
  const rawStateCode = sanitizeText(rawSettings?.seller_state_code || reg.state_code, 4);

  const resolvedState = resolveIndianGstState(rawState, rawStateCode, pincode);
  const prefix = sanitizeText(rawSettings?.invoice_prefix, 10).toUpperCase().replace(/[^A-Z0-9-]/g, '') || 'VK';
  const sep = rawSettings?.invoice_fy_separator === '-' ? '-' : '/';

  const errors: string[] = [];
  if (!legalName || legalName.length < 3) {
    errors.push('Legal Business Name is required in GST Configuration.');
  }
  if (!gstinCheck.valid) {
    errors.push('Valid 15-character GSTIN is required (format: 27ABCDE1234F1Z5).');
  }
  if (!addressLine1 || !city || !/^[1-9][0-9]{5}$/.test(pincode)) {
    errors.push('Complete registered business address (street, city, 6-digit pincode) is required.');
  }
  if (!resolvedState.stateCode) {
    errors.push('Valid Seller GST State & 2-digit State Code are required.');
  }
  if (gstinCheck.valid && gstinCheck.stateCode && resolvedState.stateCode && gstinCheck.stateCode !== resolvedState.stateCode) {
    errors.push(
      `GSTIN state prefix (${gstinCheck.stateCode}) does not match selected Seller State Code (${resolvedState.stateCode}).`
    );
  }

  return {
    store_name: storeName,
    legal_business_name: legalName,
    gstin: gstinCheck.normalized,
    registered_address: {
      address_line1: addressLine1,
      address_line2: addressLine2 || null,
      city,
      state: resolvedState.stateName,
      state_code: resolvedState.stateCode,
      pincode,
    },
    seller_state: resolvedState.stateName,
    seller_state_code: resolvedState.stateCode,
    invoice_prefix: prefix,
    invoice_fy_separator: sep,
    logo_url: rawSettings?.logo_url || null,
    support_phone: rawSettings?.support_phone || null,
    support_email: rawSettings?.support_email || null,
    is_gst_valid: errors.length === 0,
    validation_errors: errors,
  };
}

export async function getGstSellerConfig(
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>
): Promise<GstSellerConfig> {
  const { data } = await serviceClient
    .from('store_settings')
    .select('*')
    .limit(1)
    .maybeSingle();
  return validateSellerGstConfig(data || {});
}

export function computeGstBreakdown(params: {
  order: any;
  sellerConfig: GstSellerConfig;
  productMap: Map<string, { hsn_code?: string | null; description?: string | null; gst_rate?: number | null }>;
}): {
  supplyType: GstSupplyType;
  placeOfSupply: string;
  placeOfSupplyCode: string;
  buyerStateName: string;
  buyerStateCode: string;
  lineItems: GstInvoiceLineItem[];
  taxableSubtotal: number;
  discountAmount: number;
  shippingTaxable: number;
  shippingGstRate: number;
  shippingCgst: number;
  shippingSgst: number;
  shippingIgst: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  totalTax: number;
  roundOff: number;
  grandTotal: number;
  warnings: string[];
} {
  const { order, sellerConfig, productMap } = params;
  const addr = order.address_snapshot || {};
  const buyerState = resolveIndianGstState(addr.state, addr.state_code, addr.pincode);
  const sellerStateCode = sellerConfig.seller_state_code;

  const isIntraState = Boolean(
    sellerStateCode && buyerState.stateCode && sellerStateCode === buyerState.stateCode
  );
  const supplyType: GstSupplyType = isIntraState ? 'intra_state' : 'inter_state';

  const rawItems = Array.isArray(order.order_items) ? order.order_items : [];
  const warnings: string[] = [];

  const grossSubtotal = roundMoney(
    rawItems.reduce(
      (sum: number, item: any) => sum + roundMoney(Number(item.unit_price || 0) * Number(item.quantity || 1)),
      0
    )
  );
  const orderDiscount = Math.min(
    grossSubtotal,
    Math.max(0, roundMoney(Number(order.discount_amount || 0)))
  );

  let allocatedDiscount = 0;
  let maxItemGstRate = 0;
  const lineItems: GstInvoiceLineItem[] = [];

  let taxableSubtotal = 0;
  let itemsCgst = 0;
  let itemsSgst = 0;
  let itemsIgst = 0;

  rawItems.forEach((item: any, idx: number) => {
    const prodMeta = productMap.get(item.product_id) || {};
    const qty = Math.max(1, Number(item.quantity || 1));
    const unitPrice = roundMoney(Number(item.unit_price || 0));
    const grossAmount = roundMoney(unitPrice * qty);

    let discountShare = 0;
    if (orderDiscount > 0 && grossSubtotal > 0) {
      if (idx === rawItems.length - 1) {
        discountShare = roundMoney(Math.max(0, orderDiscount - allocatedDiscount));
      } else {
        discountShare = roundMoney((grossAmount / grossSubtotal) * orderDiscount);
        allocatedDiscount = roundMoney(allocatedDiscount + discountShare);
      }
    }

    const netAmount = roundMoney(Math.max(0, grossAmount - discountShare));
    const gstRate = Math.max(
      0,
      Math.min(28, Number(item.gst_rate ?? prodMeta.gst_rate ?? 0))
    );
    if (gstRate > maxItemGstRate) maxItemGstRate = gstRate;

    const hsnCode = sanitizeText(item.hsn_code || prodMeta.hsn_code, 20) || null;
    if (!hsnCode) {
      warnings.push(`Missing HSN code on SKU ${item.sku || item.product_name}.`);
    }

    const taxableValue =
      gstRate > 0 ? roundMoney((netAmount * 100) / (100 + gstRate)) : netAmount;
    const itemTotalTax = roundMoney(netAmount - taxableValue);

    let cgstRate = 0;
    let cgstAmount = 0;
    let sgstRate = 0;
    let sgstAmount = 0;
    let igstRate = 0;
    let igstAmount = 0;

    if (isIntraState) {
      cgstRate = roundMoney(gstRate / 2);
      sgstRate = roundMoney(gstRate / 2);
      cgstAmount = roundMoney(itemTotalTax / 2);
      sgstAmount = roundMoney(itemTotalTax - cgstAmount);
    } else {
      igstRate = gstRate;
      igstAmount = itemTotalTax;
    }

    taxableSubtotal = roundMoney(taxableSubtotal + taxableValue);
    itemsCgst = roundMoney(itemsCgst + cgstAmount);
    itemsSgst = roundMoney(itemsSgst + sgstAmount);
    itemsIgst = roundMoney(itemsIgst + igstAmount);

    const rawDesc = sanitizeText(prodMeta.description, 120);
    lineItems.push({
      order_item_id: item.id,
      product_id: item.product_id,
      sku: item.sku,
      product_name: item.product_name,
      description: rawDesc || null,
      hsn_code: hsnCode,
      quantity: qty,
      unit_price: unitPrice,
      gross_amount: grossAmount,
      discount_share: discountShare,
      net_amount: netAmount,
      taxable_value: taxableValue,
      gst_rate: gstRate,
      cgst_rate: cgstRate,
      cgst_amount: cgstAmount,
      sgst_rate: sgstRate,
      sgst_amount: sgstAmount,
      igst_rate: igstRate,
      igst_amount: igstAmount,
      total_tax: itemTotalTax,
      line_total: netAmount,
    });
  });

  // Delivery / Shipping Fee GST treatment (Composite Supply: principal/highest goods rate)
  const deliveryFee = Math.max(0, roundMoney(Number(order.delivery_fee || 0)));
  const shippingGstRate = deliveryFee > 0 ? maxItemGstRate : 0;
  const shippingTaxable =
    deliveryFee > 0 && shippingGstRate > 0
      ? roundMoney((deliveryFee * 100) / (100 + shippingGstRate))
      : deliveryFee;
  const shippingTax = roundMoney(deliveryFee - shippingTaxable);

  let shippingCgst = 0;
  let shippingSgst = 0;
  let shippingIgst = 0;
  if (isIntraState) {
    shippingCgst = roundMoney(shippingTax / 2);
    shippingSgst = roundMoney(shippingTax - shippingCgst);
  } else {
    shippingIgst = shippingTax;
  }

  const cgstTotal = roundMoney(itemsCgst + shippingCgst);
  const sgstTotal = roundMoney(itemsSgst + shippingSgst);
  const igstTotal = roundMoney(itemsIgst + shippingIgst);
  const totalTax = roundMoney(cgstTotal + sgstTotal + igstTotal);
  const computedGrand = roundMoney(taxableSubtotal + shippingTaxable + totalTax);
  const grandTotal = roundMoney(Number(order.total_amount || computedGrand));
  const roundOff = roundMoney(grandTotal - computedGrand);

  return {
    supplyType,
    placeOfSupply: buyerState.stateCode
      ? `${buyerState.stateName} (${buyerState.stateCode})`
      : buyerState.stateName,
    placeOfSupplyCode: buyerState.stateCode || '00',
    buyerStateName: buyerState.stateName,
    buyerStateCode: buyerState.stateCode || '00',
    lineItems,
    taxableSubtotal,
    discountAmount: orderDiscount,
    shippingTaxable,
    shippingGstRate,
    shippingCgst,
    shippingSgst,
    shippingIgst,
    cgstTotal,
    sgstTotal,
    igstTotal,
    totalTax,
    roundOff,
    grandTotal,
    warnings,
  };
}

export interface EnsureInvoiceResult {
  ok: boolean;
  statusCode: number;
  invoice?: GstInvoiceRecord;
  alreadyExisted?: boolean;
  pendingConfig?: boolean;
  error?: string;
  configErrors?: string[];
}

export async function ensureGstInvoiceForOrder(params: {
  orderId: string;
  triggerEvent: 'razorpay_verified' | 'cod_dispatch' | 'admin_manual';
  allowPendingPlaceholder?: boolean;
}): Promise<EnsureInvoiceResult> {
  const existingLock = IN_FLIGHT_INVOICE_LOCKS.get(params.orderId);
  if (existingLock) return existingLock;

  const run = (async (): Promise<EnsureInvoiceResult> => {
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) {
      return { ok: false, statusCode: 503, error: 'Supabase unavailable.' };
    }

    const { data: order } = await serviceClient
      .from('orders')
      .select('*, order_items (*), payments (*), shipments (*)')
      .eq('id', params.orderId)
      .maybeSingle();

    if (!order) {
      return { ok: false, statusCode: 404, error: 'Order not found.' };
    }

    if (order.status === 'cancelled') {
      return { ok: false, statusCode: 400, error: 'Cannot issue a tax invoice for a cancelled order.' };
    }

    // Rule 2: Prepaid orders require server-verified payment before generating a GST invoice
    if (order.payment_method === 'razorpay') {
      const hasCaptured = (order.payments ?? []).some((p: any) => p.status === 'captured');
      if (order.payment_status !== 'paid' && !hasCaptured) {
        return {
          ok: false,
          statusCode: 402,
          error: 'Online payment is not verified/captured yet. Tax invoice cannot be issued for unpaid or failed online orders.',
        };
      }
    }

    // Rule 3: COD orders — keep payment status separate, generate GST invoice at/before dispatch
    if (order.payment_method === 'cod' && params.triggerEvent === 'admin_manual') {
      if (order.status === 'new') {
        return {
          ok: false,
          statusCode: 400,
          error: 'Confirm the COD order into Ready to Ship / Dispatch before generating its GST dispatch invoice.',
        };
      }
    }

    // Check for existing invoice row on this order
    const { data: existingInv, error: invCheckErr } = await serviceClient
      .from('gst_invoices')
      .select('*')
      .eq('order_id', order.id)
      .eq('invoice_type', 'tax_invoice')
      .maybeSingle();

    if (invCheckErr) {
      return {
        ok: false,
        statusCode: 503,
        error:
          'GST invoices table is not initialized yet. Run SQL migration 007_gst_invoices_phase6.sql in Supabase SQL Editor.',
      };
    }

    if (existingInv && existingInv.invoice_status !== 'pending_gst_config') {
      return {
        ok: true,
        statusCode: 200,
        invoice: enrichInvoiceAccess(existingInv, order),
        alreadyExisted: true,
      };
    }

    const sellerConfig = await getGstSellerConfig(serviceClient);
    const productIds = (order.order_items ?? []).map((i: any) => i.product_id).filter(Boolean);
    const { data: prodRows } = productIds.length
      ? await serviceClient
          .from('products')
          .select('id, hsn_code, description, gst_rate')
          .in('id', productIds)
      : { data: [] };

    const productMap = new Map<string, any>();
    for (const p of prodRows ?? []) {
      productMap.set(p.id, p);
    }

    const calc = computeGstBreakdown({ order, sellerConfig, productMap });
    const addr = order.address_snapshot || {};
    const formattedAddress = [
      addr.address_line1,
      addr.address_line2,
      addr.landmark ? `Landmark: ${addr.landmark}` : '',
      `${addr.city}, ${calc.buyerStateName} - ${addr.pincode}`,
    ]
      .filter(Boolean)
      .join(', ');

    const capturedPayment = (order.payments ?? []).find(
      (p: any) => p.status === 'captured' || p.status === 'cod_collected'
    );

    const fy = getIndianFinancialYear(new Date());

    // Rule 7: Never invent GSTIN or seller details if GST config is missing/invalid
    if (!sellerConfig.is_gst_valid) {
      if (!params.allowPendingPlaceholder) {
        return {
          ok: false,
          statusCode: 400,
          pendingConfig: true,
          configErrors: sellerConfig.validation_errors,
          error: `GST Configuration Incomplete: ${sellerConfig.validation_errors[0] || 'Configure legal business name, valid GSTIN, registered address, and state code in GST & Invoice Management.'}`,
        };
      }

      const pendingPayload = {
        order_id: order.id,
        user_id: order.user_id,
        invoice_number: existingInv?.invoice_number || `PEND-${order.order_number}`,
        financial_year: fy,
        sequence_number: 0,
        invoice_date: new Date().toISOString(),
        invoice_type: 'tax_invoice',
        invoice_status: 'pending_gst_config',
        supply_type: calc.supplyType,
        place_of_supply: calc.placeOfSupply,
        place_of_supply_code: calc.placeOfSupplyCode,
        seller_snapshot: {
          store_name: sellerConfig.store_name,
          legal_business_name: sellerConfig.legal_business_name,
          gstin: sellerConfig.gstin,
          registered_address: sellerConfig.registered_address,
          seller_state: sellerConfig.seller_state,
          seller_state_code: sellerConfig.seller_state_code,
          logo_url: sellerConfig.logo_url,
          support_phone: sellerConfig.support_phone,
          support_email: sellerConfig.support_email,
        },
        buyer_snapshot: {
          full_name: addr.full_name || 'Customer',
          phone: addr.phone || '',
          billing_address: formattedAddress,
          delivery_address: formattedAddress,
          city: addr.city || '',
          state: calc.buyerStateName,
          state_code: calc.buyerStateCode,
          pincode: String(addr.pincode || ''),
        },
        line_items: calc.lineItems,
        taxable_subtotal: calc.taxableSubtotal,
        discount_amount: calc.discountAmount,
        shipping_taxable: calc.shippingTaxable,
        shipping_gst_rate: calc.shippingGstRate,
        shipping_cgst: calc.shippingCgst,
        shipping_sgst: calc.shippingSgst,
        shipping_igst: calc.shippingIgst,
        cgst_total: calc.cgstTotal,
        sgst_total: calc.sgstTotal,
        igst_total: calc.igstTotal,
        total_tax: calc.totalTax,
        round_off: calc.roundOff,
        grand_total: calc.grandTotal,
        payment_method: order.payment_method,
        payment_status_at_issue: order.payment_status,
        transaction_id: capturedPayment?.provider_payment_id || null,
        trigger_event: params.triggerEvent,
        warnings: [...sellerConfig.validation_errors, ...calc.warnings],
      };

      const { data: savedPending } = existingInv
        ? await serviceClient
            .from('gst_invoices')
            .update(pendingPayload)
            .eq('id', existingInv.id)
            .select('*')
            .single()
        : await serviceClient
            .from('gst_invoices')
            .insert(pendingPayload)
            .select('*')
            .single();

      return {
        ok: false,
        statusCode: 400,
        pendingConfig: true,
        invoice: savedPending ? enrichInvoiceAccess(savedPending, order) : undefined,
        configErrors: sellerConfig.validation_errors,
        error: `GST Configuration Incomplete: ${sellerConfig.validation_errors[0]}`,
      };
    }

    // Allocate strict atomic financial-year sequence number
    let seqNumber = 0;
    const { data: rpcSeq, error: rpcErr } = await serviceClient.rpc(
      'allocate_gst_invoice_sequence',
      { p_fy: fy }
    );
    if (!rpcErr && Number.isFinite(Number(rpcSeq)) && Number(rpcSeq) > 0) {
      seqNumber = Number(rpcSeq);
    } else {
      const { data: maxRow } = await serviceClient
        .from('gst_invoices')
        .select('sequence_number')
        .eq('financial_year', fy)
        .neq('invoice_status', 'pending_gst_config')
        .order('sequence_number', { ascending: false })
        .limit(1)
        .maybeSingle();
      seqNumber = Number(maxRow?.sequence_number || 0) + 1;
    }

    const invoiceNumber = formatInvoiceNumber(
      sellerConfig.invoice_prefix,
      fy,
      seqNumber,
      sellerConfig.invoice_fy_separator
    );
    const nowIso = new Date().toISOString();

    const invoicePayload = {
      order_id: order.id,
      user_id: order.user_id,
      invoice_number: invoiceNumber,
      financial_year: fy,
      sequence_number: seqNumber,
      invoice_date: nowIso,
      invoice_type: 'tax_invoice',
      invoice_status: 'issued',
      supply_type: calc.supplyType,
      place_of_supply: calc.placeOfSupply,
      place_of_supply_code: calc.placeOfSupplyCode,
      seller_snapshot: {
        store_name: sellerConfig.store_name,
        legal_business_name: sellerConfig.legal_business_name,
        gstin: sellerConfig.gstin,
        registered_address: sellerConfig.registered_address,
        seller_state: sellerConfig.seller_state,
        seller_state_code: sellerConfig.seller_state_code,
        logo_url: sellerConfig.logo_url,
        support_phone: sellerConfig.support_phone,
        support_email: sellerConfig.support_email,
      },
      buyer_snapshot: {
        full_name: addr.full_name || 'Customer',
        phone: addr.phone || '',
        billing_address: formattedAddress,
        delivery_address: formattedAddress,
        city: addr.city || '',
        state: calc.buyerStateName,
        state_code: calc.buyerStateCode,
        pincode: String(addr.pincode || ''),
      },
      line_items: calc.lineItems,
      taxable_subtotal: calc.taxableSubtotal,
      discount_amount: calc.discountAmount,
      shipping_taxable: calc.shippingTaxable,
      shipping_gst_rate: calc.shippingGstRate,
      shipping_cgst: calc.shippingCgst,
      shipping_sgst: calc.shippingSgst,
      shipping_igst: calc.shippingIgst,
      cgst_total: calc.cgstTotal,
      sgst_total: calc.sgstTotal,
      igst_total: calc.igstTotal,
      total_tax: calc.totalTax,
      round_off: calc.roundOff,
      grand_total: calc.grandTotal,
      payment_method: order.payment_method,
      payment_status_at_issue: order.payment_status,
      transaction_id: capturedPayment?.provider_payment_id || null,
      trigger_event: params.triggerEvent,
      warnings: calc.warnings,
    };

    const { data: savedInvoice, error: saveErr } = existingInv
      ? await serviceClient
          .from('gst_invoices')
          .update(invoicePayload)
          .eq('id', existingInv.id)
          .eq('invoice_status', 'pending_gst_config')
          .select('*')
          .single()
      : await serviceClient
          .from('gst_invoices')
          .insert(invoicePayload)
          .select('*')
          .single();

    if (saveErr || !savedInvoice) {
      // Handle rare concurrent unique index collision gracefully by returning existing issued invoice
      const { data: concurrentInv } = await serviceClient
        .from('gst_invoices')
        .select('*')
        .eq('order_id', order.id)
        .eq('invoice_type', 'tax_invoice')
        .maybeSingle();
      if (concurrentInv && concurrentInv.invoice_status !== 'pending_gst_config') {
        return {
          ok: true,
          statusCode: 200,
          invoice: enrichInvoiceAccess(concurrentInv, order),
          alreadyExisted: true,
        };
      }
      return { ok: false, statusCode: 500, error: saveErr?.message || 'Failed to save GST invoice.' };
    }

    return {
      ok: true,
      statusCode: 201,
      invoice: enrichInvoiceAccess(savedInvoice, order),
    };
  })();

  IN_FLIGHT_INVOICE_LOCKS.set(params.orderId, run);
  try {
    return await run;
  } finally {
    IN_FLIGHT_INVOICE_LOCKS.delete(params.orderId);
  }
}

export function isInvoiceDownloadableForCustomer(invoice: any, order: any): boolean {
  if (!invoice || !order) return false;
  if (invoice.invoice_status === 'pending_gst_config') return false;
  if (invoice.payment_method === 'razorpay') {
    return (
      order.payment_status === 'paid' ||
      order.payment_status === 'refunded' ||
      order.payment_status === 'partially_refunded'
    );
  }
  // COD order: customer can download GST invoice PDF after successful delivery
  return order.status === 'delivered';
}

export function enrichInvoiceAccess(invoice: any, order?: any): GstInvoiceRecord {
  const ord = order || invoice.orders || null;
  const downloadable = ord ? isInvoiceDownloadableForCustomer(invoice, ord) : false;
  return {
    ...invoice,
    taxable_subtotal: Number(invoice.taxable_subtotal || 0),
    discount_amount: Number(invoice.discount_amount || 0),
    shipping_taxable: Number(invoice.shipping_taxable || 0),
    shipping_gst_rate: Number(invoice.shipping_gst_rate || 0),
    shipping_cgst: Number(invoice.shipping_cgst || 0),
    shipping_sgst: Number(invoice.shipping_sgst || 0),
    shipping_igst: Number(invoice.shipping_igst || 0),
    cgst_total: Number(invoice.cgst_total || 0),
    sgst_total: Number(invoice.sgst_total || 0),
    igst_total: Number(invoice.igst_total || 0),
    total_tax: Number(invoice.total_tax || 0),
    round_off: Number(invoice.round_off || 0),
    grand_total: Number(invoice.grand_total || 0),
    order_number: ord?.order_number ?? invoice.order_number,
    order_status: ord?.status ?? invoice.order_status,
    current_payment_status: ord?.payment_status ?? invoice.current_payment_status,
    customer_downloadable: downloadable,
  };
}

export async function fetchGstInvoiceForOrder(
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>,
  orderId: string
): Promise<any | null> {
  try {
    const { data, error } = await serviceClient
      .from('gst_invoices')
      .select('*')
      .eq('order_id', orderId)
      .eq('invoice_type', 'tax_invoice')
      .maybeSingle();
    if (error || !data) return null;
    return data;
  } catch {
    return null;
  }
}

export async function attachGstInvoicesToOrders<T extends Record<string, any>>(
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>> | null,
  orders: T[],
  options?: { customerView?: boolean }
): Promise<T[]> {
  if (!serviceClient || !Array.isArray(orders) || orders.length === 0) return orders;
  try {
    const orderIds = orders.map((o) => o.id).filter(Boolean);
    if (orderIds.length === 0) return orders;

    const { data, error } = await serviceClient
      .from('gst_invoices')
      .select('*')
      .in('order_id', orderIds)
      .eq('invoice_type', 'tax_invoice');

    if (error || !data) return orders;

    const byOrderId = new Map<string, any>(data.map((inv: any) => [inv.order_id, inv]));
    return orders.map((order) => {
      const inv = byOrderId.get(order.id);
      if (!inv) return { ...order, gst_invoice: null };
      if (options?.customerView && !isInvoiceDownloadableForCustomer(inv, order)) {
        return { ...order, gst_invoice: null };
      }
      return { ...order, gst_invoice: enrichInvoiceAccess(inv, order) };
    });
  } catch {
    return orders;
  }
}

export async function recordInvoiceCancellationOrCreditNote(params: {
  orderId: string;
  reason: string;
  issueCreditNote: boolean;
}) {
  const serviceClient = createServiceSupabaseClient();
  if (!serviceClient) return;

  const { data: inv } = await serviceClient
    .from('gst_invoices')
    .select('*')
    .eq('order_id', params.orderId)
    .eq('invoice_type', 'tax_invoice')
    .maybeSingle();

  if (!inv || inv.invoice_status !== 'issued') return;

  const nextStatus = params.issueCreditNote ? 'credit_note_issued' : 'cancelled';
  const fy = inv.financial_year || getIndianFinancialYear(new Date());
  const creditNoteNumber = params.issueCreditNote
    ? `CN-${fy}-${String(inv.sequence_number || 1).padStart(4, '0')}`
    : null;

  await serviceClient
    .from('gst_invoices')
    .update({
      invoice_status: nextStatus,
      credit_note_number: creditNoteNumber,
      credit_note_date: params.issueCreditNote ? new Date().toISOString() : null,
      cancellation_reason: sanitizeText(params.reason, 240) || 'Order cancelled/returned',
    })
    .eq('id', inv.id);
}

// Amount to Indian Rupees words (Crores / Lakhs / Thousands)
const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoDigitsToWords(n: number): string {
  if (n < 20) return ONES[n];
  return `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`;
}

function integerToIndianWords(n: number): string {
  if (n === 0) return 'Zero';
  const parts: string[] = [];
  const crores = Math.floor(n / 10000000);
  const lakhs = Math.floor((n % 10000000) / 100000);
  const thousands = Math.floor((n % 100000) / 1000);
  const hundreds = Math.floor((n % 1000) / 100);
  const rest = n % 100;

  if (crores > 0) parts.push(`${integerToIndianWords(crores)} Crore`);
  if (lakhs > 0) parts.push(`${twoDigitsToWords(lakhs)} Lakh`);
  if (thousands > 0) parts.push(`${twoDigitsToWords(thousands)} Thousand`);
  if (hundreds > 0) parts.push(`${ONES[hundreds]} Hundred`);
  if (rest > 0) parts.push(twoDigitsToWords(rest));
  return parts.join(' ').trim();
}

export function amountToIndianWords(amount: number): string {
  const clean = Math.max(0, roundMoney(amount));
  const rupees = Math.floor(clean);
  const paise = Math.round((clean - rupees) * 100);
  const rupeeWords = `${integerToIndianWords(rupees)} Rupees`;
  const paiseWords = paise > 0 ? ` and ${twoDigitsToWords(paise)} Paise` : '';
  return `INR ${rupeeWords}${paiseWords} Only`;
}

// SSRF-safe logo fetcher for server-side PDF rendering
function isPrivateOrLocalIp(host: string): boolean {
  const lower = host.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.local') || lower.endsWith('.internal')) return true;
  if (net.isIP(lower)) {
    if (lower === '127.0.0.1' || lower === '::1' || lower.startsWith('169.254.') || lower.startsWith('10.') || lower.startsWith('192.168.')) {
      return true;
    }
    if (lower.startsWith('172.')) {
      const second = Number(lower.split('.')[1]);
      if (second >= 16 && second <= 31) return true;
    }
  }
  return false;
}

async function loadSafeLogoBuffer(logoUrl?: string | null): Promise<Buffer | null> {
  if (!logoUrl) return null;
  const trimmed = String(logoUrl).trim();

  // Allow safe local bundled assets strictly inside project root
  if (trimmed.startsWith('/src/assets/') || trimmed.startsWith('/assets/')) {
    const projectRoot = process.cwd();
    const candidate = path.resolve(projectRoot, trimmed.replace(/^\/+/, ''));
    if (candidate.startsWith(projectRoot + path.sep) && fs.existsSync(candidate)) {
      const buf = fs.readFileSync(candidate);
      return buf.length <= 2 * 1024 * 1024 ? buf : null;
    }
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (isPrivateOrLocalIp(parsed.hostname)) return null;

    // Restrict remote logo downloads to Supabase storage or official CDN host
    const supabaseHost = process.env.SUPABASE_URL ? new URL(process.env.SUPABASE_URL).hostname : '';
    const hostAllowed =
      (supabaseHost && parsed.hostname === supabaseHost) ||
      parsed.hostname.endsWith('.supabase.co');
    if (!hostAllowed) return null;

    const res = await fetch(parsed.toString(), { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const ctype = (res.headers.get('content-type') || '').toLowerCase();
    if (!ctype.includes('image/png') && !ctype.includes('image/jpeg') && !ctype.includes('image/jpg')) {
      return null;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length <= 2 * 1024 * 1024 ? buf : null;
  } catch {
    return null;
  }
}

function fmtInr(n: number): string {
  return `Rs. ${Number(n || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export async function generateGstInvoicePdfBuffer(invoice: GstInvoiceRecord): Promise<Buffer> {
  const logoBuffer = await loadSafeLogoBuffer(invoice.seller_snapshot?.logo_url);

  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 36,
      info: {
        Title: `Tax Invoice ${invoice.invoice_number}`,
        Author: invoice.seller_snapshot?.legal_business_name || 'VexoKart',
        Subject: `GST Tax Invoice for Order ${invoice.order_number || invoice.order_id}`,
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageWidth = doc.page.width - 72; // 523.28 pt
    const leftX = 36;
    const seller = invoice.seller_snapshot;
    const buyer = invoice.buyer_snapshot;
    const isIntra = invoice.supply_type === 'intra_state';

    // Top Brand Strip
    doc.rect(leftX, 32, pageWidth, 4).fill('#F5C518');

    // Header Row: Seller Details (Left) & TAX INVOICE Meta (Right)
    let y = 44;
    let sellerTextX = leftX;

    if (logoBuffer) {
      try {
        doc.image(logoBuffer, leftX, y, { fit: [48, 48] });
        sellerTextX = leftX + 58;
      } catch {
        sellerTextX = leftX;
      }
    }

    doc.fillColor('#18181B').font('Helvetica-Bold').fontSize(15).text(
      seller.legal_business_name || seller.store_name || 'VexoKart',
      sellerTextX,
      y,
      { width: 280 }
    );
    y = doc.y + 2;

    if (seller.store_name && seller.store_name !== seller.legal_business_name) {
      doc.fillColor('#52525B').font('Helvetica-Bold').fontSize(9).text(
        `Brand / Trade Name: ${seller.store_name}`,
        sellerTextX,
        y,
        { width: 280 }
      );
      y = doc.y + 1;
    }

    const regAddr = seller.registered_address;
    const sellerAddrText = [
      regAddr?.address_line1,
      regAddr?.address_line2,
      `${regAddr?.city || ''}, ${seller.seller_state || ''} - ${regAddr?.pincode || ''}`,
    ]
      .filter(Boolean)
      .join(', ');

    doc.fillColor('#3F3F46').font('Helvetica').fontSize(8.5).text(sellerAddrText, sellerTextX, y, {
      width: 285,
    });
    y = doc.y + 2;

    doc.fillColor('#18181B').font('Helvetica-Bold').fontSize(9).text(
      `GSTIN: ${seller.gstin}   |   State: ${seller.seller_state} (${seller.seller_state_code})`,
      sellerTextX,
      y,
      { width: 295 }
    );
    y = doc.y + 1;

    if (seller.support_email || seller.support_phone) {
      doc.fillColor('#52525B').font('Helvetica').fontSize(8).text(
        [seller.support_phone ? `Ph: ${seller.support_phone}` : '', seller.support_email || '']
          .filter(Boolean)
          .join('  |  '),
        sellerTextX,
        y,
        { width: 295 }
      );
      y = doc.y + 2;
    }

    // Right Box: Tax Invoice Title + Original for Recipient
    const rightColX = leftX + pageWidth - 205;
    doc.rect(rightColX, 44, 205, 58).fill('#FAFAF8').stroke('#E4E4E7');
    doc.fillColor('#18181B').font('Helvetica-Bold').fontSize(13).text(
      invoice.invoice_status === 'credit_note_issued'
        ? 'TAX INVOICE (CREDIT NOTE)'
        : invoice.invoice_status === 'cancelled'
        ? 'TAX INVOICE (CANCELLED)'
        : 'TAX INVOICE',
      rightColX + 10,
      51,
      { width: 185, align: 'right' }
    );
    doc.fillColor('#EA580C').font('Helvetica-Bold').fontSize(8).text(
      'ORIGINAL FOR RECIPIENT',
      rightColX + 10,
      68,
      { width: 185, align: 'right' }
    );
    doc.fillColor('#3F3F46').font('Helvetica').fontSize(8).text(
      `FY ${invoice.financial_year}  |  ${isIntra ? 'Intra-State (CGST+SGST)' : 'Inter-State (IGST)'}`,
      rightColX + 10,
      82,
      { width: 185, align: 'right' }
    );

    y = Math.max(y, 110) + 6;
    doc.moveTo(leftX, y).lineTo(leftX + pageWidth, y).strokeColor('#D4D4D8').lineWidth(0.8).stroke();
    y += 10;

    // Metadata 2-Column Grid
    const metaBoxH = invoice.credit_note_number ? 82 : 68;
    doc.rect(leftX, y, pageWidth, metaBoxH).fill('#FAFAF8').stroke('#E4E4E7');

    const col1X = leftX + 10;
    const col2X = leftX + pageWidth / 2 + 6;
    let mY = y + 8;

    doc.fillColor('#52525B').font('Helvetica').fontSize(8).text('Invoice No:', col1X, mY);
    doc.fillColor('#18181B').font('Helvetica-Bold').fontSize(9).text(invoice.invoice_number, col1X + 75, mY);

    doc.fillColor('#52525B').font('Helvetica').fontSize(8).text('Order No:', col2X, mY);
    doc.fillColor('#18181B').font('Helvetica-Bold').fontSize(9).text(
      invoice.order_number || invoice.order_id,
      col2X + 85,
      mY
    );
    mY += 15;

    const invDateStr = new Date(invoice.invoice_date).toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
    doc.fillColor('#52525B').font('Helvetica').fontSize(8).text('Invoice Date:', col1X, mY);
    doc.fillColor('#18181B').font('Helvetica-Bold').fontSize(8.5).text(invDateStr, col1X + 75, mY);

    doc.fillColor('#52525B').font('Helvetica').fontSize(8).text('Place of Supply:', col2X, mY);
    doc.fillColor('#18181B').font('Helvetica-Bold').fontSize(8.5).text(invoice.place_of_supply, col2X + 85, mY);
    mY += 15;

    const payStatusLabel =
      invoice.current_payment_status === 'paid' || invoice.payment_status_at_issue === 'paid'
        ? invoice.payment_method === 'cod'
          ? 'COD Collected (Paid)'
          : 'Paid (Verified)'
        : invoice.payment_method === 'cod'
        ? 'COD (Payment Pending Delivery)'
        : String(invoice.current_payment_status || invoice.payment_status_at_issue).toUpperCase();

    doc.fillColor('#52525B').font('Helvetica').fontSize(8).text('Payment Method:', col1X, mY);
    doc.fillColor('#18181B').font('Helvetica-Bold').fontSize(8.5).text(
      invoice.payment_method === 'cod' ? 'Cash on Delivery (COD)' : 'Razorpay Online',
      col1X + 75,
      mY
    );

    doc.fillColor('#52525B').font('Helvetica').fontSize(8).text('Payment Status:', col2X, mY);
    doc.fillColor('#18181B').font('Helvetica-Bold').fontSize(8.5).text(payStatusLabel, col2X + 85, mY);
    mY += 15;

    if (invoice.transaction_id) {
      doc.fillColor('#52525B').font('Helvetica').fontSize(8).text('Transaction ID:', col1X, mY);
      doc.fillColor('#18181B').font('Helvetica').fontSize(8).text(invoice.transaction_id, col1X + 75, mY);
    }
    if (invoice.credit_note_number) {
      doc.fillColor('#B91C1C').font('Helvetica-Bold').fontSize(8).text(
        `Credit Note: ${invoice.credit_note_number} (${invoice.cancellation_reason || 'Cancelled'})`,
        col2X,
        mY,
        { width: pageWidth / 2 - 16 }
      );
    }

    y += metaBoxH + 10;

    // Billing & Delivery Address Two-Column Cards
    const addrHalfW = (pageWidth - 10) / 2;
    const addrStartY = y;

    doc.rect(leftX, addrStartY, addrHalfW, 74).stroke('#E4E4E7');
    doc.rect(leftX + addrHalfW + 10, addrStartY, addrHalfW, 74).stroke('#E4E4E7');

    doc.fillColor('#EA580C').font('Helvetica-Bold').fontSize(8).text('BILL TO (CUSTOMER)', leftX + 8, addrStartY + 7);
    doc.fillColor('#18181B').font('Helvetica-Bold').fontSize(9).text(buyer.full_name, leftX + 8, addrStartY + 19, {
      width: addrHalfW - 16,
    });
    doc.fillColor('#3F3F46').font('Helvetica').fontSize(8).text(buyer.billing_address, leftX + 8, addrStartY + 32, {
      width: addrHalfW - 16,
      height: 26,
    });
    doc.fillColor('#18181B').font('Helvetica').fontSize(8).text(
      `Phone: +91 ${buyer.phone || '—'}  |  State Code: ${buyer.state_code}`,
      leftX + 8,
      addrStartY + 60
    );

    const shipX = leftX + addrHalfW + 10;
    doc.fillColor('#EA580C').font('Helvetica-Bold').fontSize(8).text('SHIP TO (DELIVERY ADDRESS)', shipX + 8, addrStartY + 7);
    doc.fillColor('#18181B').font('Helvetica-Bold').fontSize(9).text(buyer.full_name, shipX + 8, addrStartY + 19, {
      width: addrHalfW - 16,
    });
    doc.fillColor('#3F3F46').font('Helvetica').fontSize(8).text(buyer.delivery_address, shipX + 8, addrStartY + 32, {
      width: addrHalfW - 16,
      height: 26,
    });
    doc.fillColor('#18181B').font('Helvetica').fontSize(8).text(
      `Pincode: ${buyer.pincode}  |  Place of Supply: ${buyer.state} (${buyer.state_code})`,
      shipX + 8,
      addrStartY + 60
    );

    y = addrStartY + 86;

    // Items Table Header
    const cols = isIntra
      ? [
          { label: '#', w: 18, align: 'left' as const },
          { label: 'Item & Description', w: 145, align: 'left' as const },
          { label: 'HSN', w: 42, align: 'left' as const },
          { label: 'Qty', w: 26, align: 'right' as const },
          { label: 'Taxable', w: 62, align: 'right' as const },
          { label: 'GST', w: 34, align: 'right' as const },
          { label: 'CGST', w: 58, align: 'right' as const },
          { label: 'SGST', w: 58, align: 'right' as const },
          { label: 'Total', w: 80, align: 'right' as const },
        ]
      : [
          { label: '#', w: 18, align: 'left' as const },
          { label: 'Item & Description', w: 165, align: 'left' as const },
          { label: 'HSN', w: 46, align: 'left' as const },
          { label: 'Qty', w: 28, align: 'right' as const },
          { label: 'Taxable', w: 72, align: 'right' as const },
          { label: 'GST %', w: 40, align: 'right' as const },
          { label: 'IGST', w: 70, align: 'right' as const },
          { label: 'Total', w: 84, align: 'right' as const },
        ];

    const drawTableHeader = (topY: number) => {
      doc.rect(leftX, topY, pageWidth, 22).fill('#18181B');
      let cx = leftX + 4;
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.5);
      for (const c of cols) {
        doc.text(c.label, cx, topY + 7, { width: c.w - 4, align: c.align });
        cx += c.w;
      }
      return topY + 22;
    };

    y = drawTableHeader(y);

    const rowsToRender = [...(invoice.line_items || [])];
    if (invoice.shipping_taxable > 0 || invoice.shipping_cgst > 0 || invoice.shipping_igst > 0) {
      const shipTotal = roundMoney(
        invoice.shipping_taxable + invoice.shipping_cgst + invoice.shipping_sgst + invoice.shipping_igst
      );
      rowsToRender.push({
        product_id: 'shipping',
        sku: 'DELIVERY',
        product_name: 'Shipping & Handling Charges',
        description: 'Standard delivery service (composite GST rate)',
        hsn_code: null,
        quantity: 1,
        unit_price: shipTotal,
        gross_amount: shipTotal,
        discount_share: 0,
        net_amount: shipTotal,
        taxable_value: invoice.shipping_taxable,
        gst_rate: invoice.shipping_gst_rate,
        cgst_rate: isIntra ? roundMoney(invoice.shipping_gst_rate / 2) : 0,
        cgst_amount: invoice.shipping_cgst,
        sgst_rate: isIntra ? roundMoney(invoice.shipping_gst_rate / 2) : 0,
        sgst_amount: invoice.shipping_sgst,
        igst_rate: !isIntra ? invoice.shipping_gst_rate : 0,
        igst_amount: invoice.shipping_igst,
        total_tax: roundMoney(invoice.shipping_cgst + invoice.shipping_sgst + invoice.shipping_igst),
        line_total: shipTotal,
      });
    }

    rowsToRender.forEach((item, idx) => {
      if (y > doc.page.height - 170) {
        doc.addPage();
        y = drawTableHeader(40);
      }

      const titleStr = item.description
        ? `${item.product_name}\n${item.description.slice(0, 55)}`
        : `${item.product_name} (SKU: ${item.sku})`;
      const rowH = item.description ? 30 : 24;

      if (idx % 2 === 1) {
        doc.rect(leftX, y, pageWidth, rowH).fill('#FAFAF8');
      }
      doc.rect(leftX, y, pageWidth, rowH).stroke('#E4E4E7');

      const values = isIntra
        ? [
            String(idx + 1),
            titleStr,
            item.hsn_code || '—',
            String(item.quantity),
            fmtInr(item.taxable_value),
            `${item.gst_rate}%`,
            `${fmtInr(item.cgst_amount)}\n(${item.cgst_rate}%)`,
            `${fmtInr(item.sgst_amount)}\n(${item.sgst_rate}%)`,
            fmtInr(item.line_total),
          ]
        : [
            String(idx + 1),
            titleStr,
            item.hsn_code || '—',
            String(item.quantity),
            fmtInr(item.taxable_value),
            `${item.gst_rate}%`,
            `${fmtInr(item.igst_amount)}\n(${item.igst_rate}%)`,
            fmtInr(item.line_total),
          ];

      let cx = leftX + 4;
      cols.forEach((c, cIdx) => {
        doc.fillColor('#18181B').font(cIdx === cols.length - 1 ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.5);
        doc.text(values[cIdx], cx, y + 5, { width: c.w - 4, align: c.align, height: rowH - 6 });
        cx += c.w;
      });

      y += rowH;
    });

    y += 12;
    if (y > doc.page.height - 150) {
      doc.addPage();
      y = 40;
    }

    // Bottom Summary Box: Amount in Words (Left) + Tax Totals (Right)
    const wordsW = pageWidth - 225;
    const totalsW = 215;

    doc.rect(leftX, y, wordsW, 108).fill('#FAFAF8').stroke('#E4E4E7');
    doc.fillColor('#52525B').font('Helvetica-Bold').fontSize(8).text('AMOUNT IN WORDS', leftX + 10, y + 10);
    doc.fillColor('#18181B').font('Helvetica-Bold').fontSize(9).text(
      amountToIndianWords(invoice.grand_total),
      leftX + 10,
      y + 24,
      { width: wordsW - 20 }
    );
    if (invoice.discount_amount > 0) {
      doc.fillColor('#047857').font('Helvetica').fontSize(8).text(
        `Coupon / Trade Discount Applied: -${fmtInr(invoice.discount_amount)}`,
        leftX + 10,
        y + 56,
        { width: wordsW - 20 }
      );
    }
    doc.fillColor('#52525B').font('Helvetica').fontSize(7.5).text(
      'Declaration: We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.',
      leftX + 10,
      y + 74,
      { width: wordsW - 20 }
    );

    const tX = leftX + wordsW + 10;
    doc.rect(tX, y, totalsW, 108).stroke('#E4E4E7');

    const summaryLines: Array<[string, string, boolean?]> = [
      ['Taxable Value (Goods)', fmtInr(invoice.taxable_subtotal)],
      ...(invoice.shipping_taxable > 0
        ? ([['Shipping Taxable Value', fmtInr(invoice.shipping_taxable)]] as Array<[string, string]>)
        : []),
      ...(isIntra
        ? ([
            ['Total CGST', fmtInr(invoice.cgst_total)],
            ['Total SGST', fmtInr(invoice.sgst_total)],
          ] as Array<[string, string]>)
        : ([['Total IGST', fmtInr(invoice.igst_total)]] as Array<[string, string]>)),
      ['Total GST Tax', fmtInr(invoice.total_tax)],
      ...(invoice.round_off !== 0
        ? ([['Round Off', fmtInr(invoice.round_off)]] as Array<[string, string]>)
        : []),
    ];

    let sY = y + 8;
    for (const [lbl, val] of summaryLines) {
      doc.fillColor('#52525B').font('Helvetica').fontSize(8).text(lbl, tX + 8, sY, { width: 115 });
      doc.fillColor('#18181B').font('Helvetica-Bold').fontSize(8).text(val, tX + 125, sY, {
        width: totalsW - 133,
        align: 'right',
      });
      sY += 13;
    }

    // Grand Total highlighted bar
    doc.rect(tX, y + 80, totalsW, 28).fill('#F5C518');
    doc.fillColor('#18181B').font('Helvetica-Bold').fontSize(9.5).text('GRAND TOTAL', tX + 8, y + 89);
    doc.fillColor('#18181B').font('Helvetica-Bold').fontSize(10.5).text(
      fmtInr(invoice.grand_total),
      tX + 95,
      y + 88,
      { width: totalsW - 103, align: 'right' }
    );

    // Footer
    const footerY = doc.page.height - 48;
    doc.moveTo(leftX, footerY - 6).lineTo(leftX + pageWidth, footerY - 6).strokeColor('#E4E4E7').stroke();
    doc.fillColor('#71717A').font('Helvetica').fontSize(7.5).text(
      `For ${seller.legal_business_name || seller.store_name} — Computer-generated GST Tax Invoice (Original for Recipient). No physical signature required.`,
      leftX,
      footerY,
      { width: pageWidth, align: 'center' }
    );

    doc.end();
  });
}
