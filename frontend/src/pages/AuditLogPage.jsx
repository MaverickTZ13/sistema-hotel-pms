import React, { useEffect, useState } from 'react';
import { ShieldCheck, RefreshCw } from 'lucide-react';
import { apiFetch } from '../api/client.js';
import { formatDateTimePeru } from '../utils/formatters.js';

export default function AuditLogPage({ notify }) {
  const [logs, setLogs] = useState([]);
  const [actions, setActions] = useState([]);
  const [filterAction, setFilterAction] = useState('');
  const [filterRoom, setFilterRoom] = useState('');
  const [loading, setLoading] = useState(true);

  async function loadAudit() {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (filterAction) params.set('action', filterAction);
      if (filterRoom.trim()) params.set('room_number', filterRoom.trim());
      const qs = params.toString() ? `?${params.toString()}` : '';
      const res = await apiFetch(`/api/audit${qs}`);
      setLogs(res.logs);
      setActions(res.available_actions || []);
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAudit();
  }, [filterAction]);

  return (
    <div className="card">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '1rem',
          marginBottom: '1rem',
        }}
      >
        <div>
          <h1 style={{ fontSize: '1.25rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <ShieldCheck size={22} color="#059669" /> Bitácora de Auditoría Inmutable (RF-1.2)
          </h1>
          <p style={{ fontSize: '0.84rem', color: '#64748b' }}>
            Solo consulta para Administrador. Protegida contra modificación o borrado tanto en la
            API como a nivel de triggers en Cloudflare D1 (SQLite).
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <select
            value={filterAction}
            onChange={(e) => setFilterAction(e.target.value)}
            style={{ padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid #cbd5e1' }}
          >
            <option value="">Todas las acciones</option>
            {actions.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>

          <input
            type="text"
            placeholder="Filtrar Hab. (ej. 201)"
            value={filterRoom}
            onChange={(e) => setFilterRoom(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && loadAudit()}
            style={{
              padding: '0.45rem 0.65rem',
              borderRadius: '8px',
              border: '1px solid #cbd5e1',
              width: '165px',
            }}
          />

          <button type="button" className="btn btn-outline btn-sm" onClick={loadAudit}>
            <RefreshCw size={14} /> Consultar
          </button>
        </div>
      </div>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Fecha/Hora Servidor</th>
              <th>Usuario</th>
              <th>Rol</th>
              <th>Hab.</th>
              <th>Acción</th>
              <th>Detalle de Operación</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={7} style={{ textAlign: 'center', padding: '1.5rem', color: '#64748b' }}>
                  Cargando historial de auditoría...
                </td>
              </tr>
            ) : logs.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ textAlign: 'center', padding: '1.5rem', color: '#64748b' }}>
                  No hay eventos que coincidan con el filtro.
                </td>
              </tr>
            ) : (
              logs.map((log) => (
                <tr key={log.id}>
                  <td>{log.id}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{formatDateTimePeru(log.created_at)}</td>
                  <td>
                    <code>{log.username}</code>
                  </td>
                  <td>{log.user_role}</td>
                  <td>{log.room_number ? `Hab. ${log.room_number}` : '—'}</td>
                  <td>
                    <span className="status-chip chip-ocupada">{log.action}</span>
                  </td>
                  <td style={{ fontSize: '0.84rem' }}>{log.details}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
