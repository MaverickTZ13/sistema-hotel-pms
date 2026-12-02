import { corsPreflightResponse, HttpError, jsonResponse, parsePositiveInt } from './http.js';
import {
  handleCreateUser,
  handleListUsers,
  handleLogin,
  handleMe,
} from './routes/auth.js';
import { handleGetSettings, handleUpdateSettings } from './routes/settings.js';
import {
  handleCloseCashShift,
  handleCurrentCashShift,
  handleGetBalance,
  handleGetCashShiftById,
  handleListCashShifts,
  handleOpenCashShift,
} from './routes/cashShifts.js';
import {
  handleCreateRoom,
  handleListRooms,
  handleMarkRoomAvailable,
  handleToggleRoomActive,
  handleUpdateRoom,
} from './routes/rooms.js';
import { handleGuestByDni } from './routes/guests.js';
import {
  handleAddStayGuest,
  handleCheckIn,
  handleCheckOut,
  handleGetStayById,
  handleUpdateStayGuest,
  handleUpgradeStay,
} from './routes/stays.js';
import { handleListAuditLogs } from './routes/audit.js';

function normalizePath(pathname) {
  if (pathname.length > 1 && pathname.endsWith('/')) {
    return pathname.slice(0, -1);
  }
  return pathname;
}

export async function handleApiRequest(request, env) {
  if (request.method === 'OPTIONS') {
    return corsPreflightResponse(request);
  }

  try {
    if (!env || !env.DB) {
      throw new HttpError(
        500,
        'Base de datos Cloudflare D1 (binding DB) no configurada en este entorno.'
      );
    }

    const url = new URL(request.url);
    const path = normalizePath(url.pathname);
    const method = request.method.toUpperCase();

    // Health check
    if (path === '/api/health' && method === 'GET') {
      return jsonResponse(
        {
          status: 'ok',
          runtime: 'cloudflare-pages-functions',
          database: 'cloudflare-d1',
          server_time: new Date().toISOString(),
        },
        200,
        {},
        request
      );
    }

    // Auth
    if (path === '/api/auth/login' && method === 'POST') {
      return await handleLogin(request, env);
    }
    if (path === '/api/auth/me' && method === 'GET') {
      return await handleMe(request, env);
    }
    if (path === '/api/auth/users' && method === 'GET') {
      return await handleListUsers(request, env);
    }
    if (path === '/api/auth/users' && method === 'POST') {
      return await handleCreateUser(request, env);
    }

    // Settings
    if (path === '/api/settings' && method === 'GET') {
      return await handleGetSettings(request, env);
    }
    if (path === '/api/settings' && method === 'PUT') {
      return await handleUpdateSettings(request, env);
    }

    // Cash Shifts & Balance
    if (path === '/api/cash-shifts/balance' && method === 'GET') {
      return await handleGetBalance(request, env, url);
    }
    if (path === '/api/cash-shifts/current' && method === 'GET') {
      return await handleCurrentCashShift(request, env);
    }
    if (path === '/api/cash-shifts/open' && method === 'POST') {
      return await handleOpenCashShift(request, env);
    }
    if (path === '/api/cash-shifts/close' && method === 'POST') {
      return await handleCloseCashShift(request, env);
    }
    if (path === '/api/cash-shifts' && method === 'GET') {
      return await handleListCashShifts(request, env);
    }
    const shiftIdMatch = /^\/api\/cash-shifts\/(\d+)$/.exec(path);
    if (shiftIdMatch && method === 'GET') {
      return await handleGetCashShiftById(request, env, parsePositiveInt(shiftIdMatch[1], 'ID de turno'));
    }

    // Rooms
    if (path === '/api/rooms' && method === 'GET') {
      return await handleListRooms(request, env, url);
    }
    if (path === '/api/rooms' && method === 'POST') {
      return await handleCreateRoom(request, env);
    }
    const roomActiveMatch = /^\/api\/rooms\/(\d+)\/active$/.exec(path);
    if (roomActiveMatch && method === 'PATCH') {
      return await handleToggleRoomActive(request, env, parsePositiveInt(roomActiveMatch[1], 'ID de habitación'));
    }
    const roomAvailableMatch = /^\/api\/rooms\/(\d+)\/mark-available$/.exec(path);
    if (roomAvailableMatch && method === 'POST') {
      return await handleMarkRoomAvailable(request, env, parsePositiveInt(roomAvailableMatch[1], 'ID de habitación'));
    }
    const roomIdMatch = /^\/api\/rooms\/(\d+)$/.exec(path);
    if (roomIdMatch && method === 'PUT') {
      return await handleUpdateRoom(request, env, parsePositiveInt(roomIdMatch[1], 'ID de habitación'));
    }

    // Guests
    const guestDniMatch = /^\/api\/guests\/by-dni\/([^/]+)$/.exec(path);
    if (guestDniMatch && method === 'GET') {
      return await handleGuestByDni(request, env, decodeURIComponent(guestDniMatch[1]));
    }

    // Stays
    if (path === '/api/stays/checkin' && method === 'POST') {
      return await handleCheckIn(request, env);
    }
    const stayGuestItemMatch = /^\/api\/stays\/(\d+)\/guests\/(\d+)$/.exec(path);
    if (stayGuestItemMatch && method === 'PUT') {
      return await handleUpdateStayGuest(
        request,
        env,
        parsePositiveInt(stayGuestItemMatch[1], 'ID de estadía'),
        parsePositiveInt(stayGuestItemMatch[2], 'ID de huésped')
      );
    }
    const stayGuestsMatch = /^\/api\/stays\/(\d+)\/guests$/.exec(path);
    if (stayGuestsMatch && method === 'POST') {
      return await handleAddStayGuest(request, env, parsePositiveInt(stayGuestsMatch[1], 'ID de estadía'));
    }
    const stayUpgradeMatch = /^\/api\/stays\/(\d+)\/upgrade$/.exec(path);
    if (stayUpgradeMatch && method === 'POST') {
      return await handleUpgradeStay(request, env, parsePositiveInt(stayUpgradeMatch[1], 'ID de estadía'));
    }
    const stayCheckoutMatch = /^\/api\/stays\/(\d+)\/checkout$/.exec(path);
    if (stayCheckoutMatch && method === 'POST') {
      return await handleCheckOut(request, env, parsePositiveInt(stayCheckoutMatch[1], 'ID de estadía'));
    }
    const stayIdMatch = /^\/api\/stays\/(\d+)$/.exec(path);
    if (stayIdMatch && method === 'GET') {
      return await handleGetStayById(request, env, parsePositiveInt(stayIdMatch[1], 'ID de estadía'));
    }

    // Audit (solo lectura, solo ADMIN)
    if (path === '/api/audit' && method === 'GET') {
      return await handleListAuditLogs(request, env, url);
    }

    return jsonResponse({ error: 'Ruta API no encontrada.' }, 404, {}, request);
  } catch (err) {
    if (err instanceof HttpError) {
      const payload = { error: err.message };
      if (err.code) payload.code = err.code;
      return jsonResponse(payload, err.statusCode, {}, request);
    }

    console.error('[HotelPMS Cloudflare Function Error]', err);
    return jsonResponse({ error: 'Error interno del servidor.' }, 500, {}, request);
  }
}
