import { Router } from 'express';
import { CATEGORY_CAPACITY, ROOM_STATUSES, VALID_CATEGORIES } from '../config.js';
import { getDb, runTransaction } from '../db/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { logAudit } from '../services/audit.js';
import { getHotelSettings, calculateOvertimePenalty, roundMoney } from '../services/pricing.js';

const router = Router();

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

// Lista habitaciones (para Dashboard incluye estadía activa, huéspedes y alertas en tiempo real)
router.get('/', authenticate, (req, res) => {
  const db = getDb();
  const includeInactive = req.query.include_inactive === 'true' && req.user.role === 'ADMIN';
  const settings = getHotelSettings(db);
  const now = new Date();

  const rooms = db
    .prepare(
      `SELECT * FROM rooms
       ${includeInactive ? '' : 'WHERE active = 1'}
       ORDER BY floor ASC, CAST(room_number AS INTEGER) ASC, room_number ASC`
    )
    .all();

  const activeStays = db
    .prepare(
      `SELECT s.*, u.full_name AS created_by_name
       FROM stays s
       JOIN users u ON u.id = s.created_by
       WHERE s.status = 'ACTIVE'`
    )
    .all();

  const stayByRoomId = new Map();
  for (const stay of activeStays) {
    const guests = db
      .prepare(
        `SELECT g.id, g.dni, g.first_name, g.last_name, g.birth_date, sg.is_titular
         FROM stay_guests sg
         JOIN guests g ON g.id = sg.guest_id
         WHERE sg.stay_id = ?
         ORDER BY sg.is_titular DESC, g.id ASC`
      )
      .all(stay.id);

    const paidRow = db
      .prepare('SELECT COALESCE(SUM(amount), 0) AS total_paid FROM payments WHERE stay_id = ?')
      .get(stay.id);

    const penalty = calculateOvertimePenalty({
      expectedCheckOutAt: stay.expected_check_out_at,
      hourlyRate: stay.hourly_rate_snapshot,
      toleranceMinutes: settings.tolerance_minutes,
      now,
    });

    stayByRoomId.set(stay.room_id, {
      ...stay,
      guests,
      amount_paid: roundMoney(paidRow.total_paid),
      penalty,
    });
  }

  const enrichedRooms = rooms.map((room) => ({
    ...room,
    active_stay: stayByRoomId.get(room.id) || null,
  }));

  res.json({
    rooms: enrichedRooms,
    settings,
    server_time: now.toISOString(),
  });
});

// RF-2.1 / HU-2.1 + HU-2.2 + HU-2.3: Crear habitación (Admin)
router.post('/', authenticate, requireRole('ADMIN'), (req, res) => {
  const parsed = validateRoomPayload(req.body || {});
  if (parsed.error) {
    return res.status(400).json({ error: parsed.error });
  }

  const db = getDb();
  const { room_number, floor, category, max_capacity, hourly_rate, daily_rate } = parsed.data;
  const dup = db.prepare('SELECT id FROM rooms WHERE room_number = ?').get(room_number);
  if (dup) {
    return res.status(409).json({ error: `Ya existe una habitación registrada con el número ${room_number}.` });
  }

  const now = new Date().toISOString();
  const room = runTransaction(db, () => {
    const result = db
      .prepare(
        `INSERT INTO rooms (room_number, floor, category, max_capacity, hourly_rate, daily_rate, status, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'DISPONIBLE', 1, ?, ?)`
      )
      .run(room_number, floor, category, max_capacity, hourly_rate, daily_rate, now, now);

    const roomId = Number(result.lastInsertRowid);
    logAudit(db, {
      user: req.user,
      roomId,
      roomNumber: room_number,
      action: 'CREAR_HABITACION',
      details: `Creó Hab. ${room_number} (Piso ${floor}, ${category}, máx ${max_capacity} pers., S/ ${hourly_rate}/h, S/ ${daily_rate}/día).`,
    });
    return db.prepare('SELECT * FROM rooms WHERE id = ?').get(roomId);
  });

  return res.status(201).json({ room });
});

// RF-2.1 / HU-2.1 + HU-2.2 + HU-2.3: Editar habitación (Admin)
router.put('/:id', authenticate, requireRole('ADMIN'), (req, res) => {
  const db = getDb();
  const roomId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM rooms WHERE id = ?').get(roomId);
  if (!existing) {
    return res.status(404).json({ error: 'Habitación no encontrada.' });
  }

  const parsed = validateRoomPayload(req.body || {});
  if (parsed.error) {
    return res.status(400).json({ error: parsed.error });
  }

  const { room_number, floor, category, max_capacity, hourly_rate, daily_rate } = parsed.data;

  // Si está ocupada, no permitimos cambiar categoría que reduzca aforo ni duplicar número
  if (existing.status === ROOM_STATUSES.OCUPADA && category !== existing.category) {
    return res.status(409).json({
      error: 'No se puede cambiar la categoría de una habitación mientras está Ocupada.',
    });
  }

  const dup = db
    .prepare('SELECT id FROM rooms WHERE room_number = ? AND id != ?')
    .get(room_number, roomId);
  if (dup) {
    return res.status(409).json({ error: `Ya existe otra habitación con el número ${room_number}.` });
  }

  const now = new Date().toISOString();
  const updated = runTransaction(db, () => {
    db.prepare(
      `UPDATE rooms
       SET room_number = ?, floor = ?, category = ?, max_capacity = ?, hourly_rate = ?, daily_rate = ?, updated_at = ?
       WHERE id = ?`
    ).run(room_number, floor, category, max_capacity, hourly_rate, daily_rate, now, roomId);

    logAudit(db, {
      user: req.user,
      roomId,
      roomNumber: room_number,
      action: 'EDITAR_HABITACION',
      details: `Editó Hab. ${room_number} (Piso ${floor}, ${category}, S/ ${hourly_rate}/h, S/ ${daily_rate}/día). Tarifas aplican solo a nuevos check-in.`,
    });

    return db.prepare('SELECT * FROM rooms WHERE id = ?').get(roomId);
  });

  return res.json({ room: updated });
});

// RF-2.1 / HU-2.1: Desactivar / reactivar habitación (prohibido si está Ocupada)
router.patch('/:id/active', authenticate, requireRole('ADMIN'), (req, res) => {
  const db = getDb();
  const roomId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM rooms WHERE id = ?').get(roomId);
  if (!existing) {
    return res.status(404).json({ error: 'Habitación no encontrada.' });
  }

  const desiredActive = req.body?.active ? 1 : 0;
  if (desiredActive === 0 && existing.status === ROOM_STATUSES.OCUPADA) {
    return res.status(409).json({
      error: 'No se puede desactivar una habitación mientras su estado sea Ocupada.',
    });
  }

  const now = new Date().toISOString();
  const updated = runTransaction(db, () => {
    db.prepare('UPDATE rooms SET active = ?, updated_at = ? WHERE id = ?').run(
      desiredActive,
      now,
      roomId
    );
    logAudit(db, {
      user: req.user,
      roomId,
      roomNumber: existing.room_number,
      action: desiredActive ? 'ACTIVAR_HABITACION' : 'DESACTIVAR_HABITACION',
      details: `${desiredActive ? 'Reactivó' : 'Desactivó'} la Hab. ${existing.room_number}.`,
    });
    return db.prepare('SELECT * FROM rooms WHERE id = ?').get(roomId);
  });

  return res.json({ room: updated });
});

// RF-2.4 / HU-2.4: Transición estricta En Limpieza -> Disponible (confirmación manual del personal)
router.post('/:id/mark-available', authenticate, (req, res) => {
  const db = getDb();
  const roomId = Number(req.params.id);
  const room = db.prepare('SELECT * FROM rooms WHERE id = ? AND active = 1').get(roomId);

  if (!room) {
    return res.status(404).json({ error: 'Habitación no encontrada o inactiva.' });
  }

  if (room.status !== ROOM_STATUSES.EN_LIMPIEZA) {
    return res.status(409).json({
      error: `Transición de estado inválida. Solo se puede pasar a Disponible desde 'En Limpieza' (estado actual: ${room.status}).`,
    });
  }

  const now = new Date().toISOString();
  const updated = runTransaction(db, () => {
    db.prepare('UPDATE rooms SET status = ?, updated_at = ? WHERE id = ?').run(
      ROOM_STATUSES.DISPONIBLE,
      now,
      roomId
    );

    logAudit(db, {
      user: req.user,
      roomId,
      roomNumber: room.room_number,
      action: 'CAMBIO_ESTADO_DISPONIBLE',
      details: `${req.user.full_name} confirmó limpieza y marcó Hab. ${room.room_number} como Disponible.`,
    });

    return db.prepare('SELECT * FROM rooms WHERE id = ?').get(roomId);
  });

  return res.json({ room: updated });
});

export default router;
