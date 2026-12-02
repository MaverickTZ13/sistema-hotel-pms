import { HttpError, jsonResponse, readJsonBody } from '../http.js';
import { authenticate } from '../middleware/auth.js';
import { buildAuditStatement } from '../services/audit.js';
import { getPeruDateParts, roundMoney } from '../services/pricing.js';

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

// GET /api/cash-shifts (sin consultas N+1: 1 solo batch en D1)
export async function handleListCashShifts(request, env) {
  const user = await authenticate(request, env);

  const shiftsStmt =
    user.role === 'ADMIN'
      ? env.DB.prepare(
          `SELECT cs.*, u.username, u.full_name
           FROM cash_shifts cs
           JOIN users u ON u.id = cs.user_id
           ORDER BY cs.id DESC
           LIMIT 100`
        )
      : env.DB.prepare(
          `SELECT cs.*, u.username, u.full_name
           FROM cash_shifts cs
           JOIN users u ON u.id = cs.user_id
           WHERE cs.user_id = ?
           ORDER BY cs.id DESC
           LIMIT 50`
        ).bind(user.id);

  const openPaymentsStmt =
    user.role === 'ADMIN'
      ? env.DB.prepare(
          `SELECT p.cash_shift_id, p.method, COALESCE(SUM(p.amount), 0) AS total, COUNT(*) AS count
           FROM payments p
           JOIN cash_shifts cs ON cs.id = p.cash_shift_id
           WHERE cs.status = 'OPEN'
           GROUP BY p.cash_shift_id, p.method`
        )
      : env.DB.prepare(
          `SELECT p.cash_shift_id, p.method, COALESCE(SUM(p.amount), 0) AS total, COUNT(*) AS count
           FROM payments p
           JOIN cash_shifts cs ON cs.id = p.cash_shift_id
           WHERE cs.status = 'OPEN' AND cs.user_id = ?
           GROUP BY p.cash_shift_id, p.method`
        ).bind(user.id);

  const [shiftsRes, openPaymentsRes] = await env.DB.batch([shiftsStmt, openPaymentsStmt]);

  const breakdownByShift = new Map();
  for (const row of openPaymentsRes.results || []) {
    const entry = breakdownByShift.get(row.cash_shift_id) || {
      EFECTIVO: 0,
      YAPE_PLIN: 0,
      TARJETA: 0,
      count: 0,
    };
    entry[row.method] = roundMoney(row.total);
    entry.count += Number(row.count);
    breakdownByShift.set(row.cash_shift_id, entry);
  }

  const enriched = (shiftsRes.results || []).map((s) => {
    if (s.status !== 'OPEN') return s;
    const b = breakdownByShift.get(s.id) || { EFECTIVO: 0, YAPE_PLIN: 0, TARJETA: 0, count: 0 };
    return {
      ...s,
      total_efectivo: b.EFECTIVO,
      total_yape_plin: b.YAPE_PLIN,
      total_tarjeta: b.TARJETA,
      total_general: roundMoney(b.EFECTIVO + b.YAPE_PLIN + b.TARJETA),
      payments_count: b.count,
    };
  });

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

// GET /api/cash-shifts/balance?period=today|week|month|all — Balance consolidado (solo visualización)
export async function handleGetBalance(request, env, url) {
  const user = await authenticate(request, env);
  const rawPeriod = (url.searchParams.get('period') || 'today').toLowerCase();
  const period = ['today', 'week', 'month', 'all'].includes(rawPeriod) ? rawPeriod : 'today';

  const now = new Date();
  const peru = getPeruDateParts(now);
  const PERU_OFFSET_MS = -300 * 60 * 1000;

  let fromIso = null;
  if (period === 'today') {
    fromIso = new Date(Date.UTC(peru.year, peru.month - 1, peru.day, 0, 0, 0) - PERU_OFFSET_MS).toISOString();
  } else if (period === 'week') {
    fromIso = new Date(Date.UTC(peru.year, peru.month - 1, peru.day - 6, 0, 0, 0) - PERU_OFFSET_MS).toISOString();
  } else if (period === 'month') {
    fromIso = new Date(Date.UTC(peru.year, peru.month - 1, 1, 0, 0, 0) - PERU_OFFSET_MS).toISOString();
  }

  const conditions = [];
  const params = [];
  if (user.role !== 'ADMIN') {
    conditions.push('p.user_id = ?');
    params.push(user.id);
  }
  if (fromIso) {
    conditions.push('p.created_at >= ?');
    params.push(fromIso);
  }
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const [byMethodRes, byConceptRes, statsRes] = await env.DB.batch([
    env.DB.prepare(
      `SELECT p.method, COALESCE(SUM(p.amount), 0) AS total, COUNT(*) AS count
       FROM payments p
       ${whereClause}
       GROUP BY p.method`
    ).bind(...params),
    env.DB.prepare(
      `SELECT p.concept, COALESCE(SUM(p.amount), 0) AS total
       FROM payments p
       ${whereClause}
       GROUP BY p.concept`
    ).bind(...params),
    env.DB.prepare(
      `SELECT COUNT(DISTINCT p.stay_id) AS stays_count, COUNT(*) AS payments_count
       FROM payments p
       ${whereClause}`
    ).bind(...params),
  ]);

  const methodTotals = { EFECTIVO: 0, YAPE_PLIN: 0, TARJETA: 0 };
  for (const row of byMethodRes.results || []) {
    methodTotals[row.method] = roundMoney(row.total);
  }

  const byConcept = {
    CHECK_IN: 0,
    UPGRADE_DIA: 0,
    HORA_EXTRA: 0,
    CHECK_OUT_SALDO: 0,
  };
  for (const row of byConceptRes.results || []) {
    byConcept[row.concept] = roundMoney(row.total);
  }

  const stats = (statsRes.results || [])[0] || { stays_count: 0, payments_count: 0 };
  const totalGeneral = roundMoney(
    methodTotals.EFECTIVO + methodTotals.YAPE_PLIN + methodTotals.TARJETA
  );

  return jsonResponse({
    balance: {
      period,
      scope: user.role === 'ADMIN' ? 'ALL' : 'OWN',
      from: fromIso,
      total_efectivo: methodTotals.EFECTIVO,
      total_yape_plin: methodTotals.YAPE_PLIN,
      total_tarjeta: methodTotals.TARJETA,
      total_general: totalGeneral,
      stays_count: Number(stats.stays_count || 0),
      payments_count: Number(stats.payments_count || 0),
      by_concept: byConcept,
    },
    server_time: now.toISOString(),
  });
}
