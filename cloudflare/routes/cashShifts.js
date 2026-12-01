import { HttpError, jsonResponse, readJsonBody } from '../http.js';
import { authenticate } from '../middleware/auth.js';
import { buildAuditStatement } from '../services/audit.js';
import { roundMoney } from '../services/pricing.js';

async function computeShiftBreakdown(db, shiftId) {
  const { results } = await db
    .prepare(
      `SELECT method, COALESCE(SUM(amount), 0) AS total, COUNT(*) AS count
       FROM payments
       WHERE cash_shift_id = ?
       GROUP BY method`
    )
    .bind(shiftId)
    .all();

  const totals = {
    EFECTIVO: 0,
    YAPE_PLIN: 0,
    TARJETA: 0,
    count: 0,
  };

  for (const row of results || []) {
    totals[row.method] = roundMoney(row.total);
    totals.count += Number(row.count);
  }

  const total_general = roundMoney(totals.EFECTIVO + totals.YAPE_PLIN + totals.TARJETA);
  return {
    total_efectivo: totals.EFECTIVO,
    total_yape_plin: totals.YAPE_PLIN,
    total_tarjeta: totals.TARJETA,
    total_general,
    payments_count: totals.count,
  };
}

// GET /api/cash-shifts/current
export async function handleCurrentCashShift(request, env) {
  const user = await authenticate(request, env);

  const shift = await env.DB.prepare(
    `SELECT cs.*, u.username, u.full_name
     FROM cash_shifts cs
     JOIN users u ON u.id = cs.user_id
     WHERE cs.user_id = ? AND cs.status = 'OPEN'
     ORDER BY cs.id DESC LIMIT 1`
  )
    .bind(user.id)
    .first();

  if (!shift) {
    return jsonResponse({ shift: null });
  }

  const [breakdown, paymentsRes] = await Promise.all([
    computeShiftBreakdown(env.DB, shift.id),
    env.DB.prepare(
      `SELECT p.id, p.stay_id, p.concept, p.method, p.amount, p.created_at, r.room_number
       FROM payments p
       JOIN stays s ON s.id = p.stay_id
       JOIN rooms r ON r.id = s.room_id
       WHERE p.cash_shift_id = ?
       ORDER BY p.created_at DESC`
    )
      .bind(shift.id)
      .all(),
  ]);

  return jsonResponse({
    shift: {
      ...shift,
      ...breakdown,
      payments: paymentsRes.results || [],
    },
  });
}

// GET /api/cash-shifts
export async function handleListCashShifts(request, env) {
  const user = await authenticate(request, env);

  const shiftsRes =
    user.role === 'ADMIN'
      ? await env.DB.prepare(
          `SELECT cs.*, u.username, u.full_name
           FROM cash_shifts cs
           JOIN users u ON u.id = cs.user_id
           ORDER BY cs.id DESC
           LIMIT 100`
        ).all()
      : await env.DB.prepare(
          `SELECT cs.*, u.username, u.full_name
           FROM cash_shifts cs
           JOIN users u ON u.id = cs.user_id
           WHERE cs.user_id = ?
           ORDER BY cs.id DESC
           LIMIT 50`
        )
          .bind(user.id)
          .all();

  const shifts = shiftsRes.results || [];
  const enriched = await Promise.all(
    shifts.map(async (s) => {
      if (s.status === 'OPEN') {
        const breakdown = await computeShiftBreakdown(env.DB, s.id);
        return { ...s, ...breakdown };
      }
      return s;
    })
  );

  return jsonResponse({ shifts: enriched });
}

// GET /api/cash-shifts/:id
export async function handleGetCashShiftById(request, env, shiftId) {
  const user = await authenticate(request, env);

  const shift = await env.DB.prepare(
    `SELECT cs.*, u.username, u.full_name
     FROM cash_shifts cs
     JOIN users u ON u.id = cs.user_id
     WHERE cs.id = ?`
  )
    .bind(Number(shiftId))
    .first();

  if (!shift) {
    throw new HttpError(404, 'Turno de caja no encontrado.');
  }
  if (user.role !== 'ADMIN' && shift.user_id !== user.id) {
    throw new HttpError(403, 'No tiene permisos para ver este turno de caja.');
  }

  const [paymentsRes, liveBreakdown] = await Promise.all([
    env.DB.prepare(
      `SELECT p.id, p.stay_id, p.concept, p.method, p.amount, p.created_at, r.room_number
       FROM payments p
       JOIN stays s ON s.id = p.stay_id
       JOIN rooms r ON r.id = s.room_id
       WHERE p.cash_shift_id = ?
       ORDER BY p.created_at ASC`
    )
      .bind(shift.id)
      .all(),
    shift.status === 'OPEN' ? computeShiftBreakdown(env.DB, shift.id) : Promise.resolve({}),
  ]);

  return jsonResponse({
    shift: {
      ...shift,
      ...liveBreakdown,
      payments: paymentsRes.results || [],
    },
  });
}

// POST /api/cash-shifts/open — RF-1.3 / HU-1.3
export async function handleOpenCashShift(request, env) {
  const user = await authenticate(request, env);

  const existing = await env.DB.prepare(
    `SELECT id FROM cash_shifts WHERE user_id = ? AND status = 'OPEN'`
  )
    .bind(user.id)
    .first();

  if (existing) {
    throw new HttpError(409, 'Ya tiene un turno de caja abierto.');
  }

  const body = await readJsonBody(request);
  const openingNotes = String(body?.opening_notes || '').trim();
  const obsSuffix = openingNotes ? ` Obs: ${openingNotes}` : '';
  const now = new Date().toISOString();

  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO cash_shifts (user_id, opened_at, opening_notes, status)
         VALUES (?, ?, ?, 'OPEN')`
      ).bind(user.id, now, openingNotes),
      env.DB.prepare(
        `INSERT INTO audit_logs (user_id, username, user_role, room_id, room_number, action, details, created_at)
         SELECT ?, ?, ?, NULL, NULL, 'APERTURA_CAJA',
                ? || ' abrió turno de caja #' || id || '.' || ?,
                ?
         FROM cash_shifts
         WHERE user_id = ? AND status = 'OPEN'`
      ).bind(user.id, user.username, user.role, user.full_name, obsSuffix, now, user.id),
    ]);
  } catch (err) {
    if (String(err?.message || '').includes('UNIQUE')) {
      throw new HttpError(409, 'Ya tiene un turno de caja abierto.');
    }
    throw err;
  }

  const shift = await env.DB.prepare(
    `SELECT * FROM cash_shifts WHERE user_id = ? AND status = 'OPEN' ORDER BY id DESC LIMIT 1`
  )
    .bind(user.id)
    .first();

  return jsonResponse({ shift }, 201);
}

// POST /api/cash-shifts/close — RF-1.3 / HU-1.3
export async function handleCloseCashShift(request, env) {
  const user = await authenticate(request, env);

  const shift = await env.DB.prepare(
    `SELECT * FROM cash_shifts WHERE user_id = ? AND status = 'OPEN' ORDER BY id DESC LIMIT 1`
  )
    .bind(user.id)
    .first();

  if (!shift) {
    throw new HttpError(400, 'No tiene un turno de caja abierto para cerrar.');
  }

  const body = await readJsonBody(request);
  const closingNotes = String(body?.closing_notes || '').trim();
  const now = new Date().toISOString();
  const breakdown = await computeShiftBreakdown(env.DB, shift.id);

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE cash_shifts
       SET closed_at = ?,
           closing_notes = ?,
           status = 'CLOSED',
           total_efectivo = ?,
           total_yape_plin = ?,
           total_tarjeta = ?,
           total_general = ?
       WHERE id = ? AND status = 'OPEN'`
    ).bind(
      now,
      closingNotes,
      breakdown.total_efectivo,
      breakdown.total_yape_plin,
      breakdown.total_tarjeta,
      breakdown.total_general,
      shift.id
    ),
    buildAuditStatement(env.DB, {
      user,
      action: 'CIERRE_CAJA',
      details: `${user.full_name} cerró turno de caja #${shift.id}. Total: S/ ${breakdown.total_general.toFixed(2)} (Efectivo: S/ ${breakdown.total_efectivo.toFixed(2)}, Yape/Plin: S/ ${breakdown.total_yape_plin.toFixed(2)}, Tarjeta: S/ ${breakdown.total_tarjeta.toFixed(2)}).`,
      createdAt: now,
    }),
  ]);

  const [closedShift, paymentsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT cs.*, u.username, u.full_name
       FROM cash_shifts cs
       JOIN users u ON u.id = cs.user_id
       WHERE cs.id = ?`
    )
      .bind(shift.id)
      .first(),
    env.DB.prepare(
      `SELECT p.id, p.stay_id, p.concept, p.method, p.amount, p.created_at, r.room_number
       FROM payments p
       JOIN stays s ON s.id = p.stay_id
       JOIN rooms r ON r.id = s.room_id
       WHERE p.cash_shift_id = ?
       ORDER BY p.created_at ASC`
    )
      .bind(shift.id)
      .all(),
  ]);

  return jsonResponse({
    shift: {
      ...closedShift,
      payments: paymentsRes.results || [],
    },
  });
}
