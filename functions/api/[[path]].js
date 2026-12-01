import { handleApiRequest } from '../../cloudflare/router.js';

/**
 * Cloudflare Pages Function catch-all para todas las rutas /api/*
 * Utiliza el binding D1 `env.DB` definido en wrangler.toml.
 */
export async function onRequest(context) {
  return handleApiRequest(context.request, context.env);
}
