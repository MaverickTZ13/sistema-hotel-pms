import { jsonResponse } from '../http.js';
import { authenticate, requireRole } from '../middleware/auth.js';

// GET /api/audit — RF-1.2 / HU-1.2 (SOLO ADMINISTRADOR, solo lectura)
export async function handleListAuditLogs(request, env, url) {
  const user = await authenticate(request, env);
  requireRole(user, 'ADMIN');

  const action = url.searchParams.get('action');
  const roomNumber = url.searchParams.get('room_number');
  const username = url.searchParams.get('username');
  const limit = url.searchParams.get('limit') || '200';

  const conditions = [];
  const params = [];

  if (action && action.trim()) {
    conditions.push('action = ?');
    params.push(action.trim());
  }
  if (roomNumber && roomNumber.trim()) {
    conditions.push('room_number = ?');
    params.push(roomNumber.trim());
  }
  if (username && username.trim()) {
    conditions.push('username = ?');
    params.push(username.trim());
  }

  const safeLimit = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const [logsRes, actionsRes] = await env.DB.batch([
    env.DB.prepare(
      `SELECT id, user_id, username, user_role, room_id, room_number, action, details, created_at
       FROM audit_logs
       ${whereClause}
       ORDER BY id DESC
       LIMIT ?`
    ).bind(...params, safeLimit),
    env.DB.prepare('SELECT DISTINCT action FROM audit_logs ORDER BY action ASC'),
  ]);

  const logs = logsRes.results || [];
  const available_actions = (actionsRes.results || []).map((r) => r.action);

  return jsonResponse({ logs, available_actions });
}
