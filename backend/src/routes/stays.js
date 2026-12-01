import { Router } from 'express';
import {
  CATEGORY_CAPACITY,
  PAYMENT_METHODS,
  ROOM_STATUSES,
  STAY_MODALITIES,
} from '../config.js';
import { getDb, runTransaction } from '../db/database.js';
import { authenticate } from '../middleware/auth.js';
import { logAudit } from '../services/audit.js';
import {
  calculateAgeServerSide,
  calculateExpectedCheckOut,
  calculateOvertimePenalty,
  getHotelSettings,
  roundMoney,
} from '../services/pricing.js';

const router = Router();

function getOpenShiftForUser(db, userId) {
  return db
    .prepare(`SELECT * FROM cash_shifts WHERE user_id = ? AND status = 'OPEN' ORDER BY id DESC LIMIT 1`)
    .get(userId);
}

function getStayFullDetails(db, stayId) {
  const stay = db
    .prepare(
      `SELECT s.*, r.room_number, r.floor, r.category, r.max_capacity,
              r.hourly_rate AS current_room_hourly_rate,
              r.daily_rate AS current_room_daily_rate,
              u1.full_name AS created_by_name,
              u2.full_name AS closed_by_name
       FROM stays s
       JOIN rooms r ON r.id = s.room_id
       JOIN users u1 ON u1.id = s.created_by
       LEFT JOIN users u2 ON u2.id = s.closed_by
       WHERE s.id = ?`
    )
    .get(stayId);

  if (!stay) return null;

  const guests = db
    .prepare(
      `SELECT g.id, g.dni, g.first_name, g.last_name, g.birth_date, sg.is_titular
       FROM stay_guests sg
       JOIN guests g ON g.id = sg.guest_id
       WHERE sg.stay_id = ?
       ORDER BY sg.is_titular DESC, g.id ASC`
    )
    .all(stayId);

  const payments = db
    .prepare(
      `SELECT p.id, p.concept, p.method, p.amount, p.created_at, p.cash_shift_id, u.full_name AS user_name
       FROM payments p
       JOIN users u ON u.id = p.user_id
       WHERE p.stay_id = ?
       ORDER BY p.created_at ASC`
    )
    .all(stayId);

  const totalPaid = roundMoney(payments.reduce((acc, p) => acc + Number(p.amount), 0));

  return {
    ...stay,
    guests,
    payments,
    amount_paid: totalPaid,
  };
}

// RF-3.1, RF-3.2, RF-3.3, RF-4.1, RF-4.2, RF-4.3 + RF-1.3 (caja abierta obligatoria)
router.post('/checkin', authenticate, (req, res) => {
  const { room_id, modality, quantity, payment_method, guests } = req.body || {};
  const db = getDb();
  const now = new Date();
  const nowIso = now.toISOString();

  // HU-1.3: Bloquea Check-in si el usuario no tiene un turno de caja abierto
  const activeShift = getOpenShiftForUser(db, req.user.id);
  if (!activeShift) {
    return res.status(409).json({
      error: 'Debe realizar la Apertura de Caja antes de registrar un Check-in o cobro.',
      code: 'CASH_SHIFT_REQUIRED',
    });
  }

  const room = db.prepare('SELECT * FROM rooms WHERE id = ? AND active = 1').get(Number(room_id));
  if (!room) {
    return res.status(404).json({ error: 'Habitación no encontrada o inactiva.' });
  }

  // HU-2.4: Solo se puede hacer check-in si la habitación está en estado DISPONIBLE
  if (room.status !== ROOM_STATUSES.DISPONIBLE) {
    return res.status(409).json({
      error: `La habitación ${room.room_number} no está Disponible (estado actual: ${room.status}).`,
    });
  }

  // HU-4.1: Modalidad y cantidad obligatorias
  if (!STAY_MODALITIES.includes(modality)) {
    return res.status(400).json({ error: 'Debe seleccionar una modalidad válida: HORAS o DIAS.' });
  }
  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty <= 0) {
    return res.status(400).json({ error: 'La cantidad de horas o días debe ser un entero mayor a cero.' });
  }
  if (!PAYMENT_METHODS.includes(payment_method)) {
    return res.status(400).json({ error: 'Debe seleccionar un método de pago válido (EFECTIVO, YAPE_PLIN o TARJETA).' });
  }

  // HU-3.3 / RF-2.3: Candado de congruencia habitacional (validación estricta en backend)
  if (!Array.isArray(guests) || guests.length === 0) {
    return res.status(400).json({ error: 'Debe registrar al menos los datos del huésped titular.' });
  }
  const allowedMax = CATEGORY_CAPACITY[room.category];
  if (guests.length > allowedMax) {
    return res.status(400).json({
      error: `Error de incongruencia habitacional: una habitación ${room.category} admite máximo ${allowedMax} persona(s) sin excepciones (se enviaron ${guests.length}).`,
      code: 'CAPACITY_MISMATCH',
    });
  }

  // HU-3.1 & HU-3.2: Validación estricta de DNI (8 dígitos), sin duplicados, y mayoría de edad contra fecha del servidor
  const seenDnis = new Set();
  const normalizedGuests = [];
  for (let i = 0; i < guests.length; i += 1) {
    const g = guests[i] || {};
    const label = i === 0 ? 'titular' : `acompañante #${i}`;
    const dni = String(g.dni || '').trim();
    const firstName = String(g.first_name || '').trim();
    const lastName = String(g.last_name || '').trim();
    const birthDate = String(g.birth_date || '').trim();

    if (!/^\d{8}$/.test(dni)) {
      return res.status(400).json({
        error: `El DNI del ${label} es obligatorio y debe tener exactamente 8 dígitos numéricos.`,
      });
    }
    if (seenDnis.has(dni)) {
      return res.status(400).json({
        error: `El DNI ${dni} está duplicado dentro del mismo Check-in.`,
      });
    }
    seenDnis.add(dni);

    if (!firstName || !lastName) {
      return res.status(400).json({
        error: `Nombres y apellidos son obligatorios para el ${label} (DNI ${dni}).`,
      });
    }
    if (!birthDate) {
      return res.status(400).json({
        error: `La fecha de nacimiento es obligatoria para el ${label} (DNI ${dni}).`,
      });
    }

    const age = calculateAgeServerSide(birthDate, now);
    if (age === null || age < 0 || age > 130) {
      return res.status(400).json({
        error: `Fecha de nacimiento inválida para el ${label} (DNI ${dni}).`,
      });
    }
    if (age < 18) {
      return res.status(400).json({
        error: `BLOQUEO LEGAL: El ${label} (DNI ${dni}, ${age} años según fecha del servidor) es menor de 18 años. No se permite completar el Check-in.`,
        code: 'UNDERAGE_BLOCKED',
      });
    }

    // Verificar si el DNI ya está hospedado activamente en otra habitación
    const activeElsewhere = db
      .prepare(
        `SELECT r.room_number
         FROM stay_guests sg
         JOIN guests gu ON gu.id = sg.guest_id
         JOIN stays st ON st.id = sg.stay_id
         JOIN rooms r ON r.id = st.room_id
         WHERE gu.dni = ? AND st.status = 'ACTIVE'
         LIMIT 1`
      )
      .get(dni);
    if (activeElsewhere) {
      return res.status(409).json({
        error: `El huésped con DNI ${dni} ya se encuentra hospedado actualmente en la Hab. ${activeElsewhere.room_number}.`,
      });
    }

    normalizedGuests.push({
      dni,
      first_name: firstName,
      last_name: lastName,
      birth_date: birthDate,
      is_titular: i === 0 ? 1 : 0,
    });
  }

  const settings = getHotelSettings(db);
  const unitRate = modality === 'HORAS' ? room.hourly_rate : room.daily_rate;
  const baseAmount = roundMoney(unitRate * qty);
  const expectedOut = calculateExpectedCheckOut({
    modality,
    quantity: qty,
    checkInDate: now,
    cutoffTime: settings.cutoff_time,
  });

  const stayId = runTransaction(db, () => {
    // Re-verificación atómica de estado dentro de la transacción (evita race conditions)
    const freshRoom = db.prepare('SELECT status FROM rooms WHERE id = ?').get(room.id);
    if (!freshRoom || freshRoom.status !== ROOM_STATUSES.DISPONIBLE) {
      const err = new Error(`La habitación ${room.room_number} ya no se encuentra Disponible.`);
      err.statusCode = 409;
      throw err;
    }

    // Insertar estadía congelando tarifas vigentes (HU-2.2)
    const stayRes = db
      .prepare(
        `INSERT INTO stays (
           room_id, status, modality, quantity,
           hourly_rate_snapshot, daily_rate_snapshot,
           check_in_at, expected_check_out_at,
           base_amount, extra_hours, overtime_amount, total_amount,
           upgraded_from_hours, created_by, created_at
         )
         VALUES (?, 'ACTIVE', ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 0, ?, ?)`
      )
      .run(
        room.id,
        modality,
        qty,
        room.hourly_rate,
        room.daily_rate,
        nowIso,
        expectedOut.toISOString(),
        baseAmount,
        baseAmount,
        req.user.id,
        nowIso
      );

    const createdStayId = Number(stayRes.lastInsertRowid);

    // Upsert de clientes frecuentes y vinculación a la estadía
    const findGuest = db.prepare('SELECT id FROM guests WHERE dni = ?');
    const insertGuest = db.prepare(
      `INSERT INTO guests (dni, first_name, last_name, birth_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    const updateGuest = db.prepare(
      `UPDATE guests SET first_name = ?, last_name = ?, birth_date = ?, updated_at = ? WHERE id = ?`
    );
    const linkGuest = db.prepare(
      `INSERT INTO stay_guests (stay_id, guest_id, is_titular) VALUES (?, ?, ?)`
    );

    for (const g of normalizedGuests) {
      const existing = findGuest.get(g.dni);
      let guestId;
      if (existing) {
        guestId = existing.id;
        updateGuest.run(g.first_name, g.last_name, g.birth_date, nowIso, guestId);
      } else {
        const gRes = insertGuest.run(g.dni, g.first_name, g.last_name, g.birth_date, nowIso, nowIso);
        guestId = Number(gRes.lastInsertRowid);
      }
      linkGuest.run(createdStayId, guestId, g.is_titular);
    }

    // Registrar pago inicial en el turno de caja activo
    db.prepare(
      `INSERT INTO payments (stay_id, cash_shift_id, user_id, concept, method, amount, created_at)
       VALUES (?, ?, ?, 'CHECK_IN', ?, ?, ?)`
    ).run(createdStayId, activeShift.id, req.user.id, payment_method, baseAmount, nowIso);

    // Cambiar habitación a OCUPADA
    db.prepare('UPDATE rooms SET status = ?, updated_at = ? WHERE id = ?').run(
      ROOM_STATUSES.OCUPADA,
      nowIso,
      room.id
    );

    const titular = normalizedGuests[0];
    logAudit(db, {
      user: req.user,
      roomId: room.id,
      roomNumber: room.room_number,
      action: 'CHECK_IN',
      details: `${req.user.full_name} registró Check-in en Hab. ${room.room_number} (${modality} x${qty}, S/ ${baseAmount.toFixed(2)} vía ${payment_method}). Titular: ${titular.first_name} ${titular.last_name} (DNI ${titular.dni}), total ocupantes: ${normalizedGuests.length}.`,
    });

    return createdStayId;
  });

  const fullStay = getStayFullDetails(db, stayId);
  return res.status(201).json({ stay: fullStay, server_time: nowIso });
});

// Detalle + vista previa en vivo de penalidad y upgrade para una estadía
router.get('/:id', authenticate, (req, res) => {
  const db = getDb();
  const stay = getStayFullDetails(db, Number(req.params.id));
  if (!stay) {
    return res.status(404).json({ error: 'Estadía no encontrada.' });
  }

  const settings = getHotelSettings(db);
  const now = new Date();

  const penalty =
    stay.status === 'ACTIVE'
      ? calculateOvertimePenalty({
          expectedCheckOutAt: stay.expected_check_out_at,
          hourlyRate: stay.hourly_rate_snapshot,
          toleranceMinutes: settings.tolerance_minutes,
          now,
        })
      : {
          isOverdue: stay.extra_hours > 0,
          overtimeMinutes: 0,
          billableMinutes: 0,
          extraHours: stay.extra_hours,
          overtimeAmount: stay.overtime_amount,
        };

  // Preview de Upgrade (HU-4.4) si está en modalidad HORAS
  let upgradePreview = null;
  if (stay.status === 'ACTIVE' && stay.modality === 'HORAS') {
    const targetDailyRate = roundMoney(stay.current_room_daily_rate);
    const differential = roundMoney(Math.max(0, targetDailyRate - stay.amount_paid));
    const newExpectedOut = calculateExpectedCheckOut({
      modality: 'DIAS',
      quantity: 1,
      checkInDate: new Date(stay.check_in_at),
      cutoffTime: settings.cutoff_time,
    });
    upgradePreview = {
      daily_rate: targetDailyRate,
      already_paid: stay.amount_paid,
      differential_to_pay: differential,
      new_expected_check_out_at: newExpectedOut.toISOString(),
    };
  }

  const pendingBase = roundMoney(Math.max(0, stay.base_amount - stay.amount_paid));
  const pendingTotal = roundMoney(pendingBase + penalty.overtimeAmount);

  return res.json({
    stay: {
      ...stay,
      penalty,
      upgrade_preview: upgradePreview,
      pending_base: pendingBase,
      pending_total: pendingTotal,
    },
    settings,
    server_time: now.toISOString(),
  });
});

// RF-4.4 / HU-4.4: Conversión (Upgrade) de Estadía por Horas a Estadía por Día
router.post('/:id/upgrade', authenticate, (req, res) => {
  const db = getDb();
  const stayId = Number(req.params.id);
  const { payment_method } = req.body || {};
  const now = new Date();
  const nowIso = now.toISOString();

  const activeShift = getOpenShiftForUser(db, req.user.id);
  if (!activeShift) {
    return res.status(409).json({
      error: 'Debe tener un turno de caja abierto para ejecutar un Upgrade y cobrar el diferencial.',
      code: 'CASH_SHIFT_REQUIRED',
    });
  }

  const stay = getStayFullDetails(db, stayId);
  if (!stay || stay.status !== 'ACTIVE') {
    return res.status(404).json({ error: 'Estadía activa no encontrada.' });
  }
  if (stay.modality !== 'HORAS') {
    return res.status(409).json({ error: 'Solo las estadías en modalidad Por Horas pueden convertirse a Por Día.' });
  }

  const targetDailyRate = roundMoney(stay.current_room_daily_rate);
  const differential = roundMoney(Math.max(0, targetDailyRate - stay.amount_paid));

  if (differential > 0 && !PAYMENT_METHODS.includes(payment_method)) {
    return res.status(400).json({
      error: 'Debe seleccionar el método de pago para cobrar el saldo diferencial del Upgrade.',
    });
  }

  const settings = getHotelSettings(db);
  const newExpectedOut = calculateExpectedCheckOut({
    modality: 'DIAS',
    quantity: 1,
    checkInDate: new Date(stay.check_in_at),
    cutoffTime: settings.cutoff_time,
  });

  const newBaseAmount = roundMoney(Math.max(targetDailyRate, stay.amount_paid));

  runTransaction(db, () => {
    db.prepare(
      `UPDATE stays
       SET modality = 'DIAS',
           quantity = 1,
           daily_rate_snapshot = ?,
           expected_check_out_at = ?,
           base_amount = ?,
           total_amount = ?,
           upgraded_from_hours = 1
       WHERE id = ? AND status = 'ACTIVE'`
    ).run(
      targetDailyRate,
      newExpectedOut.toISOString(),
      newBaseAmount,
      newBaseAmount,
      stayId
    );

    if (differential > 0) {
      db.prepare(
        `INSERT INTO payments (stay_id, cash_shift_id, user_id, concept, method, amount, created_at)
         VALUES (?, ?, ?, 'UPGRADE_DIA', ?, ?, ?)`
      ).run(stayId, activeShift.id, req.user.id, payment_method, differential, nowIso);
    }

    logAudit(db, {
      user: req.user,
      roomId: stay.room_id,
      roomNumber: stay.room_number,
      action: 'UPGRADE_POR_DIA',
      details: `${req.user.full_name} convirtió Hab. ${stay.room_number} de Por Horas a Estadía por Día. Tarifa día: S/ ${targetDailyRate.toFixed(2)}, abonado previo: S/ ${stay.amount_paid.toFixed(2)}, diferencial cobrado: S/ ${differential.toFixed(2)}${differential > 0 ? ` vía ${payment_method}` : ''}. Nueva salida: ${newExpectedOut.toISOString()}.`,
    });
  });

  const updatedStay = getStayFullDetails(db, stayId);
  return res.json({
    stay: updatedStay,
    differential_paid: differential,
    server_time: nowIso,
  });
});

// RF-5.2, RF-5.3 / HU-5.2, HU-5.3: Confirmación de Check-out, penalidad automática, ticket y paso atómico a En Limpieza
router.post('/:id/checkout', authenticate, (req, res) => {
  const db = getDb();
  const stayId = Number(req.params.id);
  const { payment_method } = req.body || {};
  const now = new Date();
  const nowIso = now.toISOString();

  const activeShift = getOpenShiftForUser(db, req.user.id);
  if (!activeShift) {
    return res.status(409).json({
      error: 'Debe tener un turno de caja abierto para ejecutar el Check-out.',
      code: 'CASH_SHIFT_REQUIRED',
    });
  }

  const stay = getStayFullDetails(db, stayId);
  if (!stay || stay.status !== 'ACTIVE') {
    return res.status(404).json({ error: 'Estadía activa no encontrada.' });
  }

  const settings = getHotelSettings(db);
  const penalty = calculateOvertimePenalty({
    expectedCheckOutAt: stay.expected_check_out_at,
    hourlyRate: stay.hourly_rate_snapshot,
    toleranceMinutes: settings.tolerance_minutes,
    now,
  });

  const pendingBase = roundMoney(Math.max(0, stay.base_amount - stay.amount_paid));
  const pendingOvertime = penalty.overtimeAmount;
  const totalDueNow = roundMoney(pendingBase + pendingOvertime);

  if (totalDueNow > 0 && !PAYMENT_METHODS.includes(payment_method)) {
    return res.status(400).json({
      error: `Existe un saldo/penalidad de S/ ${totalDueNow.toFixed(2)}. Debe seleccionar el método de pago (EFECTIVO, YAPE_PLIN o TARJETA).`,
    });
  }

  const finalTotal = roundMoney(stay.base_amount + pendingOvertime);

  runTransaction(db, () => {
    if (pendingBase > 0) {
      db.prepare(
        `INSERT INTO payments (stay_id, cash_shift_id, user_id, concept, method, amount, created_at)
         VALUES (?, ?, ?, 'CHECK_OUT_SALDO', ?, ?, ?)`
      ).run(stayId, activeShift.id, req.user.id, payment_method, pendingBase, nowIso);
    }

    if (pendingOvertime > 0) {
      db.prepare(
        `INSERT INTO payments (stay_id, cash_shift_id, user_id, concept, method, amount, created_at)
         VALUES (?, ?, ?, 'HORA_EXTRA', ?, ?, ?)`
      ).run(stayId, activeShift.id, req.user.id, payment_method, pendingOvertime, nowIso);
    }

    // Cerrar estadía
    db.prepare(
      `UPDATE stays
       SET status = 'COMPLETED',
           actual_check_out_at = ?,
           extra_hours = ?,
           overtime_amount = ?,
           total_amount = ?,
           closed_by = ?
       WHERE id = ? AND status = 'ACTIVE'`
    ).run(nowIso, penalty.extraHours, pendingOvertime, finalTotal, req.user.id, stayId);

    // HU-5.3 / RF-2.4: De forma atómica, pasa SIEMPRE a EN_LIMPIEZA (nunca directo a DISPONIBLE)
    db.prepare('UPDATE rooms SET status = ?, updated_at = ? WHERE id = ?').run(
      ROOM_STATUSES.EN_LIMPIEZA,
      nowIso,
      stay.room_id
    );

    logAudit(db, {
      user: req.user,
      roomId: stay.room_id,
      roomNumber: stay.room_number,
      action: 'CHECK_OUT',
      details: `${req.user.full_name} ejecutó Check-out en Hab. ${stay.room_number}. Base: S/ ${stay.base_amount.toFixed(2)}, Horas extra (${penalty.extraHours}h): S/ ${pendingOvertime.toFixed(2)}, Total estadía: S/ ${finalTotal.toFixed(2)}. Habitación pasó a En Limpieza.`,
    });
  });

  const completedStay = getStayFullDetails(db, stayId);
  const titular = completedStay.guests.find((g) => g.is_titular) || completedStay.guests[0];

  const ticket = {
    ticket_number: `B001-${String(completedStay.id).padStart(6, '0')}`,
    hotel_name: settings.hotel_name,
    issued_at: nowIso,
    cashier_name: req.user.full_name,
    room_number: completedStay.room_number,
    room_category: completedStay.category,
    titular: titular
      ? {
          dni: titular.dni,
          full_name: `${titular.first_name} ${titular.last_name}`,
        }
      : null,
    guests_count: completedStay.guests.length,
    modality: completedStay.modality,
    quantity: completedStay.quantity,
    upgraded_from_hours: Boolean(completedStay.upgraded_from_hours),
    check_in_at: completedStay.check_in_at,
    expected_check_out_at: completedStay.expected_check_out_at,
    actual_check_out_at: completedStay.actual_check_out_at,
    base_amount: completedStay.base_amount,
    extra_hours: completedStay.extra_hours,
    overtime_amount: completedStay.overtime_amount,
    total_paid: completedStay.amount_paid,
    payments: completedStay.payments,
  };

  return res.json({
    stay: completedStay,
    ticket,
    room_new_status: ROOM_STATUSES.EN_LIMPIEZA,
    server_time: nowIso,
  });
});

export default router;
