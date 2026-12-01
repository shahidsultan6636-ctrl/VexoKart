import type { NextFunction, Request, Response } from 'express';

const RATE_BUCKETS = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(options: { windowMs: number; max: number; prefix: string }) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip =
      (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ||
      req.socket.remoteAddress ||
      'unknown';
    const key = `${options.prefix}:${ip}`;
    const now = Date.now();
    const existing = RATE_BUCKETS.get(key);

    if (!existing || existing.resetAt <= now) {
      RATE_BUCKETS.set(key, { count: 1, resetAt: now + options.windowMs });
      return next();
    }

    if (existing.count >= options.max) {
      const retryAfter = Math.ceil((existing.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        error: 'Too many requests. Please wait a moment and try again.',
        retryAfterSeconds: retryAfter,
      });
    }

    existing.count += 1;
    return next();
  };
}

export function securityHeaders(_req: Request, res: Response, next: NextFunction) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), camera=(), microphone=()');
  next();
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
}

export function isValidIndianPhone(phone: string): boolean {
  return /^[6-9][0-9]{9}$/.test(phone.trim());
}

export function isValidIndianPincode(pincode: string): boolean {
  return /^[1-9][0-9]{5}$/.test(pincode.trim());
}

export function sanitizeText(value: unknown, maxLength = 200): string {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/[<>]/g, '').slice(0, maxLength);
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

export function isSafeHttpUrl(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed.startsWith('/src/assets/')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function verifyImageMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (buffer.length < 12) return false;
  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    );
  }
  if (mimeType === 'image/webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

const POSTAL_ZONES: Record<string, string> = {
  '1': 'North India (Delhi, Haryana, Punjab, HP, J&K)',
  '2': 'North-Central India (Uttar Pradesh, Uttarakhand)',
  '3': 'West India (Rajasthan, Gujarat, Daman & Diu)',
  '4': 'West-Central India (Maharashtra, Goa, MP, Chhattisgarh)',
  '5': 'South-Central India (Telangana, Andhra Pradesh, Karnataka)',
  '6': 'South India (Tamil Nadu, Kerala, Puducherry)',
  '7': 'East & Northeast India (West Bengal, Odisha, Assam & NE)',
  '8': 'East India (Bihar, Jharkhand)',
  '9': 'Army Postal Service (APS)',
};

export function describeIndianPostalZone(pincode: string): string {
  const firstDigit = pincode.trim().charAt(0);
  return POSTAL_ZONES[firstDigit] || 'India';
}
