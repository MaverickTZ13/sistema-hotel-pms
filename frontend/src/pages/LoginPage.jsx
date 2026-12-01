import React, { useState } from 'react';
import { Building2, Lock, AlertTriangle } from 'lucide-react';
import { apiFetch, setStoredToken } from '../api/client.js';

export default function LoginPage({ onLoginSuccess }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    if (!username.trim() || !password) {
      setError('Usuario o contraseña incorrectos.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: { username, password },
      });
      setStoredToken(res.token);
      onLoginSuccess(res.user);
    } catch (err) {
      setError(err.message || 'Usuario o contraseña incorrectos.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-page">
      <div className="login-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1.4rem' }}>
          <div className="brand-badge" style={{ width: '44px', height: '44px' }}>
            <Building2 size={24} />
          </div>
          <div>
            <h1 style={{ fontSize: '1.25rem', fontWeight: 800 }}>Hotel Pacífico Real</h1>
            <p style={{ fontSize: '0.82rem', color: '#64748b' }}>
              Sistema de Control Operativo y Antifraude
            </p>
          </div>
        </div>

        {error && (
          <div className="alert-box alert-error">
            <AlertTriangle size={17} style={{ flexShrink: 0 }} />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate style={{ display: 'grid', gap: '0.95rem' }}>
          <div className="form-field">
            <label htmlFor="username">Usuario</label>
            <input
              id="username"
              type="text"
              autoComplete="username"
              placeholder="Ingrese su usuario"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </div>

          <div className="form-field">
            <label htmlFor="password">Contraseña</label>
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              placeholder="Ingrese su contraseña"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          <button type="submit" className="btn btn-primary" disabled={loading} style={{ width: '100%', padding: '0.7rem' }}>
            <Lock size={16} /> {loading ? 'Validando acceso...' : 'Iniciar Sesión'}
          </button>
        </form>

        <div
          style={{
            marginTop: '1.4rem',
            padding: '0.85rem',
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            borderRadius: '10px',
            fontSize: '0.78rem',
            color: '#475569',
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: '0.35rem', color: '#0f172a' }}>
            Credenciales iniciales de prueba:
          </div>
          <div>
            • <strong>Administrador:</strong> <code>admin</code> / <code>Admin123!</code>
          </div>
          <div>
            • <strong>Recepcionista 1:</strong> <code>recepcion1</code> / <code>Recep123!</code>
          </div>
          <div>
            • <strong>Recepcionista 2:</strong> <code>recepcion2</code> / <code>Recep123!</code>
          </div>
        </div>
      </div>
    </div>
  );
}
