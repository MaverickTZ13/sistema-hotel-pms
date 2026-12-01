import { CATEGORY_CAPACITY, ROOM_STATUSES, VALID_CATEGORIES } from '../config.js';
import { HttpError, jsonResponse, readJsonBody } from '../http.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { buildAuditStatement } from '../services/audit.js';
import { calculateOvertimePenalty, roundMoney } from '../services/pricing.js';

function validateRoomPayload({ room_number, floor, category, hourly_rate, daily_rate }) {
  const num = String(room_number || '').trim();
  if (!num) return { error: 'El número de habitación es obligatorio.' };

  const floorNum = Number(floor);
  if (!Number.isInteger(floorNum) || floorNum < 1 || floorNum > 99) {
    return { error: 'El piso debe ser un número entero válido (mayor o igual a 1).' };
  }

  if (!VALID_CATEGORIES.includes(category)) {
    return {
      error: `Categoría inválida. Valores permitidos: ${VALID_CATEGORIES.join(', ')}.`,
    };
  }

  // RF-2.2 / HU-2.2: Tarifario dual obligatorio (> 0)
  const hRate = Number(hourly_rate);
  const dRate = Number(daily_rate);
  if (!Number.isFinite(hRate) || hRate <= 0) {
    return { error: 'La tarifa por hora es obligatoria y debe ser mayor a cero.' };
  }
  if (!Number.isFinite(dRate) || dRate <= 0) {
    return { error: 'La tarifa por día es obligatoria y debe ser mayor a cero.' };
  }

  // RF-2.3 / HU-2.3: Capacidad fija e inmutable derivada de la categoría
  return {
    data: {
      room_number: num,
      floor: floorNum,
      category,
      max_capacity: CATEGORY_CAPACITY[category],
      hourly_rate: roundMoney(hRate),
      daily_rate: roundMoney(dRate),
    },
  };
}

// GET /api/rooms
export async function handleListRooms(request, env, url) {
  const user = await authenticate(request, env);
  const includeInactive = url.searchParams.get('include_inactive') === 'true' && user.role === 'ADMIN';
  const now = new Date();

  const [settingsRes, roomsRes, activeStaysRes, activeGuestsRes, activePaymentsRes] =
    await env.DB.batch([
      env.DB.prepare('SELECT key, value FROM settings'),
      env.DB.prepare(
        `SELECT * FROM rooms
         ${includeInactive ? '' : 'WHERE active = 1'}
         ORDER BY floor ASC, CAST(room_number AS INTEGER) ASC, room_number ASC`
      ),
      env.DB.prepare(
        `SELECT s.*, u.full_name AS created_by_name
         FROM stays s
         JOIN users u ON u.id = s.created_by
         WHERE s.status = 'ACTIVE'`
      ),
      env.DB.prepare(
        `SELECT sg.stay_id, g.id, g.dni, g.first_name, g.last_name, g.birth_date, sg.is_titular
         FROM stay_guests sg
         JOIN stays s ON s.id = sg.stay_id
         JOIN guests g ON g.id = sg.guest_id
         WHERE s.status = 'ACTIVE'
         ORDER BY sg.is_titular DESC, g.id ASC`
      ),
      env.DB.prepare(
        `SELECT p.stay_id, COALESCE(SUM(p.amount), 0) AS total_paid
         FROM payments p
         JOIN stays s ON s.id = p.stay_id
         WHERE s.status = 'ACTIVE'
         GROUP BY p.stay_id`
      ),
    ]);

  const settingsMap = Object.fromEntries((settingsRes.results || []).map((r) => [r.key, r.value]));
  const settings = {
    hotel_name: settingsMap.hotel_name || 'Hotel Pacífico Real',
    cutoff_time: settingsMap.cutoff_time || '12:00',
    tolerance_minutes: Number(settingsMap.tolerance_minutes ?? 15),
  };

  const guestsByStayId = new Map();
  for (const row of activeGuestsRes.results || []) {
    const list = guestsByStayId.get(row.stay_id) || [];
    list.push({
      id: row.id,
      dni: row.dni,
      first_name: row.first_name,
      last_name: row.last_name,
      birth_date: row.birth_date,
      is_titular: row.is_titular,
    });
    guestsByStayId.set(row.stay_id, list);
  }

  const paidByStayId = new Map();
  for (const row of activePaymentsRes.results || []) {
    paidByStayId.set(row.stay_id, roundMoney(row.total_paid));
  }

  const stayByRoomId = new Map();
  for (const stay of activeStaysRes.results || []) {
    const penalty = calculateOvertimePenalty({
      expectedCheckOutAt: stay.expected_check_out_at,
      hourlyRate: stay.hourly_rate_snapshot,
      toleranceMinutes: settings.tolerance_minutes,
      now,
    });

    stayByRoomId.set(stay.room_id, {
      ...stay,
      guests: guestsByStayId.get(stay.id) || [],
      amount_paid: paidByStayId.get(stay.id) || 0,
      penalty,
    });
  }

  const enrichedRooms = (roomsRes.results || []).map((room) => ({
    ...room,
    active_stay: stayByRoomId.get(room.id) || null,
  }));

  return jsonResponse({
    rooms: enrichedRooms,
    settings,
    server_time: now.toISOString(),
  });
}

// POST /api/rooms (solo ADMIN) — RF-2.1 / HU-2.1 + HU-2.2 + HU-2.3
export async function handleCreateRoom(request, env) {
  const user = await authenticate(request, env);
  requireRole(user, 'ADMIN');

  const body = await readJsonBody(request);
  const parsed = validateRoomPayload(body);
  if (parsed.error) {
    throw new HttpError(400, parsed.error);
  }

  const { room_number, floor, category, max_capacity, hourly_rate, daily_rate } = parsed.data;
  const dup = await env.DB.prepare('SELECT id FROM rooms WHERE room_number = ?')
    .bind(room_number)
    .first();
  if (dup) {
    throw new HttpError(409, `Ya existe una habitación registrada con el número ${room_number}.`);
  }

  const now = new Date().toISOString();
  const auditDetails = `Creó Hab. ${room_number} (Piso ${floor}, ${category}, máx ${max_capacity} pers., S/ ${hourly_rate}/h, S/ ${daily_rate}/día).`;

  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO rooms (room_number, floor, category, max_capacity, hourly_rate, daily_rate, status, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'DISPONIBLE', 1, ?, ?)`
      ).bind(room_number, floor, category, max_capacity, hourly_rate, daily_rate, now, now),
      env.DB.prepare(
        `INSERT INTO audit_logs (user_id, username, user_role, room_id, room_number, action, details, created_at)
         SELECT ?, ?, ?, id, room_number, 'CREAR_HABITACION', ?, ?
         FROM rooms
         WHERE room_number = ?`
      ).bind(user.id, user.username, user.role, auditDetails, now, room_number),
    ]);
  } catch (err) {
    if (String(err?.message || '').includes('UNIQUE')) {
      throw new HttpError(409, `Ya existe una habitación registrada con el número ${room_number}.`);
    }
    throw err;
  }

  const room = await env.DB.prepare('SELECT * FROM rooms WHERE room_number = ?')
    .bind(room_number)
    .first();

  return jsonResponse({ room }, 201);
}

// PUT /api/rooms/:id (solo ADMIN) — RF-2.1 / HU-2.1 + HU-2.2 + HU-2.3
export async function handleUpdateRoom(request, env, idParam) {
  const user = await authenticate(request, env);
  requireRole(user, 'ADMIN');

  const roomId = Number(idParam);
  const existing = await env.DB.prepare('SELECT * FROM rooms WHERE id = ?').bind(roomId).first();
  if (!existing) {
    throw new HttpError(404, 'Habitación no encontrada.');
  }

  const body = await readJsonBody(request);
  const parsed = validateRoomPayload(body);
  if (parsed.error) {
    throw new HttpError(400, parsed.error);
  }

  const { room_number, floor, category, max_capacity, hourly_rate, daily_rate } = parsed.data;

  if (existing.status === ROOM_STATUSES.OCUPADA && category !== existing.category) {
    throw new HttpError(
      409,
      'No se puede cambiar la categoría de una habitación mientras está Ocupada.'
    );
  }

  const dup = await env.DB.prepare('SELECT id FROM rooms WHERE room_number = ? AND id != ?')
    .bind(room_number, roomId)
    .first();
  if (dup) {
    throw new HttpError(409, `Ya existe otra habitación con el número ${room_number}.`);
  }

  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE rooms
       SET room_number = ?, floor = ?, category = ?, max_capacity = ?, hourly_rate = ?, daily_rate = ?, updated_at = ?
       WHERE id = ?`
    ).bind(room_number, floor, category, max_capacity, hourly_rate, daily_rate, now, roomId),
    buildAuditStatement(env.DB, {
      user,
      roomId,
      roomNumber: room_number,
      action: 'EDITAR_HABITACION',
      details: `Editó Hab. ${room_number} (Piso ${floor}, ${category}, S/ ${hourly_rate}/h, S/ ${daily_rate}/día). Tarifas aplican solo a nuevos check-in.`,
      createdAt: now,
    }),
  ]);

  const updated = await env.DB.prepare('SELECT * FROM rooms WHERE id = ?').bind(roomId).first();
  return jsonResponse({ room: updated });
}

// PATCH /api/rooms/:id/active (solo ADMIN) — RF-2.1 / HU-2.1
export async function handleToggleRoomActive(request, env, idParam) {
  const user = await authenticate(request, env);
  requireRole(user, 'ADMIN');

  const roomId = Number(idParam);
  const existing = await env.DB.prepare('SELECT * FROM rooms WHERE id = ?').bind(roomId).first();
  if (!existing) {
    throw new HttpError(404, 'Habitación no encontrada.');
  }

  const body = await readJsonBody(request);
  const desiredActive = body?.active ? 1 : 0;
  if (desiredActive === 0 && existing.status === ROOM_STATUSES.OCUPADA) {
    throw new HttpError(
      409,
      'No se puede desactivar una habitación mientras su estado sea Ocupada.'
    );
  }

  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare('UPDATE rooms SET active = ?, updated_at = ? WHERE id = ?').bind(
      desiredActive,
      now,
      roomId
    ),
    buildAuditStatement(env.DB, {
      user,
      roomId,
      roomNumber: existing.room_number,
      action: desiredActive ? 'ACTIVAR_HABITACION' : 'DESACTIVAR_HABITACION',
      details: `${desiredActive ? 'Reactivó' : 'Desactivó'} la Hab. ${existing.room_number}.`,
      createdAt: now,
    }),
  ]);

  const updated = await env.DB.prepare('SELECT * FROM rooms WHERE id = ?').bind(roomId).first();
  return jsonResponse({ room: updated });
}

// POST /api/rooms/:id/mark-available — RF-2.4 / HU-2.4
export async function handleMarkRoomAvailable(request, env, idParam) {
  const user = await authenticate(request, env);

  const roomId = Number(idParam);
  const room = await env.DB.prepare('SELECT * FROM rooms WHERE id = ? AND active = 1')
    .bind(roomId)
    .first();

  if (!room) {
    throw new HttpError(404, 'Habitación no encontrada o inactiva.');
  }

  if (room.status !== ROOM_STATUSES.EN_LIMPIEZA) {
    throw new HttpError(
      409,
      `Transición de estado inválida. Solo se puede pasar a Disponible desde 'En Limpieza' (estado actual: ${room.status}).`
    );
  }

  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare('UPDATE rooms SET status = ?, updated_at = ? WHERE id = ? AND status = ?').bind(
      ROOM_STATUSES.DISPONIBLE,
      now,
      roomId,
      ROOM_STATUSES.EN_LIMPIEZA
    ),
    buildAuditStatement(env.DB, {
      user,
      roomId,
      roomNumber: room.room_number,
      action: 'CAMBIO_ESTADO_DISPONIBLE',
      details: `${user.full_name} confirmó limpieza y marcó Hab. ${room.room_number} como Disponible.`,
      createdAt: now,
    }),
  ]);

  const updated = await env.DB.prepare('SELECT * FROM rooms WHERE id = ?').bind(roomId).first();
  return jsonResponse({ room: updated });
}
