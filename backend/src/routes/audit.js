import { Router } from 'express';
import { getDb } from '../db/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';

const router = Router();

// RF-1.2 / HU-1.2: Consulta de bitácora inmutable (SOLO ADMINISTRADOR, solo lectura, sin DELETE/PUT)
router.get('/', authenticate, requireRole('ADMIN'), (req, res) => {
  const db = getDb();
  const { action, room_number, username, limit = '200' } = req.query;

  const conditions = [];
  const params = [];

  if (action && String(action).trim()) {
    conditions.push('action = ?');
    params.push(String(action).trim());
  }
  if (room_number && String(room_number).trim()) {
    conditions.push('room_number = ?');
    params.push(String(room_number).trim());
  }
  if (username && String(username).trim()) {
    conditions.push('username = ?');
    params.push(String(username).trim());
  }

  const safeLimit = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const logs = db
    .prepare(
      `SELECT id, user_id, username, user_role, room_id, room_number, action, details, created_at
       FROM audit_logs
       ${whereClause}
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(...params, safeLimit);

  const actions = db
    .prepare('SELECT DISTINCT action FROM audit_logs ORDER BY action ASC')
    .all()
    .map((r) => r.action);

  res.json({ logs, available_actions: actions });
});

export default router;
