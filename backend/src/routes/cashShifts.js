import { Router } from 'express';
import { getDb, runTransaction } from '../db/database.js';
import { authenticate } from '../middleware/auth.js';
import { logAudit } from '../services/audit.js';
import { roundMoney } from '../services/pricing.js';

const router = Router();

function computeShiftBreakdown(db, shiftId) {
  const rows = db
    .prepare(
      `SELECT method, COALESCE(SUM(amount), 0) AS total, COUNT(*) AS count
       FROM payments
       WHERE cash_shift_id = ?
       GROUP BY method`
    )
    .all(shiftId);

  const totals = {
    EFECTIVO: 0,
    YAPE_PLIN: 0,
    TARJETA: 0,
    count: 0,
  };

  for (const row of rows) {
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

// Obtiene el turno abierto actual del usuario autenticado (con desglose en vivo)
router.get('/current', authenticate, (req, res) => {
  const db = getDb();
  const shift = db
    .prepare(
      `SELECT cs.*, u.username, u.full_name
       FROM cash_shifts cs
       JOIN users u ON u.id = cs.user_id
       WHERE cs.user_id = ? AND cs.status = 'OPEN'
       ORDER BY cs.id DESC LIMIT 1`
    )
    .get(req.user.id);

  if (!shift) {
    return res.json({ shift: null });
  }

  const breakdown = computeShiftBreakdown(db, shift.id);
  const payments = db
    .prepare(
      `SELECT p.id, p.stay_id, p.concept, p.method, p.amount, p.created_at, r.room_number
       FROM payments p
       JOIN stays s ON s.id = p.stay_id
       JOIN rooms r ON r.id = s.room_id
       WHERE p.cash_shift_id = ?
       ORDER BY p.created_at DESC`
    )
    .all(shift.id);

  return res.json({
    shift: {
      ...shift,
      ...breakdown,
      payments,
    },
  });
});

// Lista historial de turnos (Admin ve todos; Recepcionista ve solo los suyos)
router.get('/', authenticate, (req, res) => {
  const db = getDb();
  const shifts =
    req.user.role === 'ADMIN'
      ? db
          .prepare(
            `SELECT cs.*, u.username, u.full_name
             FROM cash_shifts cs
             JOIN users u ON u.id = cs.user_id
             ORDER BY cs.id DESC
             LIMIT 100`
          )
          .all()
      : db
          .prepare(
            `SELECT cs.*, u.username, u.full_name
             FROM cash_shifts cs
             JOIN users u ON u.id = cs.user_id
             WHERE cs.user_id = ?
             ORDER BY cs.id DESC
             LIMIT 50`
          )
          .all(req.user.id);

  const enriched = shifts.map((s) => {
    if (s.status === 'OPEN') {
      return { ...s, ...computeShiftBreakdown(db, s.id) };
    }
    return s;
  });

  res.json({ shifts: enriched });
});

// Detalle de un turno específico (solo lectura si está cerrado)
router.get('/:id', authenticate, (req, res) => {
  const db = getDb();
  const shift = db
    .prepare(
      `SELECT cs.*, u.username, u.full_name
       FROM cash_shifts cs
       JOIN users u ON u.id = cs.user_id
       WHERE cs.id = ?`
    )
    .get(Number(req.params.id));

  if (!shift) {
    return res.status(404).json({ error: 'Turno de caja no encontrado.' });
  }
  if (req.user.role !== 'ADMIN' && shift.user_id !== req.user.id) {
    return res.status(403).json({ error: 'No tiene permisos para ver este turno de caja.' });
  }

  const payments = db
    .prepare(
      `SELECT p.id, p.stay_id, p.concept, p.method, p.amount, p.created_at, r.room_number
       FROM payments p
       JOIN stays s ON s.id = p.stay_id
       JOIN rooms r ON r.id = s.room_id
       WHERE p.cash_shift_id = ?
       ORDER BY p.created_at ASC`
    )
    .all(shift.id);

  const liveBreakdown = shift.status === 'OPEN' ? computeShiftBreakdown(db, shift.id) : {};
  res.json({
    shift: {
      ...shift,
      ...liveBreakdown,
      payments,
    },
  });
});

// RF-1.3 / HU-1.3: Apertura de Caja
router.post('/open', authenticate, (req, res) => {
  const db = getDb();
  const existing = db
    .prepare(`SELECT id FROM cash_shifts WHERE user_id = ? AND status = 'OPEN'`)
    .get(req.user.id);

  if (existing) {
    return res.status(409).json({ error: 'Ya tiene un turno de caja abierto.' });
  }

  const openingNotes = String(req.body?.opening_notes || '').trim();
  const now = new Date().toISOString();

  const shiftId = runTransaction(db, () => {
    const result = db
      .prepare(
        `INSERT INTO cash_shifts (user_id, opened_at, opening_notes, status)
         VALUES (?, ?, ?, 'OPEN')`
      )
      .run(req.user.id, now, openingNotes);

    const id = Number(result.lastInsertRowid);
    logAudit(db, {
      user: req.user,
      action: 'APERTURA_CAJA',
      details: `${req.user.full_name} abrió turno de caja #${id}.${openingNotes ? ` Obs: ${openingNotes}` : ''}`,
    });
    return id;
  });

  const shift = db.prepare('SELECT * FROM cash_shifts WHERE id = ?').get(shiftId);
  return res.status(201).json({ shift });
});

// RF-1.3 / HU-1.3: Cierre de Caja (congela reporte en modo solo lectura)
router.post('/close', authenticate, (req, res) => {
  const db = getDb();
  const shift = db
    .prepare(`SELECT * FROM cash_shifts WHERE user_id = ? AND status = 'OPEN' ORDER BY id DESC LIMIT 1`)
    .get(req.user.id);

  if (!shift) {
    return res.status(400).json({ error: 'No tiene un turno de caja abierto para cerrar.' });
  }

  const closingNotes = String(req.body?.closing_notes || '').trim();
  const now = new Date().toISOString();

  const closedShift = runTransaction(db, () => {
    const breakdown = computeShiftBreakdown(db, shift.id);
    db.prepare(
      `UPDATE cash_shifts
       SET closed_at = ?,
           closing_notes = ?,
           status = 'CLOSED',
           total_efectivo = ?,
           total_yape_plin = ?,
           total_tarjeta = ?,
           total_general = ?
       WHERE id = ? AND status = 'OPEN'`
    ).run(
      now,
      closingNotes,
      breakdown.total_efectivo,
      breakdown.total_yape_plin,
      breakdown.total_tarjeta,
      breakdown.total_general,
      shift.id
    );

    logAudit(db, {
      user: req.user,
      action: 'CIERRE_CAJA',
      details: `${req.user.full_name} cerró turno de caja #${shift.id}. Total: S/ ${breakdown.total_general.toFixed(2)} (Efectivo: S/ ${breakdown.total_efectivo.toFixed(2)}, Yape/Plin: S/ ${breakdown.total_yape_plin.toFixed(2)}, Tarjeta: S/ ${breakdown.total_tarjeta.toFixed(2)}).`,
    });

    return db
      .prepare(
        `SELECT cs.*, u.username, u.full_name
         FROM cash_shifts cs
         JOIN users u ON u.id = cs.user_id
         WHERE cs.id = ?`
      )
      .get(shift.id);
  });

  const payments = db
    .prepare(
      `SELECT p.id, p.stay_id, p.concept, p.method, p.amount, p.created_at, r.room_number
       FROM payments p
       JOIN stays s ON s.id = p.stay_id
       JOIN rooms r ON r.id = s.room_id
       WHERE p.cash_shift_id = ?
       ORDER BY p.created_at ASC`
    )
    .all(shift.id);

  return res.json({
    shift: {
      ...closedShift,
      payments,
    },
  });
});

export default router;
