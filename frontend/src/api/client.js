const TOKEN_KEY = 'hotel_pms_token';

let serverOffsetMs = 0;
let unauthorizedHandler = null;

export function setOnUnauthorized(handler) {
  unauthorizedHandler = typeof handler === 'function' ? handler : null;
}

export function getStoredToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export function getServerNowMs() {
  return Date.now() + serverOffsetMs;
}

function syncServerClock(isoTime) {
  if (!isoTime) return;
  const serverMs = new Date(isoTime).getTime();
  if (!Number.isNaN(serverMs)) {
    serverOffsetMs = serverMs - Date.now();
  }
}

export async function apiFetch(path, { method = 'GET', body = null } = {}) {
  const token = getStoredToken();
  const headers = { 'Content-Type': 'application/json' };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(path, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });

  const serverTimeHeader = res.headers.get('X-Server-Time');
  if (serverTimeHeader) {
    syncServerClock(serverTimeHeader);
  }

  const data = await res.json().catch(() => ({}));
  if (data.server_time) {
    syncServerClock(data.server_time);
  }

  if (!res.ok) {
    if (res.status === 401 && path !== '/api/auth/login' && token) {
      setStoredToken(null);
      if (unauthorizedHandler) {
        unauthorizedHandler();
      }
    }
    const error = new Error(data.error || 'Error al comunicarse con el servidor.');
    error.status = res.status;
    error.code = data.code;
    throw error;
  }

  return data;
}
