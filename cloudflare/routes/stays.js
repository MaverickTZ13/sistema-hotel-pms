import {
  CATEGORY_CAPACITY,
  PAYMENT_METHODS,
  ROOM_STATUSES,
  STAY_MODALITIES,
} from '../config.js';
import { HttpError, jsonResponse, readJsonBody } from '../http.js';
import { authenticate } from '../middleware/auth.js';
import { buildAuditStatement } from '../services/audit.js';
import {
  calculateAgeServerSide,
  calculateExpectedCheckOut,
  calculateOvertimePenalty,
  getHotelSettings,
  roundMoney,
} from '../services/pricing.js';

async function getOpenShiftForUser(db, userId) {
  return db
    .prepare(
      `SELECT * FROM cash_shifts WHERE user_id = ? AND status = 'OPEN' ORDER BY id DESC LIMIT 1`
    )
    .bind(userId)
    .first();
}

async function getStayFullDetails(db, stayId) {
  const [stayRes, guestsRes, paymentsRes] = await db.batch([
    db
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
      .bind(stayId),
    db
      .prepare(
        `SELECT g.id, g.dni, g.first_name, g.last_name, g.birth_date, sg.is_titular
         FROM stay_guests sg
         JOIN guests g ON g.id = sg.guest_id
         WHERE sg.stay_id = ?
         ORDER BY sg.is_titular DESC, g.id ASC`
      )
      .bind(stayId),
    db
      .prepare(
        `SELECT p.id, p.concept, p.method, p.amount, p.created_at, p.cash_shift_id, u.full_name AS user_name
         FROM payments p
         JOIN users u ON u.id = p.user_id
         WHERE p.stay_id = ?
         ORDER BY p.created_at ASC`
      )
      .bind(stayId),
  ]);

  const stay = (stayRes.results || [])[0];
  if (!stay) return null;

  const guests = guestsRes.results || [];
  const payments = paymentsRes.results || [];
  const totalPaid = roundMoney(payments.reduce((acc, p) => acc + Number(p.amount), 0));

  return {
    ...stay,
    guests,
    payments,
    amount_paid: totalPaid,
  };
}

// POST /api/stays/checkin — RF-3.1..3.3, RF-4.1..4.3, RF-1.3
export async function handleCheckIn(request, env) {
  const user = await authenticate(request, env);
  const { room_id, modality, quantity, payment_method, guests } = await readJsonBody(request);
  const now = new Date();
  const nowIso = now.toISOString();

  // HU-1.3: Bloquea Check-in si el usuario no tiene un turno de caja abierto
  const activeShift = await getOpenShiftForUser(env.DB, user.id);
  if (!activeShift) {
    throw new HttpError(
      409,
      'Debe abrir caja antes de registrar ingresos.',
      'CASH_SHIFT_REQUIRED'
    );
  }

  const room = await env.DB.prepare('SELECT * FROM rooms WHERE id = ? AND active = 1')
    .bind(Number(room_id))
    .first();
  if (!room) {
    throw new HttpError(404, 'Habitación no encontrada o inactiva.');
  }

  // HU-2.4: Solo se puede hacer check-in si la habitación está DISPONIBLE
  if (room.status !== ROOM_STATUSES.DISPONIBLE) {
    throw new HttpError(
      409,
      `La habitación ${room.room_number} no está Disponible (estado actual: ${room.status}).`
    );
  }

  // HU-4.1: Modalidad y cantidad obligatorias
  if (!STAY_MODALITIES.includes(modality)) {
    throw new HttpError(400, 'Debe seleccionar una modalidad válida: HORAS o DIAS.');
  }
  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty <= 0) {
    throw new HttpError(400, 'La cantidad de horas o días debe ser un entero mayor a cero.');
  }
  if (!PAYMENT_METHODS.includes(payment_method)) {
    throw new HttpError(
      400,
      'Debe seleccionar un método de pago válido (EFECTIVO, YAPE_PLIN o TARJETA).'
    );
  }

  // HU-3.3 / RF-2.3: Candado de congruencia habitacional (validación estricta en backend)
  if (!Array.isArray(guests) || guests.length === 0) {
    throw new HttpError(400, 'Debe registrar al menos los datos del huésped titular.');
  }
  const allowedMax = CATEGORY_CAPACITY[room.category];
  if (guests.length > allowedMax) {
    throw new HttpError(
      400,
      `Error de incongruencia habitacional: una habitación ${room.category} admite máximo ${allowedMax} persona(s) sin excepciones (se enviaron ${guests.length}).`,
      'CAPACITY_MISMATCH'
    );
  }

  // HU-3.1 & HU-3.2: Validación estricta de DNI (8 dígitos), sin duplicados, y mayoría de edad contra servidor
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
      throw new HttpError(
        400,
        `El DNI del ${label} es obligatorio y debe tener exactamente 8 dígitos numéricos.`
      );
    }
    if (seenDnis.has(dni)) {
      throw new HttpError(
        400,
        `No se puede registrar el mismo DNI dos veces en la misma habitación (${dni}).`
      );
    }
    seenDnis.add(dni);

    if (!firstName || !lastName) {
      throw new HttpError(
        400,
        `Nombres y apellidos son obligatorios para el ${label} (DNI ${dni}).`
      );
    }
    if (!birthDate) {
      throw new HttpError(
        400,
        `La fecha de nacimiento es obligatoria para el ${label} (DNI ${dni}).`
      );
    }

    const age = calculateAgeServerSide(birthDate, now);
    if (age === null) {
      throw new HttpError(
        400,
        `Fecha de nacimiento inválida para el ${label} (DNI ${dni}).`,
        'INVALID_BIRTH_DATE'
      );
    }
    if (age < 0) {
      throw new HttpError(
        400,
        `La fecha de nacimiento del ${label} (DNI ${dni}) no puede ser futura.`,
        'INVALID_BIRTH_DATE'
      );
    }
    if (age > 125) {
      throw new HttpError(
        400,
        `Fecha de nacimiento fuera de rango para el ${label} (DNI ${dni}).`,
        'INVALID_BIRTH_DATE'
      );
    }

    // Política de hotel familiar (HU-3.2):
    // - El Titular (i === 0) SIEMPRE debe ser mayor de 18 años (bloquea menores solos, Simple o dos menores juntos).
    // - En habitaciones Matrimonial, Doble y Triple se permite acompañante menor (i > 0) bajo responsabilidad del titular adulto.
    const allowsMinorCompanion = ['Matrimonial', 'Doble', 'Triple'].includes(room.category);
    if (i === 0 && age < 15) {
      throw new HttpError(
        400,
        `No se permite el ingreso a menores de 18 años sin un adulto titular responsable. El titular (DNI ${dni}, ${age} años según fecha del servidor) es menor de edad.`,
        'UNDERAGE_BLOCKED'
      );
    }
    if (i > 0 && age < 18 && !allowsMinorCompanion) {
      throw new HttpError(
        400,
        `No se permite el ingreso a menores de 18 años en esta categoría de habitación (DNI ${dni}, ${age} años).`,
        'UNDERAGE_BLOCKED'
      );
    }

    // Verificar si el DNI ya está hospedado activamente en otra habitación
    const activeElsewhere = await env.DB.prepare(
      `SELECT r.room_number
       FROM stay_guests sg
       JOIN guests gu ON gu.id = sg.guest_id
       JOIN stays st ON st.id = sg.stay_id
       JOIN rooms r ON r.id = st.room_id
       WHERE gu.dni = ? AND st.status = 'ACTIVE'
       LIMIT 1`
    )
      .bind(dni)
      .first();

    if (activeElsewhere) {
      throw new HttpError(
        409,
        `El huésped con DNI ${dni} ya se encuentra hospedado actualmente en la Hab. ${activeElsewhere.room_number}.`
      );
    }

    normalizedGuests.push({
      dni,
      first_name: firstName,
      last_name: lastName,
      birth_date: birthDate,
      is_titular: i === 0 ? 1 : 0,
    });
  }

  const settings = await getHotelSettings(env.DB);
  const unitRate = modality === 'HORAS' ? room.hourly_rate : room.daily_rate;
  const baseAmount = roundMoney(unitRate * qty);
  const expectedOut = calculateExpectedCheckOut({
    modality,
    quantity: qty,
    checkInDate: now,
    cutoffTime: settings.cutoff_time,
  });

  // Transacción atómica en Cloudflare D1 mediante batch()
  const statements = [];

  // 1) Upsert de clientes frecuentes
  for (const g of normalizedGuests) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO guests (dni, first_name, last_name, birth_date, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(dni) DO UPDATE SET
           first_name = excluded.first_name,
           last_name = excluded.last_name,
           birth_date = excluded.birth_date,
           updated_at = excluded.updated_at`
      ).bind(g.dni, g.first_name, g.last_name, g.birth_date, nowIso, nowIso)
    );
  }

  // 2) Insertar estadía SOLO si la habitación sigue DISPONIBLE y activa (atomic check)
  statements.push(
    env.DB.prepare(
      `INSERT INTO stays (
         room_id, status, modality, quantity,
         hourly_rate_snapshot, daily_rate_snapshot,
         check_in_at, expected_check_out_at,
         base_amount, extra_hours, overtime_amount, total_amount,
         upgraded_from_hours, created_by, created_at
       )
       SELECT ?, 'ACTIVE', ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 0, ?, ?
       FROM rooms
       WHERE id = ? AND active = 1 AND status = 'DISPONIBLE'`
    ).bind(
      room.id,
      modality,
      qty,
      room.hourly_rate,
      room.daily_rate,
      nowIso,
      expectedOut.toISOString(),
      baseAmount,
      baseAmount,
      user.id,
      nowIso,
      room.id
    )
  );

  // 3) Vincular huéspedes a la estadía recién creada (si la hab. ya no estaba DISPONIBLE, stay_id es NULL y D1 revierte todo el batch)
  for (const g of normalizedGuests) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO stay_guests (stay_id, guest_id, is_titular)
         VALUES (
           (SELECT id FROM stays WHERE room_id = ? AND status = 'ACTIVE' AND check_in_at = ?),
           (SELECT id FROM guests WHERE dni = ?),
           ?
         )`
      ).bind(room.id, nowIso, g.dni, g.is_titular)
    );
  }

  // 4) Registrar pago inicial en el turno de caja activo
  statements.push(
    env.DB.prepare(
      `INSERT INTO payments (stay_id, cash_shift_id, user_id, concept, method, amount, created_at)
       VALUES (
         (SELECT id FROM stays WHERE room_id = ? AND status = 'ACTIVE' AND check_in_at = ?),
         ?, ?, 'CHECK_IN', ?, ?, ?
       )`
    ).bind(room.id, nowIso, activeShift.id, user.id, payment_method, baseAmount, nowIso)
  );

  // 5) Cambiar habitación a OCUPADA
  statements.push(
    env.DB.prepare('UPDATE rooms SET status = ?, updated_at = ? WHERE id = ? AND status = ?').bind(
      ROOM_STATUSES.OCUPADA,
      nowIso,
      room.id,
      ROOM_STATUSES.DISPONIBLE
    )
  );

  // 6) Registrar en bitácora inmutable
  const titular = normalizedGuests[0];
  statements.push(
    buildAuditStatement(env.DB, {
      user,
      roomId: room.id,
      roomNumber: room.room_number,
      action: 'CHECK_IN',
      details: `${user.full_name} registró Check-in en Hab. ${room.room_number} (${modality} x${qty}, S/ ${baseAmount.toFixed(2)} vía ${payment_method}). Titular: ${titular.first_name} ${titular.last_name} (DNI ${titular.dni}), total ocupantes: ${normalizedGuests.length}.`,
      createdAt: nowIso,
    })
  );

  try {
    await env.DB.batch(statements);
  } catch (err) {
    const msg = String(err?.message || '');
    if (msg.includes('NOT NULL') || msg.includes('UNIQUE')) {
      throw new HttpError(409, `La habitación ${room.room_number} ya no se encuentra Disponible.`);
    }
    throw err;
  }

  const createdRow = await env.DB.prepare(
    `SELECT id FROM stays WHERE room_id = ? AND status = 'ACTIVE' ORDER BY id DESC LIMIT 1`
  )
    .bind(room.id)
    .first();

  const fullStay = await getStayFullDetails(env.DB, createdRow.id);
  return jsonResponse({ stay: fullStay, server_time: nowIso }, 201);
}

// GET /api/stays/:id
export async function handleGetStayById(request, env, idParam) {
  await authenticate(request, env);

  const stay = await getStayFullDetails(env.DB, Number(idParam));
  if (!stay) {
    throw new HttpError(404, 'Estadía no encontrada.');
  }

  const settings = await getHotelSettings(env.DB);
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

  return jsonResponse({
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
}

// POST /api/stays/:id/upgrade — RF-4.4 / HU-4.4
export async function handleUpgradeStay(request, env, idParam) {
  const user = await authenticate(request, env);
  const stayId = Number(idParam);
  const { payment_method } = await readJsonBody(request);
  const now = new Date();
  const nowIso = now.toISOString();

  const activeShift = await getOpenShiftForUser(env.DB, user.id);
  if (!activeShift) {
    throw new HttpError(
      409,
      'Debe tener un turno de caja abierto para ejecutar un Upgrade y cobrar el diferencial.',
      'CASH_SHIFT_REQUIRED'
    );
  }

  const stay = await getStayFullDetails(env.DB, stayId);
  if (!stay) {
    throw new HttpError(404, 'Estadía no encontrada.');
  }
  if (stay.status !== 'ACTIVE') {
    throw new HttpError(409, 'Esta estadía ya fue cerrada previamente.');
  }
  if (stay.modality !== 'HORAS') {
    throw new HttpError(
      409,
      'Solo las estadías en modalidad Por Horas pueden convertirse a Por Día.'
    );
  }

  const targetDailyRate = roundMoney(stay.current_room_daily_rate);
  const differential = roundMoney(Math.max(0, targetDailyRate - stay.amount_paid));

  if (differential > 0 && !PAYMENT_METHODS.includes(payment_method)) {
    throw new HttpError(
      400,
      'Debe seleccionar el método de pago para cobrar el saldo diferencial del Upgrade.'
    );
  }

  const settings = await getHotelSettings(env.DB);
  const newExpectedOut = calculateExpectedCheckOut({
    modality: 'DIAS',
    quantity: 1,
    checkInDate: new Date(stay.check_in_at),
    cutoffTime: settings.cutoff_time,
  });

  const newBaseAmount = roundMoney(Math.max(targetDailyRate, stay.amount_paid));
  const auditDetails = `${user.full_name} convirtió Hab. ${stay.room_number} de Por Horas a Estadía por Día. Tarifa día: S/ ${targetDailyRate.toFixed(2)}, abonado previo: S/ ${stay.amount_paid.toFixed(2)}, diferencial cobrado: S/ ${differential.toFixed(2)}${differential > 0 ? ` vía ${payment_method}` : ''}. Nueva salida: ${newExpectedOut.toISOString()}.`;

  // Transacción atómica blindada contra doble clic / concurrencia:
  // pagos y auditoría se condicionan a que la estadía siga ACTIVE y HORAS ANTES del UPDATE.
  const statements = [];
  if (differential > 0) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO payments (stay_id, cash_shift_id, user_id, concept, method, amount, created_at)
         VALUES (
           (SELECT id FROM stays WHERE id = ? AND status = 'ACTIVE' AND modality = 'HORAS'),
           ?, ?, 'UPGRADE_DIA', ?, ?, ?
         )`
      ).bind(stayId, activeShift.id, user.id, payment_method, differential, nowIso)
    );
  }

  statements.push(
    env.DB.prepare(
      `INSERT INTO audit_logs (user_id, username, user_role, room_id, room_number, action, details, created_at)
       SELECT ?, ?, ?, ?, ?, 'UPGRADE_POR_DIA', ?, ?
       FROM stays
       WHERE id = ? AND status = 'ACTIVE' AND modality = 'HORAS'`
    ).bind(user.id, user.username, user.role, stay.room_id, stay.room_number, auditDetails, nowIso, stayId)
  );

  const updateIdx = statements.length;
  statements.push(
    env.DB.prepare(
      `UPDATE stays
       SET modality = 'DIAS',
           quantity = 1,
           daily_rate_snapshot = ?,
           expected_check_out_at = ?,
           base_amount = ?,
           total_amount = ?,
           upgraded_from_hours = 1
       WHERE id = ? AND status = 'ACTIVE' AND modality = 'HORAS'`
    ).bind(targetDailyRate, newExpectedOut.toISOString(), newBaseAmount, newBaseAmount, stayId)
  );

  let batchResults;
  try {
    batchResults = await env.DB.batch(statements);
  } catch (err) {
    if (String(err?.message || '').includes('NOT NULL')) {
      throw new HttpError(409, 'Esta estadía ya fue convertida o cerrada por otra operación.');
    }
    throw err;
  }

  if ((batchResults[updateIdx]?.meta?.changes ?? 0) === 0) {
    throw new HttpError(409, 'Esta estadía ya fue convertida o cerrada por otra operación.');
  }

  const updatedStay = await getStayFullDetails(env.DB, stayId);
  return jsonResponse({
    stay: updatedStay,
    differential_paid: differential,
    server_time: nowIso,
  });
}

// POST /api/stays/:id/checkout — RF-5.2, RF-5.3 / HU-5.2, HU-5.3
export async function handleCheckOut(request, env, idParam) {
  const user = await authenticate(request, env);
  const stayId = Number(idParam);
  const { payment_method } = await readJsonBody(request);
  const now = new Date();
  const nowIso = now.toISOString();

  const activeShift = await getOpenShiftForUser(env.DB, user.id);
  if (!activeShift) {
    throw new HttpError(
      409,
      'Debe tener un turno de caja abierto para ejecutar el Check-out.',
      'CASH_SHIFT_REQUIRED'
    );
  }

  const stay = await getStayFullDetails(env.DB, stayId);
  if (!stay) {
    throw new HttpError(404, 'Estadía no encontrada.');
  }
  if (stay.status !== 'ACTIVE') {
    throw new HttpError(409, 'Esta estadía ya fue cerrada previamente.');
  }

  const settings = await getHotelSettings(env.DB);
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
    throw new HttpError(
      400,
      `Existe un saldo/penalidad de S/ ${totalDueNow.toFixed(2)}. Debe seleccionar el método de pago (EFECTIVO, YAPE_PLIN o TARJETA).`
    );
  }

  const finalTotal = roundMoney(stay.base_amount + pendingOvertime);
  const checkoutAuditDetails = `${user.full_name} ejecutó Check-out en Hab. ${stay.room_number}. Base: S/ ${stay.base_amount.toFixed(2)}, Horas extra (${penalty.extraHours}h): S/ ${pendingOvertime.toFixed(2)}, Total estadía: S/ ${finalTotal.toFixed(2)}. Habitación pasó a En Limpieza.`;

  // Transacción atómica blindada contra doble Check-out simultáneo:
  // si otra petición ya cerró la estadía, stay_id resulta NULL (rollback total sin cobros duplicados).
  const statements = [];
  if (pendingBase > 0) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO payments (stay_id, cash_shift_id, user_id, concept, method, amount, created_at)
         VALUES (
           (SELECT id FROM stays WHERE id = ? AND status = 'ACTIVE'),
           ?, ?, 'CHECK_OUT_SALDO', ?, ?, ?
         )`
      ).bind(stayId, activeShift.id, user.id, payment_method, pendingBase, nowIso)
    );
  }

  if (pendingOvertime > 0) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO payments (stay_id, cash_shift_id, user_id, concept, method, amount, created_at)
         VALUES (
           (SELECT id FROM stays WHERE id = ? AND status = 'ACTIVE'),
           ?, ?, 'HORA_EXTRA', ?, ?, ?
         )`
      ).bind(stayId, activeShift.id, user.id, payment_method, pendingOvertime, nowIso)
    );
  }

  // HU-5.3 / RF-2.4: Solo pasa a EN_LIMPIEZA si la estadía seguía ACTIVE
  statements.push(
    env.DB.prepare(
      `UPDATE rooms
       SET status = ?, updated_at = ?
       WHERE id = ? AND EXISTS (SELECT 1 FROM stays WHERE id = ? AND status = 'ACTIVE')`
    ).bind(ROOM_STATUSES.EN_LIMPIEZA, nowIso, stay.room_id, stayId)
  );

  statements.push(
    env.DB.prepare(
      `INSERT INTO audit_logs (user_id, username, user_role, room_id, room_number, action, details, created_at)
       SELECT ?, ?, ?, ?, ?, 'CHECK_OUT', ?, ?
       FROM stays
       WHERE id = ? AND status = 'ACTIVE'`
    ).bind(
      user.id,
      user.username,
      user.role,
      stay.room_id,
      stay.room_number,
      checkoutAuditDetails,
      nowIso,
      stayId
    )
  );

  // Cerrar estadía al final del batch
  const updateStayIdx = statements.length;
  statements.push(
    env.DB.prepare(
      `UPDATE stays
       SET status = 'COMPLETED',
           actual_check_out_at = ?,
           extra_hours = ?,
           overtime_amount = ?,
           total_amount = ?,
           closed_by = ?
       WHERE id = ? AND status = 'ACTIVE'`
    ).bind(nowIso, penalty.extraHours, pendingOvertime, finalTotal, user.id, stayId)
  );

  let batchResults;
  try {
    batchResults = await env.DB.batch(statements);
  } catch (err) {
    if (String(err?.message || '').includes('NOT NULL')) {
      throw new HttpError(409, 'Esta estadía ya fue cerrada previamente.');
    }
    throw err;
  }

  if ((batchResults[updateStayIdx]?.meta?.changes ?? 0) === 0) {
    throw new HttpError(409, 'Esta estadía ya fue cerrada previamente.');
  }

  const completedStay = await getStayFullDetails(env.DB, stayId);
  const titular = completedStay.guests.find((g) => g.is_titular) || completedStay.guests[0];

  const ticket = {
    ticket_number: `B001-${String(completedStay.id).padStart(6, '0')}`,
    hotel_name: settings.hotel_name,
    issued_at: nowIso,
    cashier_name: user.full_name,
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

  return jsonResponse({
    stay: completedStay,
    ticket,
    room_new_status: ROOM_STATUSES.EN_LIMPIEZA,
    server_time: nowIso,
  });
}

// POST /api/stays/:id/guests — Agregar acompañante a una estadía activa respetando candado de capacidad y auditoría
export async function handleAddStayGuest(request, env, idParam) {
  const user = await authenticate(request, env);
  const stayId = Number(idParam);
  const body = await readJsonBody(request);
  const now = new Date();
  const nowIso = now.toISOString();

  const stay = await getStayFullDetails(env.DB, stayId);
  if (!stay || stay.status !== 'ACTIVE') {
    throw new HttpError(404, 'Estadía activa no encontrada.');
  }

  const allowedMax = CATEGORY_CAPACITY[stay.category];
  if (stay.guests.length >= allowedMax) {
    throw new HttpError(
      400,
      `Error de incongruencia habitacional: la habitación ${stay.room_number} (${stay.category}) admite máximo ${allowedMax} persona(s) sin excepciones.`,
      'CAPACITY_MISMATCH'
    );
  }

  const dni = String(body?.dni || '').trim();
  const firstName = String(body?.first_name || '').trim();
  const lastName = String(body?.last_name || '').trim();
  const birthDate = String(body?.birth_date || '').trim();

  if (!/^\d{8}$/.test(dni)) {
    throw new HttpError(400, 'El DNI debe tener exactamente 8 dígitos numéricos.');
  }
  if (stay.guests.some((g) => g.dni === dni)) {
    throw new HttpError(
      400,
      `No se puede registrar el mismo DNI dos veces en la misma habitación (${dni}).`
    );
  }
  if (!firstName || !lastName) {
    throw new HttpError(400, 'Nombres y apellidos del acompañante son obligatorios.');
  }
  if (!birthDate) {
    throw new HttpError(400, 'La fecha de nacimiento del acompañante es obligatoria.');
  }

  const age = calculateAgeServerSide(birthDate, now);
  if (age === null) {
    throw new HttpError(400, `Fecha de nacimiento inválida para el acompañante (DNI ${dni}).`, 'INVALID_BIRTH_DATE');
  }
  if (age < 0) {
    throw new HttpError(
      400,
      `La fecha de nacimiento del acompañante (DNI ${dni}) no puede ser futura.`,
      'INVALID_BIRTH_DATE'
    );
  }
  if (age > 125) {
    throw new HttpError(
      400,
      `Fecha de nacimiento fuera de rango para el acompañante (DNI ${dni}).`,
      'INVALID_BIRTH_DATE'
    );
  }

  const allowsMinorCompanion = ['Matrimonial', 'Doble', 'Triple'].includes(stay.category);
  if (age < 18 && !allowsMinorCompanion) {
    throw new HttpError(
      400,
      `No se permite el ingreso a menores de 18 años en esta categoría de habitación (DNI ${dni}).`,
      'UNDERAGE_BLOCKED'
    );
  }

  const activeElsewhere = await env.DB.prepare(
    `SELECT r.room_number
     FROM stay_guests sg
     JOIN guests gu ON gu.id = sg.guest_id
     JOIN stays st ON st.id = sg.stay_id
     JOIN rooms r ON r.id = st.room_id
     WHERE gu.dni = ? AND st.status = 'ACTIVE'
     LIMIT 1`
  )
    .bind(dni)
    .first();

  if (activeElsewhere) {
    throw new HttpError(
      409,
      `El huésped con DNI ${dni} ya se encuentra hospedado actualmente en la Hab. ${activeElsewhere.room_number}.`
    );
  }

  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO guests (dni, first_name, last_name, birth_date, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(dni) DO UPDATE SET
           first_name = excluded.first_name,
           last_name = excluded.last_name,
           birth_date = excluded.birth_date,
           updated_at = excluded.updated_at`
      ).bind(dni, firstName, lastName, birthDate, nowIso, nowIso),
      env.DB.prepare(
        `INSERT INTO stay_guests (stay_id, guest_id, is_titular)
         VALUES (
           (SELECT id FROM stays WHERE id = ? AND status = 'ACTIVE' AND (SELECT COUNT(*) FROM stay_guests WHERE stay_id = ?) < ?),
           (SELECT id FROM guests WHERE dni = ?),
           0
         )`
      ).bind(stayId, stayId, allowedMax, dni),
      buildAuditStatement(env.DB, {
        user,
        roomId: stay.room_id,
        roomNumber: stay.room_number,
        action: 'AGREGAR_HUESPED',
        details: `${user.full_name} agregó acompañante ${firstName} ${lastName} (DNI ${dni}, ${age} años) a Hab. ${stay.room_number} (${stay.guests.length + 1}/${allowedMax}).`,
        createdAt: nowIso,
      }),
    ]);
  } catch (err) {
    const msg = String(err?.message || '');
    if (msg.includes('NOT NULL')) {
      throw new HttpError(
        400,
        `No se pudo agregar el acompañante: la estadía ya no está activa o alcanzó su capacidad máxima (${allowedMax}).`,
        'CAPACITY_MISMATCH'
      );
    }
    if (msg.includes('UNIQUE') || msg.includes('PRIMARY KEY')) {
      throw new HttpError(
        400,
        `No se puede registrar el mismo DNI dos veces en la misma habitación (${dni}).`
      );
    }
    throw err;
  }

  const updatedStay = await getStayFullDetails(env.DB, stayId);
  return jsonResponse({ stay: updatedStay, server_time: nowIso }, 201);
}

// PUT /api/stays/:id/guests/:guestId — Corregir nombres, apellidos o fecha de nacimiento de un huésped en estadía activa (DNI inmutable + auditoría)
export async function handleUpdateStayGuest(request, env, stayIdParam, guestIdParam) {
  const user = await authenticate(request, env);
  const stayId = Number(stayIdParam);
  const guestId = Number(guestIdParam);
  const body = await readJsonBody(request);
  const now = new Date();
  const nowIso = now.toISOString();

  const stay = await getStayFullDetails(env.DB, stayId);
  if (!stay || stay.status !== 'ACTIVE') {
    throw new HttpError(404, 'Estadía activa no encontrada.');
  }

  const targetGuest = stay.guests.find((g) => Number(g.id) === guestId);
  if (!targetGuest) {
    throw new HttpError(404, 'Huésped no encontrado en esta estadía.');
  }

  const firstName = String(body?.first_name ?? '').trim();
  const lastName = String(body?.last_name ?? '').trim();
  const birthDate = String(body?.birth_date ?? targetGuest.birth_date).trim();

  if (!firstName || !lastName) {
    throw new HttpError(400, 'Nombres y apellidos son obligatorios.');
  }
  if (!birthDate) {
    throw new HttpError(400, 'La fecha de nacimiento es obligatoria.');
  }

  const age = calculateAgeServerSide(birthDate, now);
  if (age === null) {
    throw new HttpError(400, 'Fecha de nacimiento inválida.', 'INVALID_BIRTH_DATE');
  }
  if (age < 0) {
    throw new HttpError(400, 'La fecha de nacimiento no puede ser futura.', 'INVALID_BIRTH_DATE');
  }
  if (age > 125) {
    throw new HttpError(400, 'Fecha de nacimiento fuera de rango.', 'INVALID_BIRTH_DATE');
  }

  const allowsMinorCompanion = ['Matrimonial', 'Doble', 'Triple'].includes(stay.category);
  if (targetGuest.is_titular && age < 18) {
    throw new HttpError(
      400,
      'El huésped titular debe ser mayor de 18 años. No se puede asignar una fecha menor de edad al titular.',
      'UNDERAGE_BLOCKED'
    );
  }
  if (!targetGuest.is_titular && age < 18 && !allowsMinorCompanion) {
    throw new HttpError(
      400,
      'No se permite el ingreso a menores de 18 años en esta categoría de habitación.',
      'UNDERAGE_BLOCKED'
    );
  }

  const prevSummary = `${targetGuest.first_name} ${targetGuest.last_name} (${targetGuest.birth_date})`;
  const nextSummary = `${firstName} ${lastName} (${birthDate})`;

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE guests
       SET first_name = ?, last_name = ?, birth_date = ?, updated_at = ?
       WHERE id = ?`
    ).bind(firstName, lastName, birthDate, nowIso, guestId),
    buildAuditStatement(env.DB, {
      user,
      roomId: stay.room_id,
      roomNumber: stay.room_number,
      action: 'EDITAR_HUESPED',
      details: `${user.full_name} corrigió datos del huésped DNI ${targetGuest.dni} en Hab. ${stay.room_number}: "${prevSummary}" → "${nextSummary}".`,
      createdAt: nowIso,
    }),
  ]);

  const updatedStay = await getStayFullDetails(env.DB, stayId);
  return jsonResponse({ stay: updatedStay, server_time: nowIso });
}
