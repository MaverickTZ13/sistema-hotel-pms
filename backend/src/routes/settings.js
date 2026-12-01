import { Router } from 'express';
import { getDb } from '../db/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { getHotelSettings } from '../services/pricing.js';
import { logAudit } from '../services/audit.js';

const router = Router();

router.get('/', authenticate, (_req, res) => {
  const db = getDb();
  res.json({ settings: getHotelSettings(db), server_time: new Date().toISOString() });
});

router.put('/', authenticate, requireRole('ADMIN'), (req, res) => {
  const { hotel_name, cutoff_time, tolerance_minutes } = req.body || {};

  if (cutoff_time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(cutoff_time))) {
    return res.status(400).json({ error: 'La hora de corte debe tener formato HH:MM (ej. 12:00 o 13:00).' });
  }

  if (tolerance_minutes !== undefined) {
    const tol = Number(tolerance_minutes);
    if (!Number.isInteger(tol) || tol < 0 || tol > 120) {
      return res.status(400).json({ error: 'El margen de tolerancia debe ser un entero entre 0 y 120 minutos.' });
    }
  }

  const db = getDb();
  const now = new Date().toISOString();
  const upsert = db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  );

  if (hotel_name && String(hotel_name).trim()) {
    upsert.run('hotel_name', String(hotel_name).trim(), now);
  }
  if (cutoff_time !== undefined) {
    upsert.run('cutoff_time', String(cutoff_time), now);
  }
  if (tolerance_minutes !== undefined) {
    upsert.run('tolerance_minutes', String(Number(tolerance_minutes)), now);
  }

  const updated = getHotelSettings(db);
  logAudit(db, {
    user: req.user,
    action: 'ACTUALIZAR_CONFIGURACION',
    details: `Configuración actualizada: hora de corte ${updated.cutoff_time}, tolerancia ${updated.tolerance_minutes} min.`,
  });

  res.json({ settings: updated });
});

export default router;
