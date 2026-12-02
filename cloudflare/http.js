export class HttpError extends Error {
  constructor(statusCode, message, code = undefined) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function resolveAllowedOrigin(request) {
  const origin = request?.headers?.get('origin');
  if (!origin) return null;

  try {
    const reqOrigin = new URL(request.url).origin;
    if (origin === reqOrigin) return origin;
    const parsed = new URL(origin);
    if (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'sistema-hotel-pms.pages.dev' ||
      parsed.hostname.endsWith('.sistema-hotel-pms.pages.dev')
    ) {
      return origin;
    }
  } catch {
    return null;
  }
  return null;
}

export function buildBaseHeaders(extraHeaders = {}, request = null) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Server-Time': new Date().toISOString(),
    // Hardening HTTP: evitar caché de datos sensibles (DNIs, JWT, caja) y ataques XSS/clickjacking
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    Pragma: 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Expose-Headers': 'X-Server-Time',
    ...extraHeaders,
  };

  const allowedOrigin = resolveAllowedOrigin(request);
  if (allowedOrigin) {
    headers['Access-Control-Allow-Origin'] = allowedOrigin;
    headers.Vary = 'Origin';
  }

  return headers;
}

export function jsonResponse(data, status = 200, extraHeaders = {}, request = null) {
  return new Response(JSON.stringify(data), {
    status,
    headers: buildBaseHeaders(extraHeaders, request),
  });
}

export function corsPreflightResponse(request = null) {
  return new Response(null, {
    status: 204,
    headers: buildBaseHeaders({}, request),
  });
}

export function parsePositiveInt(raw, fieldName = 'ID') {
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new HttpError(400, `${fieldName} inválido.`);
  }
  return num;
}

export async function readJsonBody(request) {
  const contentLength = request.headers.get('content-length');
  if (contentLength && Number(contentLength) > 1024 * 1024) {
    throw new HttpError(413, 'El cuerpo de la solicitud excede el límite permitido (1 MB).');
  }

  const raw = await request.text();
  if (!raw || !raw.trim()) {
    return {};
  }
  if (raw.length > 1024 * 1024) {
    throw new HttpError(413, 'El cuerpo de la solicitud excede el límite permitido (1 MB).');
  }

  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw new HttpError(400, 'Cuerpo JSON inválido.');
  }
}
