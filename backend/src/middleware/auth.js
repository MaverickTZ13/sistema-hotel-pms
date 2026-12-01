import jwt from 'jsonwebtoken';
import { CONFIG } from '../config.js';
import { getDb } from '../db/database.js';

export function authenticate(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Acceso denegado. Debe iniciar sesión.' });
  }

  const token = authHeader.slice(7);
  try {
    const payload = jwt.verify(token, CONFIG.JWT_SECRET);
    const db = getDb();
    const user = db
      .prepare('SELECT id, username, full_name, role, active FROM users WHERE id = ?')
      .get(payload.sub);

    if (!user || !user.active) {
      return res.status(401).json({ error: 'Sesión inválida o usuario inactivo.' });
    }

    req.user = user;
    next();
  } catch {
    return res.status(401).json({ error: 'Sesión expirada o token inválido.' });
  }
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({
        error: 'No tiene permisos para acceder a este recurso.',
      });
    }
    next();
  };
}
