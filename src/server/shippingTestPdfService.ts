import PDFDocument from 'pdfkit';
import bwipjs from 'bwip-js/node';
import type { OrderRecord, ShipmentRecord, ShippingLabelLayout } from '../types/vexokart.js';

export interface CustomLabelPdfInput {
  order: Pick<
    OrderRecord,
    | 'id'
    | 'order_number'
    | 'created_at'
    | 'payment_method'
    | 'payment_status'
    | 'total_amount'
    | 'subtotal'
    | 'notes'
    | 'address_snapshot'
    | 'order_items'
  >;
  shipment: Pick<
    ShipmentRecord,
    | 'provider_order_id'
    | 'provider_shipment_id'
    | 'courier_company_id'
    | 'courier_name'
    | 'awb_code'
    | 'weight_grams'
    | 'length_cm'
    | 'breadth_cm'
    | 'height_cm'
    | 'pickup_location_name'
    | 'cod_amount'
    | 'raw_response'
  >;
  seller: {
    storeName?: string;
    legalBusinessName?: string;
    gstin?: string;
    supportPhone?: string;
    pickupLocationName?: string;
    pickupAddress?: {
      contact_name?: string;
      phone?: string;
      address_line1?: string;
      address_line2?: string;
      city?: string;
      state?: string;
      pincode?: string;
    };
  };
  layout?: ShippingLabelLayout;
  isTestMode?: boolean;
  isFragile?: boolean;
  fragileProductNames?: string[];
  lotNumber?: string | null;
  deliveryInstructions?: string | null;
}

export type TestLabelPdfInput = CustomLabelPdfInput;

export function detectOrderFragileAndMetadata(params: {
  order: { notes?: string | null; order_items?: Array<{ product_id: string; product_name?: string; sku?: string }> };
  productRows?: Array<{
    id: string;
    name?: string | null;
    keywords?: string[] | null;
    description?: string | null;
    is_fragile?: boolean | null;
  }>;
  shipmentRaw?: Record<string, unknown> | null;
  explicitFragile?: boolean;
  explicitLotNumber?: string | null;
  explicitDeliveryInstructions?: string | null;
}): {
  isFragile: boolean;
  fragileProductNames: string[];
  lotNumber: string | null;
  deliveryInstructions: string;
} {
  const byId = new Map((params.productRows ?? []).map((p) => [p.id, p]));
  const fragileNames: string[] = [];

  for (const item of params.order.order_items ?? []) {
    const prod = byId.get(item.product_id);
    const kwList = Array.isArray(prod?.keywords) ? prod.keywords : [];
    const flagged =
      Boolean(prod?.is_fragile) ||
      kwList.some((k) => String(k || '').trim().toLowerCase() === 'fragile');
    if (flagged) {
      fragileNames.push(item.product_name || prod?.name || 'Fragile Item');
    }
  }

  const notesText = String(params.order.notes || '').trim();
  const notesHasFragile = /\bfragile\b/i.test(notesText);
  const rawObj = (params.shipmentRaw && typeof params.shipmentRaw === 'object' ? params.shipmentRaw : {}) as Record<
    string,
    unknown
  >;

  const isFragile =
    params.explicitFragile !== undefined
      ? Boolean(params.explicitFragile)
      : fragileNames.length > 0 || notesHasFragile || Boolean(rawObj.is_fragile);

  const lotFromRaw =
    typeof rawObj.lot_number === 'string' && rawObj.lot_number.trim()
      ? rawObj.lot_number.trim()
      : null;

  const lotFromNotesMatch = notesText.match(
    /\b(?:lot|batch)(?:\s*(?:no\.?|number|#))?\s*[:#]?\s*([A-Za-z0-9][A-Za-z0-9_-]{1,23})\b/i
  );
  const lotNumber =
    (params.explicitLotNumber && params.explicitLotNumber.trim()) ||
    lotFromRaw ||
    (lotFromNotesMatch ? lotFromNotesMatch[1] : null);

  const deliveryInstructions =
    (params.explicitDeliveryInstructions && params.explicitDeliveryInstructions.trim()) ||
    notesText ||
    (isFragile
      ? 'Deliver directly to recipient. Verify recipient phone before handover. Keep parcel upright.'
      : 'Deliver to recipient at mentioned address. Call customer prior to arrival if unreachable.');

  return {
    isFragile,
    fragileProductNames: fragileNames,
    lotNumber,
    deliveryInstructions,
  };
}

export async function generateBarcodePngBuffers(params: {
  awbCode: string;
  orderNumber: string;
  pincode?: string;
  isTestMode?: boolean;
}): Promise<{ awbBarcodePng: Buffer; orderRefQrPng: Buffer }> {
  const safeAwb = String(params.awbCode || 'NO-AWB').trim();
  const qrText = params.isTestMode
    ? `TEST-ONLY|ORD:${params.orderNumber}|AWB:${safeAwb}`
    : `ORD:${params.orderNumber}|AWB:${safeAwb}${params.pincode ? `|PIN:${params.pincode}` : ''}`;

  const [awbBarcodePng, orderRefQrPng] = await Promise.all([
    bwipjs.toBuffer({
      bcid: 'code128',
      text: safeAwb,
      scale: 3,
      height: 14,
      includetext: false,
      paddingwidth: 4,
      paddingheight: 2,
      backgroundcolor: 'FFFFFF',
      barcolor: '000000',
    }),
    bwipjs.toBuffer({
      bcid: 'qrcode',
      text: qrText,
      scale: 3,
      paddingwidth: 2,
      paddingheight: 2,
      backgroundcolor: 'FFFFFF',
      barcolor: '000000',
    }),
  ]);

  return { awbBarcodePng, orderRefQrPng };
}

function drawMonochromeVexoKartLogo(doc: PDFKit.PDFDocument, x: number, y: number, scale = 1) {
  const size = 26 * scale;
  doc.save();
  // Crisp black rounded emblem matching VexoLogo silhouette in B&W
  doc.roundedRect(x, y, size, size, 5 * scale).lineWidth(1.2).fillAndStroke('#000000', '#000000');

  const s = size / 36;
  // Cart basket & handle in crisp white strokes
  doc
    .moveTo(x + 9.5 * s, y + 11.5 * s)
    .lineTo(x + 13 * s, y + 11.5 * s)
    .lineTo(x + 16.2 * s, y + 21.8 * s)
    .lineTo(x + 24.6 * s, y + 21.8 * s)
    .lineTo(x + 26.8 * s, y + 15.2 * s)
    .lineTo(x + 14.2 * s, y + 15.2 * s)
    .lineWidth(2.1 * scale)
    .lineCap('round')
    .lineJoin('round')
    .stroke('#FFFFFF');

  // Two wheels
  doc.circle(x + 17.5 * s, y + 26.8 * s, 1.9 * s).fill('#FFFFFF');
  doc.circle(x + 24.5 * s, y + 26.8 * s, 1.9 * s).fill('#FFFFFF');
  doc.restore();
}

function drawFragileGlassIcon(doc: PDFKit.PDFDocument, cx: number, cy: number, size = 20) {
  const s = size / 24;
  doc.save();
  doc.strokeColor('#000000').fillColor('#000000').lineWidth(1.2);
  // Wine glass bowl
  doc
    .moveTo(cx - 5.5 * s, cy - 9 * s)
    .lineTo(cx + 5.5 * s, cy - 9 * s)
    .lineTo(cx + 5 * s, cy - 2 * s)
    .bezierCurveTo(cx + 4.5 * s, cy + 2 * s, cx - 4.5 * s, cy + 2 * s, cx - 5 * s, cy - 2 * s)
    .closePath()
    .stroke();
  // Crack inside glass
  doc
    .moveTo(cx + 0.5 * s, cy - 8.5 * s)
    .lineTo(cx - 1.5 * s, cy - 5 * s)
    .lineTo(cx + 1.2 * s, cy - 3 * s)
    .lineTo(cx - 0.5 * s, cy - 0.5 * s)
    .lineWidth(1.0)
    .stroke();
  // Stem & Base
  doc
    .moveTo(cx, cy + 1.2 * s)
    .lineTo(cx, cy + 7.5 * s)
    .moveTo(cx - 4.5 * s, cy + 7.5 * s)
    .lineTo(cx + 4.5 * s, cy + 7.5 * s)
    .lineWidth(1.3)
    .stroke();
  doc.restore();
}

function formatDateIn(iso?: string | null): string {
  try {
    return new Date(iso || Date.now()).toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return String(iso || '').slice(0, 10);
  }
}

export async function generateVexoKartShippingLabelPdfBuffer(
  input: CustomLabelPdfInput
): Promise<Buffer> {
  const layout: ShippingLabelLayout = input.layout === 'thermal' ? 'thermal' : 'a4';
  const isThermal = layout === 'thermal';
  const isTestMode = Boolean(
    input.isTestMode ||
      String(input.shipment.awb_code || '').startsWith('TEST-AWB-') ||
      String(input.shipment.provider_shipment_id || '').startsWith('TEST-SHP-')
  );
  const isFragile = Boolean(input.isFragile);

  const awbCode = String(
    input.shipment.awb_code || (isTestMode ? `TEST-AWB-${input.order.order_number}` : 'PENDING-AWB')
  ).trim();
  const courierName = String(input.shipment.courier_name || 'Assigned Courier Partner').trim();
  const srOrderRef = String(input.shipment.provider_order_id || input.order.order_number).trim();
  const srShipmentId = String(input.shipment.provider_shipment_id || '—').trim();
  const addr = input.order.address_snapshot || ({} as any);
  const pickup = input.seller.pickupAddress || {};
  const storeName = String(input.seller.storeName || 'VexoKart').trim();
  const businessName = String(
    pickup.contact_name || input.seller.legalBusinessName || storeName
  ).trim();
  const senderPhone = String(pickup.phone || input.seller.supportPhone || '').trim();
  const isCod = input.order.payment_method === 'cod';
  const codAmount = isCod ? Number(input.shipment.cod_amount || input.order.total_amount || 0) : 0;

  const { awbBarcodePng, orderRefQrPng } = await generateBarcodePngBuffers({
    awbCode,
    orderNumber: input.order.order_number,
    pincode: addr.pincode ? String(addr.pincode) : '',
    isTestMode,
  });

  // Page dimensions: A4 (595.28 x 841.89 pt) OR compact 4x6 thermal label (288 x 432 pt)
  const pageSize: [number, number] = isThermal ? [288, 432] : [595.28, 841.89];

  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: pageSize,
      margin: isThermal ? 8 : 24,
      info: {
        Title: isTestMode
          ? `TEST ONLY Shipping Label - ${input.order.order_number}`
          : `VexoKart Shipping Label (${layout.toUpperCase()}) - ${input.order.order_number}`,
        Author: storeName,
        Subject: isTestMode
          ? `SIMULATED TEST ONLY Label (${awbCode})`
          : `VexoKart Custom Courier Label - AWB ${awbCode}`,
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageW = doc.page.width;
    const pageH = doc.page.height;
    const pad = isThermal ? 8 : 24;
    const x0 = pad;
    const w = pageW - pad * 2;
    const yBottom = pageH - pad;

    // White paper background + outer black courier label border
    doc.rect(0, 0, pageW, pageH).fill('#FFFFFF');
    doc.rect(x0, pad, w, pageH - pad * 2).lineWidth(1.25).stroke('#000000');

    let y = pad;

    // ─── SAFE TEST MODE BANNER (WHEN IN TEST MODE) ────────────────────────────
    if (isTestMode) {
      const testBannerH = isThermal ? 16 : 24;
      doc.rect(x0, y, w, testBannerH).fill('#000000');
      doc
        .fillColor('#FFFFFF')
        .font('Helvetica-Bold')
        .fontSize(isThermal ? 6.5 : 9)
        .text(
          'TEST ONLY — SIMULATED SHIPPING LABEL · NOT FOR COURIER DISPATCH',
          x0 + 4,
          y + (isThermal ? 4.5 : 7),
          { width: w - 8, align: 'center' }
        );
      y += testBannerH;
    }

    // ─── 1. TOP SECTION – SENDER ─────────────────────────────────────────────
    const senderBoxH = isThermal ? 58 : 88;
    const logoColW = isThermal ? 88 : 165;
    doc.lineWidth(0.75).strokeColor('#000000');
    doc.moveTo(x0 + logoColW, y).lineTo(x0 + logoColW, y + senderBoxH).stroke();

    // Left: VexoKart Logo + "From: VexoKart"
    drawMonochromeVexoKartLogo(
      doc,
      x0 + (isThermal ? 7 : 12),
      y + (isThermal ? 8 : 14),
      isThermal ? 0.78 : 1.15
    );
    doc
      .fillColor('#000000')
      .font('Helvetica-Bold')
      .fontSize(isThermal ? 10 : 15)
      .text(
        'VexoKart',
        x0 + (isThermal ? 31 : 48),
        y + (isThermal ? 11 : 18),
        { width: logoColW - (isThermal ? 35 : 54) }
      );
    doc
      .font('Helvetica-Bold')
      .fontSize(isThermal ? 6.5 : 8.5)
      .text(
        `From: ${storeName}`,
        x0 + (isThermal ? 7 : 12),
        y + (isThermal ? 32 : 52),
        { width: logoColW - 14 }
      );
    if (input.seller.gstin && !isThermal) {
      doc
        .fillColor('#3F3F46')
        .font('Helvetica')
        .fontSize(7.5)
        .text(`GSTIN: ${input.seller.gstin}`, x0 + 12, y + 66, {
          width: logoColW - 18,
        });
    }

    // Right: Sender Pickup Company, Address, City/State/PIN & Phone
    const senderInfoX = x0 + logoColW + (isThermal ? 6 : 12);
    const senderInfoW = w - logoColW - (isThermal ? 10 : 20);
    const rawShipmentObj =
      input.shipment.raw_response && typeof input.shipment.raw_response === 'object'
        ? (input.shipment.raw_response as Record<string, any>)
        : null;
    const pkgMetrics =
      rawShipmentObj?.package_metrics && typeof rawShipmentObj.package_metrics === 'object'
        ? (rawShipmentObj.package_metrics as Record<string, any>)
        : null;
    const resolvedPickupLocationName =
      input.shipment.pickup_location_name || pkgMetrics?.pickup_location_name || null;

    doc
      .fillColor('#000000')
      .font('Helvetica-Bold')
      .fontSize(isThermal ? 7 : 9)
      .text(
        `SHIP FROM / PICKUP: ${businessName}${
          resolvedPickupLocationName ? ` (${resolvedPickupLocationName})` : ''
        }`,
        senderInfoX,
        y + (isThermal ? 6 : 10),
        { width: senderInfoW }
      );

    const pickupStreet = [pickup.address_line1, pickup.address_line2].filter(Boolean).join(', ');
    const pickupRegion = [
      [pickup.city, pickup.state].filter(Boolean).join(', '),
      pickup.pincode ? `PIN: ${pickup.pincode}` : '',
    ]
      .filter(Boolean)
      .join(' — ');

    doc
      .fillColor('#18181B')
      .font('Helvetica')
      .fontSize(isThermal ? 6.5 : 8.5)
      .text(
        pickupStreet || 'Registered Warehouse Dispatch Center',
        senderInfoX,
        y + (isThermal ? 18 : 26),
        { width: senderInfoW, height: isThermal ? 16 : 24 }
      );

    doc
      .font('Helvetica-Bold')
      .fontSize(isThermal ? 6.5 : 8.5)
      .text(
        pickupRegion || (pickup.pincode ? `PIN: ${pickup.pincode}` : 'India'),
        senderInfoX,
        y + (isThermal ? 35 : 51),
        { width: senderInfoW }
      );

    if (senderPhone) {
      doc
        .font('Helvetica')
        .fontSize(isThermal ? 6.5 : 8.5)
        .text(`Sender Ph: ${senderPhone}`, senderInfoX, y + (isThermal ? 45 : 66), {
          width: senderInfoW,
        });
    }

    y += senderBoxH;
    doc.moveTo(x0, y).lineTo(x0 + w, y).lineWidth(0.9).stroke('#000000');

    // ─── 2. MIDDLE SECTION – CUSTOMER (+ FRAGILE BADGE WHEN MARKED FRAGILE) ─
    const customerBoxH = isThermal ? (isFragile ? 76 : 70) : isFragile ? 122 : 112;
    const fragileColW = isFragile ? (isThermal ? 68 : 116) : 0;
    const custW = w - fragileColW - (isThermal ? 12 : 24);

    doc
      .fillColor('#000000')
      .font('Helvetica-Bold')
      .fontSize(isThermal ? 7 : 9)
      .text('To:', x0 + (isThermal ? 7 : 12), y + (isThermal ? 5 : 10));

    doc
      .font('Helvetica-Bold')
      .fontSize(isThermal ? 9.5 : 13)
      .text(String(addr.full_name || 'Customer'), x0 + (isThermal ? 7 : 12), y + (isThermal ? 15 : 24), {
        width: custW,
      });

    const custStreet = [
      addr.address_line1,
      addr.address_line2,
      addr.landmark ? `Near ${addr.landmark}` : '',
    ]
      .filter(Boolean)
      .join(', ');

    doc
      .fillColor('#18181B')
      .font('Helvetica')
      .fontSize(isThermal ? 7 : 9.5)
      .text(custStreet || 'Delivery Address', x0 + (isThermal ? 7 : 12), y + (isThermal ? 28 : 44), {
        width: custW,
        height: isThermal ? 22 : 34,
      });

    const custCityPin = `${[addr.city, addr.state].filter(Boolean).join(', ')} — PIN: ${
      addr.pincode || '—'
    }`;
    doc
      .fillColor('#000000')
      .font('Helvetica-Bold')
      .fontSize(isThermal ? 7.5 : 10)
      .text(custCityPin, x0 + (isThermal ? 7 : 12), y + (isThermal ? 51 : 80), {
        width: custW,
      });

    doc
      .font('Helvetica-Bold')
      .fontSize(isThermal ? 7.5 : 9.5)
      .text(
        `Ph: +91 ${addr.phone || '—'}`,
        x0 + (isThermal ? 7 : 12),
        y + (isThermal ? 62 : 96),
        { width: custW }
      );

    // Fragile Icon + FRAGILE text box on the right when marked fragile
    if (isFragile) {
      const fx = x0 + w - fragileColW;
      doc.moveTo(fx, y).lineTo(fx, y + customerBoxH).lineWidth(0.9).stroke('#000000');
      doc
        .rect(fx + 3, y + 3, fragileColW - 6, customerBoxH - 6)
        .lineWidth(1.1)
        .stroke('#000000');

      drawFragileGlassIcon(
        doc,
        fx + fragileColW / 2,
        y + (isThermal ? 23 : 38),
        isThermal ? 20 : 32
      );
      doc
        .rect(fx + 6, y + (isThermal ? 42 : 66), fragileColW - 12, isThermal ? 15 : 20)
        .fill('#000000');
      doc
        .fillColor('#FFFFFF')
        .font('Helvetica-Bold')
        .fontSize(isThermal ? 8 : 11.5)
        .text('FRAGILE', fx + 6, y + (isThermal ? 45.5 : 70.5), {
          width: fragileColW - 12,
          align: 'center',
        });
      doc
        .fillColor('#000000')
        .font('Helvetica-Bold')
        .fontSize(isThermal ? 5.5 : 7.5)
        .text('HANDLE WITH CARE', fx + 4, y + (isThermal ? 61 : 94), {
          width: fragileColW - 8,
          align: 'center',
        });
    }

    y += customerBoxH;
    doc.moveTo(x0, y).lineTo(x0 + w, y).lineWidth(0.9).stroke('#000000');

    // ─── 3. ORDER INFORMATION SECTION ────────────────────────────────────────
    const orderInfoH = isThermal ? 54 : 84;
    const payColW = isThermal ? 94 : 175;
    const infoLeftW = w - payColW;
    const midColSplit = infoLeftW / 2;

    doc.moveTo(x0 + infoLeftW, y).lineTo(x0 + infoLeftW, y + orderInfoH).lineWidth(0.75).stroke('#000000');
    doc
      .moveTo(x0 + midColSplit, y)
      .lineTo(x0 + midColSplit, y + orderInfoH)
      .lineWidth(0.5)
      .stroke('#A1A1AA');

    const padCell = isThermal ? 5 : 10;
    const fsLabel = isThermal ? 5.8 : 7.5;
    const fsVal = isThermal ? 7.2 : 9.5;

    // Row 1 Left: Order Number & Order Date
    doc.fillColor('#52525B').font('Helvetica').fontSize(fsLabel).text('ORDER NUMBER', x0 + padCell, y + (isThermal ? 4 : 8));
    doc
      .fillColor('#000000')
      .font('Helvetica-Bold')
      .fontSize(fsVal)
      .text(input.order.order_number, x0 + padCell, y + (isThermal ? 11 : 19), {
        width: midColSplit - padCell * 2,
      });

    doc.fillColor('#52525B').font('Helvetica').fontSize(fsLabel).text('ORDER DATE', x0 + padCell, y + (isThermal ? 28 : 46));
    doc
      .fillColor('#000000')
      .font('Helvetica-Bold')
      .fontSize(fsVal)
      .text(formatDateIn(input.order.created_at), x0 + padCell, y + (isThermal ? 36 : 57), {
        width: midColSplit - padCell * 2,
      });

    // Row 1 Middle: Courier Partner & AWB Number
    doc
      .fillColor('#52525B')
      .font('Helvetica')
      .fontSize(fsLabel)
      .text('COURIER PARTNER', x0 + midColSplit + padCell, y + (isThermal ? 4 : 8));
    doc
      .fillColor('#000000')
      .font('Helvetica-Bold')
      .fontSize(fsVal)
      .text(courierName, x0 + midColSplit + padCell, y + (isThermal ? 11 : 19), {
        width: midColSplit - padCell * 2,
      });

    doc
      .fillColor('#52525B')
      .font('Helvetica')
      .fontSize(fsLabel)
      .text(isTestMode ? 'SIMULATED AWB NO.' : 'AWB NUMBER', x0 + midColSplit + padCell, y + (isThermal ? 28 : 46));
    doc
      .fillColor('#000000')
      .font('Courier-Bold')
      .fontSize(isThermal ? 6.8 : 9.5)
      .text(awbCode, x0 + midColSplit + padCell, y + (isThermal ? 36 : 57), {
        width: midColSplit - padCell * 2,
      });

    // Right: Payment Type (PREPAID or COD; COD amount printed ONLY for COD orders)
    const payX = x0 + infoLeftW + (isThermal ? 5 : 10);
    const payW = payColW - (isThermal ? 10 : 20);
    doc
      .rect(payX, y + (isThermal ? 6 : 10), payW, isThermal ? 18 : 26)
      .fill('#000000');
    doc
      .fillColor('#FFFFFF')
      .font('Helvetica-Bold')
      .fontSize(isThermal ? 9 : 13)
      .text(
        isCod ? (isTestMode ? 'TEST COD' : 'COD') : isTestMode ? 'TEST PREPAID' : 'PREPAID',
        payX,
        y + (isThermal ? 10 : 16),
        { width: payW, align: 'center' }
      );

    if (isCod) {
      doc
        .fillColor('#000000')
        .font('Helvetica-Bold')
        .fontSize(isThermal ? 6.2 : 8)
        .text('COLLECT CASH:', payX, y + (isThermal ? 28 : 43), { width: payW, align: 'center' });
      doc
        .font('Helvetica-Bold')
        .fontSize(isThermal ? 8.5 : 12.5)
        .text(`Rs. ${codAmount.toLocaleString('en-IN')}`, payX, y + (isThermal ? 37 : 56), {
          width: payW,
          align: 'center',
        });
    } else {
      doc
        .fillColor('#18181B')
        .font('Helvetica-Bold')
        .fontSize(isThermal ? 6.2 : 8.5)
        .text('DO NOT COLLECT', payX, y + (isThermal ? 30 : 45), { width: payW, align: 'center' });
      doc
        .font('Helvetica')
        .fontSize(isThermal ? 5.8 : 8)
        .text('CASH ON DELIVERY', payX, y + (isThermal ? 39 : 57), { width: payW, align: 'center' });
    }

    y += orderInfoH;
    doc.moveTo(x0, y).lineTo(x0 + w, y).lineWidth(0.9).stroke('#000000');

    // ─── 4. BARCODE SECTION (EXACT SCANNABLE AWB CODE-128 + ORDER QR) ────────
    const barcodeBoxH = isThermal ? 84 : 124;
    const qrColW = isThermal ? 64 : 108;
    const barcodeAreaW = w - qrColW;

    doc
      .moveTo(x0 + barcodeAreaW, y)
      .lineTo(x0 + barcodeAreaW, y + barcodeBoxH)
      .lineWidth(0.75)
      .stroke('#000000');

    doc
      .fillColor('#000000')
      .font('Helvetica-Bold')
      .fontSize(isThermal ? 6 : 8)
      .text(
        isTestMode
          ? 'SIMULATED TEST BARCODE (NON-LIVE SAMPLE)'
          : `AWB BARCODE — ${courierName.toUpperCase()}`,
        x0 + 6,
        y + (isThermal ? 5 : 9),
        { width: barcodeAreaW - 12, align: 'center' }
      );

    // High-resolution Code-128 PNG generated from exact awbCode
    const bcImgW = Math.min(barcodeAreaW - (isThermal ? 16 : 36), isThermal ? 190 : 340);
    const bcImgH = isThermal ? 42 : 66;
    const bcImgX = x0 + (barcodeAreaW - bcImgW) / 2;
    const bcImgY = y + (isThermal ? 15 : 22);
    doc.image(awbBarcodePng, bcImgX, bcImgY, { width: bcImgW, height: bcImgH });

    doc
      .fillColor('#000000')
      .font('Courier-Bold')
      .fontSize(isThermal ? 9 : 13)
      .text(awbCode, x0 + 6, y + (isThermal ? 62 : 95), {
        width: barcodeAreaW - 12,
        align: 'center',
      });

    // Separate QR Code for Order Reference
    const qrSize = isThermal ? 48 : 76;
    const qrX = x0 + barcodeAreaW + (qrColW - qrSize) / 2;
    const qrY = y + (isThermal ? 11 : 16);
    doc.image(orderRefQrPng, qrX, qrY, { width: qrSize, height: qrSize });
    doc
      .fillColor('#000000')
      .font('Helvetica-Bold')
      .fontSize(isThermal ? 5.5 : 7.2)
      .text(isTestMode ? 'TEST REF QR' : 'ORDER REF QR', x0 + barcodeAreaW + 2, y + qrSize + (isThermal ? 15 : 22), {
        width: qrColW - 4,
        align: 'center',
      });

    y += barcodeBoxH;
    doc.moveTo(x0, y).lineTo(x0 + w, y).lineWidth(0.9).stroke('#000000');

    // ─── 5. BOTTOM SECTION: REF, LOT, ORDER ID, ITEMS, INSTRUCTIONS, FRAGILE ─
    const footerH = isThermal ? 18 : 26;
    const availBottomH = yBottom - footerH - y;

    // Metadata strip: Reference Number | Lot Number | Order ID | Weight
    const metaRowH = isThermal ? 28 : 42;
    const weightKg = Math.max(0.1, Number(((input.shipment.weight_grams || 500) / 1000).toFixed(2)));
    const resolvedLength = input.shipment.length_cm || pkgMetrics?.length_cm || 15;
    const resolvedBreadth = input.shipment.breadth_cm || pkgMetrics?.breadth_cm || 15;
    const resolvedHeight = input.shipment.height_cm || pkgMetrics?.height_cm || 10;
    const dims = `${resolvedLength}x${resolvedBreadth}x${resolvedHeight}cm`;

    doc
      .fillColor('#52525B')
      .font('Helvetica')
      .fontSize(isThermal ? 5.5 : 7.5)
      .text('REF NO.:', x0 + padCell, y + (isThermal ? 4 : 7));
    doc
      .fillColor('#000000')
      .font('Helvetica-Bold')
      .fontSize(isThermal ? 6.5 : 8.5)
      .text(`${srOrderRef} (${srShipmentId})`, x0 + (isThermal ? 38 : 56), y + (isThermal ? 4 : 7), {
        width: w * 0.45,
      });

    doc
      .fillColor('#52525B')
      .font('Helvetica')
      .fontSize(isThermal ? 5.5 : 7.5)
      .text('LOT NO.:', x0 + w * 0.56, y + (isThermal ? 4 : 7));
    doc
      .fillColor('#000000')
      .font('Helvetica-Bold')
      .fontSize(isThermal ? 6.5 : 8.5)
      .text(input.lotNumber || 'N/A', x0 + w * 0.56 + (isThermal ? 32 : 44), y + (isThermal ? 4 : 7), {
        width: w * 0.34,
      });

    doc
      .fillColor('#52525B')
      .font('Helvetica')
      .fontSize(isThermal ? 5.5 : 7.5)
      .text('ORDER ID / PKG:', x0 + padCell, y + (isThermal ? 15 : 23));
    doc
      .fillColor('#000000')
      .font('Courier-Bold')
      .fontSize(isThermal ? 5.5 : 8)
      .text(
        `${input.order.id.slice(0, 18)} · ${weightKg} kg (${dims})`,
        x0 + (isThermal ? 58 : 82),
        y + (isThermal ? 15 : 23),
        { width: w - (isThermal ? 66 : 94) }
      );

    y += metaRowH;
    doc.moveTo(x0, y).lineTo(x0 + w, y).lineWidth(0.75).stroke('#000000');

    // Items Table (Product Name, Item/SKU Number & Quantity)
    const items = Array.isArray(input.order.order_items) ? input.order.order_items : [];
    const maxItems = isThermal ? 3 : 8;
    const visibleItems = items.slice(0, maxItems);
    const tableHeaderH = isThermal ? 13 : 20;
    const rowH = isThermal ? 12 : 18;
    const fragileInstrH = isFragile ? (isThermal ? 22 : 34) : 0;
    const deliveryInstrH = isThermal ? 24 : 40;
    const maxTableH = Math.max(
      tableHeaderH + rowH,
      availBottomH - metaRowH - fragileInstrH - deliveryInstrH - 4
    );
    const tableBodyH = Math.min(
      maxTableH - tableHeaderH,
      Math.max(rowH, visibleItems.length * rowH + (items.length > maxItems ? rowH : 0))
    );

    doc.rect(x0, y, w, tableHeaderH).fill('#000000');
    doc
      .fillColor('#FFFFFF')
      .font('Helvetica-Bold')
      .fontSize(isThermal ? 5.8 : 8)
      .text('ITEM NO. / SKU', x0 + padCell, y + (isThermal ? 3.5 : 6), { width: w * 0.28 })
      .text('PRODUCT NAME', x0 + w * 0.3, y + (isThermal ? 3.5 : 6), { width: w * 0.54 })
      .text('QTY', x0 + w - (isThermal ? 28 : 48), y + (isThermal ? 3.5 : 6), {
        width: isThermal ? 20 : 36,
        align: 'right',
      });

    let iy = y + tableHeaderH + (isThermal ? 3 : 5);
    visibleItems.forEach((item, idx) => {
      const skuText = String(item.sku || `ITEM-${idx + 1}`).slice(0, isThermal ? 14 : 22);
      const nameText = String(item.product_name || 'Item').slice(0, isThermal ? 34 : 56);
      doc
        .fillColor('#000000')
        .font('Courier-Bold')
        .fontSize(isThermal ? 5.8 : 8)
        .text(skuText, x0 + padCell, iy, { width: w * 0.28 });
      doc
        .font('Helvetica')
        .fontSize(isThermal ? 6.2 : 8.5)
        .text(nameText, x0 + w * 0.3, iy, { width: w * 0.54 });
      doc
        .font('Helvetica-Bold')
        .fontSize(isThermal ? 6.5 : 8.5)
        .text(String(item.quantity || 1), x0 + w - (isThermal ? 28 : 48), iy, {
          width: isThermal ? 20 : 36,
          align: 'right',
        });
      iy += rowH;
    });

    if (items.length > maxItems) {
      doc
        .fillColor('#3F3F46')
        .font('Helvetica-Bold')
        .fontSize(isThermal ? 5.5 : 7.5)
        .text(`+ ${items.length - maxItems} more item(s) in order ${input.order.order_number}`, x0 + padCell, iy);
    }

    y += tableHeaderH + tableBodyH + 4;
    doc.moveTo(x0, y).lineTo(x0 + w, y).lineWidth(0.75).stroke('#000000');

    // Delivery Instructions
    const instrText =
      input.deliveryInstructions ||
      String(input.order.notes || '').trim() ||
      'Deliver directly to recipient. Verify recipient identity/OTP if required by courier.';
    doc
      .fillColor('#000000')
      .font('Helvetica-Bold')
      .fontSize(isThermal ? 5.8 : 8)
      .text('DELIVERY INSTRUCTIONS:', x0 + padCell, y + (isThermal ? 3 : 6));
    doc
      .fillColor('#18181B')
      .font('Helvetica')
      .fontSize(isThermal ? 5.8 : 8)
      .text(instrText, x0 + padCell, y + (isThermal ? 11 : 17), {
        width: w - padCell * 2,
        height: deliveryInstrH - (isThermal ? 10 : 18),
      });

    y += deliveryInstrH;

    // Fragile Handling Instructions Box (only when marked fragile)
    if (isFragile) {
      doc.moveTo(x0, y).lineTo(x0 + w, y).lineWidth(0.9).stroke('#000000');
      doc
        .fillColor('#000000')
        .font('Helvetica-Bold')
        .fontSize(isThermal ? 5.8 : 8)
        .text(
          'FRAGILE HANDLING: KEEP UPRIGHT · DO NOT DROP OR STACK · DELICATE GOODS',
          x0 + padCell,
          y + (isThermal ? 4 : 8),
          { width: w - padCell * 2 }
        );
      if (!isThermal && input.fragileProductNames && input.fragileProductNames.length > 0) {
        doc
          .font('Helvetica')
          .fontSize(7.5)
          .text(
            `Fragile Item(s): ${input.fragileProductNames.slice(0, 4).join(', ')}`,
            x0 + padCell,
            y + 20,
            { width: w - padCell * 2 }
          );
      }
    }

    // Footer Strip distinguishing Official Shiprocket PDF vs VexoKart Custom vs Test Only
    doc.rect(x0, yBottom - footerH, w, footerH).fill('#000000');
    doc
      .fillColor('#FFFFFF')
      .font('Helvetica-Bold')
      .fontSize(isThermal ? 5.2 : 7.5)
      .text(
        isTestMode
          ? 'TEST ONLY · SIMULATED VEXOKART LABEL · NO REAL SHIPMENT OR AWB CREATED'
          : `VEXOKART CUSTOM COURIER LABEL (${layout.toUpperCase()}) · DISTINCT FROM OFFICIAL SHIPROCKET LABEL`,
        x0 + 4,
        yBottom - footerH + (isThermal ? 5.5 : 8.5),
        { width: w - 8, align: 'center' }
      );

    // Clear TEST ONLY Diagonal Watermark when in Safe Test Mode
    if (isTestMode) {
      doc.save();
      doc.fillColor('#000000').fillOpacity(0.14);
      doc.rotate(-34, { origin: [pageW / 2, pageH / 2] });
      doc
        .font('Helvetica-Bold')
        .fontSize(isThermal ? 32 : 58)
        .text('TEST ONLY', 0, pageH / 2 - (isThermal ? 24 : 44), {
          width: pageW + 100,
          align: 'center',
        });
      doc
        .fontSize(isThermal ? 11 : 20)
        .text('SIMULATED SHIPPING LABEL', 0, pageH / 2 + (isThermal ? 10 : 22), {
          width: pageW + 100,
          align: 'center',
        });
      doc.restore();
    }

    doc.end();
  });
}

export async function generateTestShippingLabelPdfBuffer(
  input: TestLabelPdfInput
): Promise<Buffer> {
  return generateVexoKartShippingLabelPdfBuffer({
    ...input,
    layout: input.layout || 'a4',
    isTestMode: true,
  });
}
