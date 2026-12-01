import { getRuntimeConfig } from '../config.js';
import { verifyJwt } from '../crypto.js';
import { HttpError } from '../http.js';

export async function authenticate(request, env) {
  const authHeader = request.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new HttpError(401, 'Acceso denegado. Debe iniciar sesión.');
  }

  const token = authHeader.slice(7);
  const cfg = getRuntimeConfig(env);

  let payload;
  try {
    payload = await verifyJwt(token, cfg.JWT_SECRET);
  } catch {
    throw new HttpError(401, 'Sesión expirada o token inválido.');
  }

  const user = await env.DB.prepare(
    'SELECT id, username, full_name, role, active FROM users WHERE id = ?'
  )
    .bind(payload.sub)
    .first();

  if (!user || !user.active) {
    throw new HttpError(401, 'Sesión inválida o usuario inactivo.');
  }

  return user;
}

export function requireRole(user, ...roles) {
  if (!user || !roles.includes(user.role)) {
    throw new HttpError(403, 'No tiene permisos para acceder a este recurso.');
  }
}
