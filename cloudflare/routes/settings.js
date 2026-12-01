import { HttpError, jsonResponse, readJsonBody } from '../http.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { buildAuditStatement } from '../services/audit.js';
import { getHotelSettings } from '../services/pricing.js';

// GET /api/settings
export async function handleGetSettings(request, env) {
  await authenticate(request, env);
  const settings = await getHotelSettings(env.DB);
  return jsonResponse({ settings, server_time: new Date().toISOString() });
}

// PUT /api/settings (solo ADMIN)
export async function handleUpdateSettings(request, env) {
  const user = await authenticate(request, env);
  requireRole(user, 'ADMIN');

  const { hotel_name, cutoff_time, tolerance_minutes } = await readJsonBody(request);

  if (cutoff_time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(cutoff_time))) {
    throw new HttpError(
      400,
      'La hora de corte debe tener formato HH:MM (ej. 12:00 o 13:00).'
    );
  }

  if (tolerance_minutes !== undefined) {
    const tol = Number(tolerance_minutes);
    if (!Number.isInteger(tol) || tol < 0 || tol > 120) {
      throw new HttpError(
        400,
        'El margen de tolerancia debe ser un entero entre 0 y 120 minutos.'
      );
    }
  }

  const current = await getHotelSettings(env.DB);
  const nextSettings = {
    hotel_name: hotel_name && String(hotel_name).trim() ? String(hotel_name).trim() : current.hotel_name,
    cutoff_time: cutoff_time !== undefined ? String(cutoff_time) : current.cutoff_time,
    tolerance_minutes:
      tolerance_minutes !== undefined ? Number(tolerance_minutes) : current.tolerance_minutes,
  };

  const now = new Date().toISOString();
  const upsertSql = `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`;

  const statements = [];
  if (hotel_name && String(hotel_name).trim()) {
    statements.push(env.DB.prepare(upsertSql).bind('hotel_name', nextSettings.hotel_name, now));
  }
  if (cutoff_time !== undefined) {
    statements.push(env.DB.prepare(upsertSql).bind('cutoff_time', nextSettings.cutoff_time, now));
  }
  if (tolerance_minutes !== undefined) {
    statements.push(
      env.DB.prepare(upsertSql).bind('tolerance_minutes', String(nextSettings.tolerance_minutes), now)
    );
  }

  statements.push(
    buildAuditStatement(env.DB, {
      user,
      action: 'ACTUALIZAR_CONFIGURACION',
      details: `Configuración actualizada: hora de corte ${nextSettings.cutoff_time}, tolerancia ${nextSettings.tolerance_minutes} min.`,
      createdAt: now,
    })
  );

  await env.DB.batch(statements);

  const updated = await getHotelSettings(env.DB);
  return jsonResponse({ settings: updated });
}
