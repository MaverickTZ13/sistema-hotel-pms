export class HttpError extends Error {
  constructor(statusCode, message, code = undefined) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function buildBaseHeaders(extraHeaders = {}) {
  return {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Server-Time': new Date().toISOString(),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Expose-Headers': 'X-Server-Time',
    ...extraHeaders,
  };
}

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: buildBaseHeaders(extraHeaders),
  });
}

export function corsPreflightResponse() {
  return new Response(null, {
    status: 204,
    headers: buildBaseHeaders(),
  });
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
