import { getRuntimeConfig } from '../config.js';
import { hashPassword, signJwt, verifyPassword } from '../crypto.js';
import { HttpError, jsonResponse, readJsonBody } from '../http.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { buildAuditStatement, logAudit } from '../services/audit.js';

// POST /api/auth/login — RF-1.1 / HU-1.1
export async function handleLogin(request, env) {
  const { username, password } = await readJsonBody(request);
  if (!username || !password) {
    return jsonResponse({ error: 'Usuario o contraseña incorrectos.' }, 401);
  }

  const user = await env.DB.prepare(
    'SELECT id, username, password_hash, full_name, role, active FROM users WHERE username = ?'
  )
    .bind(String(username).trim())
    .first();

  if (!user || !user.active || !(await verifyPassword(String(password), user.password_hash))) {
    return jsonResponse({ error: 'Usuario o contraseña incorrectos.' }, 401);
  }

  const cfg = getRuntimeConfig(env);
  const token = await signJwt(
    { sub: user.id, username: user.username, role: user.role },
    cfg.JWT_SECRET,
    cfg.JWT_EXPIRES_IN
  );

  await logAudit(env.DB, {
    user,
    action: 'LOGIN',
    details: `${user.full_name} (${user.username}) inició sesión como ${user.role}.`,
  });

  return jsonResponse({
    token,
    user: {
      id: user.id,
      username: user.username,
      full_name: user.full_name,
      role: user.role,
    },
    server_time: new Date().toISOString(),
  });
}

// GET /api/auth/me
export async function handleMe(request, env) {
  const user = await authenticate(request, env);

  const activeShift = await env.DB.prepare(
    `SELECT id, opened_at, status, opening_notes
     FROM cash_shifts
     WHERE user_id = ? AND status = 'OPEN'
     ORDER BY id DESC LIMIT 1`
  )
    .bind(user.id)
    .first();

  return jsonResponse({
    user,
    active_shift: activeShift || null,
    server_time: new Date().toISOString(),
  });
}

// GET /api/auth/users (solo ADMIN)
export async function handleListUsers(request, env) {
  const user = await authenticate(request, env);
  requireRole(user, 'ADMIN');

  const { results } = await env.DB.prepare(
    'SELECT id, username, full_name, role, active, created_at FROM users ORDER BY id ASC'
  ).all();

  return jsonResponse({ users: results || [] });
}

// POST /api/auth/users (solo ADMIN)
export async function handleCreateUser(request, env) {
  const currentUser = await authenticate(request, env);
  requireRole(currentUser, 'ADMIN');

  const { username, password, full_name, role } = await readJsonBody(request);
  const cleanUser = String(username || '').trim();
  const cleanName = String(full_name || '').trim();

  if (!cleanUser || !cleanName || !password || String(password).length < 6) {
    throw new HttpError(
      400,
      'Debe ingresar usuario, nombre completo y contraseña (mínimo 6 caracteres).'
    );
  }
  if (!['ADMIN', 'RECEPCIONISTA'].includes(role)) {
    throw new HttpError(400, 'Rol inválido. Use ADMIN o RECEPCIONISTA.');
  }

  const existing = await env.DB.prepare('SELECT id FROM users WHERE username = ?')
    .bind(cleanUser)
    .first();
  if (existing) {
    throw new HttpError(409, 'El nombre de usuario ya existe.');
  }

  const now = new Date().toISOString();
  const hash = await hashPassword(String(password));

  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO users (username, password_hash, full_name, role, active, created_at)
         VALUES (?, ?, ?, ?, 1, ?)`
      ).bind(cleanUser, hash, cleanName, role, now),
      buildAuditStatement(env.DB, {
        user: currentUser,
        action: 'CREAR_USUARIO',
        details: `Administrador creó usuario ${cleanUser} (${cleanName}) con rol ${role}.`,
        createdAt: now,
      }),
    ]);
  } catch (err) {
    if (String(err?.message || '').includes('UNIQUE')) {
      throw new HttpError(409, 'El nombre de usuario ya existe.');
    }
    throw err;
  }

  const created = await env.DB.prepare(
    'SELECT id, username, full_name, role, active, created_at FROM users WHERE username = ?'
  )
    .bind(cleanUser)
    .first();

  return jsonResponse({ user: created }, 201);
}
