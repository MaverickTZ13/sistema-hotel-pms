import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { CONFIG } from '../config.js';
import { getDb } from '../db/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { logAudit } from '../services/audit.js';

const router = Router();

// RF-1.1 / HU-1.1: Login con credenciales únicas y mensaje de error genérico
router.post('/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(401).json({ error: 'Credenciales inválidas.' });
  }

  const db = getDb();
  const user = db
    .prepare('SELECT id, username, password_hash, full_name, role, active FROM users WHERE username = ?')
    .get(String(username).trim());

  if (!user || !user.active || !bcrypt.compareSync(String(password), user.password_hash)) {
    return res.status(401).json({ error: 'Credenciales inválidas.' });
  }

  const token = jwt.sign(
    { sub: user.id, username: user.username, role: user.role },
    CONFIG.JWT_SECRET,
    { expiresIn: CONFIG.JWT_EXPIRES_IN }
  );

  logAudit(db, {
    user,
    action: 'LOGIN',
    details: `${user.full_name} (${user.username}) inició sesión como ${user.role}.`,
  });

  return res.json({
    token,
    user: {
      id: user.id,
      username: user.username,
      full_name: user.full_name,
      role: user.role,
    },
    server_time: new Date().toISOString(),
  });
});

router.get('/me', authenticate, (req, res) => {
  const db = getDb();
  const activeShift = db
    .prepare(
      `SELECT id, opened_at, status, opening_notes
       FROM cash_shifts
       WHERE user_id = ? AND status = 'OPEN'
       ORDER BY id DESC LIMIT 1`
    )
    .get(req.user.id);

  res.json({
    user: req.user,
    active_shift: activeShift || null,
    server_time: new Date().toISOString(),
  });
});

// Gestión básica de usuarios (solo Administrador)
router.get('/users', authenticate, requireRole('ADMIN'), (_req, res) => {
  const db = getDb();
  const users = db
    .prepare('SELECT id, username, full_name, role, active, created_at FROM users ORDER BY id ASC')
    .all();
  res.json({ users });
});

router.post('/users', authenticate, requireRole('ADMIN'), (req, res) => {
  const { username, password, full_name, role } = req.body || {};
  const cleanUser = String(username || '').trim();
  const cleanName = String(full_name || '').trim();

  if (!cleanUser || !cleanName || !password || String(password).length < 6) {
    return res.status(400).json({
      error: 'Debe ingresar usuario, nombre completo y contraseña (mínimo 6 caracteres).',
    });
  }
  if (!['ADMIN', 'RECEPCIONISTA'].includes(role)) {
    return res.status(400).json({ error: 'Rol inválido. Use ADMIN o RECEPCIONISTA.' });
  }

  const db = getDb();
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(cleanUser);
  if (existing) {
    return res.status(409).json({ error: 'El nombre de usuario ya existe.' });
  }

  const now = new Date().toISOString();
  const hash = bcrypt.hashSync(String(password), 10);
  const result = db
    .prepare(
      `INSERT INTO users (username, password_hash, full_name, role, active, created_at)
       VALUES (?, ?, ?, ?, 1, ?)`
    )
    .run(cleanUser, hash, cleanName, role, now);

  logAudit(db, {
    user: req.user,
    action: 'CREAR_USUARIO',
    details: `Administrador creó usuario ${cleanUser} (${cleanName}) con rol ${role}.`,
  });

  return res.status(201).json({
    user: {
      id: Number(result.lastInsertRowid),
      username: cleanUser,
      full_name: cleanName,
      role,
      active: 1,
      created_at: now,
    },
  });
});

export default router;
