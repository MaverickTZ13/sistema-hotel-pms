import React, { useEffect, useState } from 'react';
import { Plus, Edit2, Power, Settings, Save, AlertTriangle } from 'lucide-react';
import { apiFetch } from '../api/client.js';
import { CATEGORY_CAPACITY, formatMoney } from '../utils/formatters.js';

const EMPTY_FORM = {
  id: null,
  room_number: '',
  floor: 1,
  category: 'Simple',
  hourly_rate: '',
  daily_rate: '',
};

export default function RoomsAdminPage({ onChanged, notify }) {
  const [rooms, setRooms] = useState([]);
  const [settings, setSettings] = useState({
    hotel_name: 'Hotel Pacífico Real',
    cutoff_time: '12:00',
    tolerance_minutes: 15,
  });
  const [form, setForm] = useState(EMPTY_FORM);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [saving, setSaving] = useState(false);

  async function loadAll() {
    try {
      const [rRes, sRes] = await Promise.all([
        apiFetch('/api/rooms?include_inactive=true'),
        apiFetch('/api/settings'),
      ]);
      setRooms(rRes.rooms);
      setSettings(sRes.settings);
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  function openCreate() {
    setForm(EMPTY_FORM);
    setError('');
    setFieldErrors({});
    setShowForm(true);
  }

  function openEdit(room) {
    setForm({
      id: room.id,
      room_number: room.room_number,
      floor: room.floor,
      category: room.category,
      hourly_rate: String(room.hourly_rate),
      daily_rate: String(room.daily_rate),
    });
    setError('');
    setFieldErrors({});
    setShowForm(true);
  }

  async function handleSaveRoom(e) {
    e.preventDefault();
    setError('');
    const nextFieldErrors = {};
    const num = String(form.room_number || '').trim();
    const floorNum = Number(form.floor);
    const h = Number(form.hourly_rate);
    const d = Number(form.daily_rate);

    if (!num) nextFieldErrors.room_number = true;
    if (form.floor === '' || !Number.isInteger(floorNum) || floorNum < 1) nextFieldErrors.floor = true;
    if (!form.category) nextFieldErrors.category = true;
    if (form.hourly_rate === '' || !Number.isFinite(h) || h <= 0) nextFieldErrors.hourly_rate = true;
    if (form.daily_rate === '' || !Number.isFinite(d) || d <= 0) nextFieldErrors.daily_rate = true;

    setFieldErrors(nextFieldErrors);

    if (nextFieldErrors.room_number || nextFieldErrors.floor || nextFieldErrors.category) {
      setError('Complete todos los campos obligatorios (número de habitación, piso y categoría).');
      return;
    }
    if (nextFieldErrors.hourly_rate || nextFieldErrors.daily_rate) {
      setError('Ambas tarifas (Por Hora y Por Día) son obligatorias y deben ser valores numéricos mayores a cero.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        room_number: form.room_number.trim(),
        floor: Number(form.floor),
        category: form.category,
        hourly_rate: h,
        daily_rate: d,
      };
      if (form.id) {
        await apiFetch(`/api/rooms/${form.id}`, { method: 'PUT', body: payload });
        notify(`Habitación ${payload.room_number} actualizada.`, 'success');
      } else {
        await apiFetch('/api/rooms', { method: 'POST', body: payload });
        notify(`Habitación ${payload.room_number} creada.`, 'success');
      }
      setShowForm(false);
      await loadAll();
      onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(room) {
    try {
      await apiFetch(`/api/rooms/${room.id}/active`, {
        method: 'PATCH',
        body: { active: !room.active },
      });
      notify(
        `Habitación ${room.room_number} ${room.active ? 'desactivada' : 'reactivada'}.`,
        'success'
      );
      await loadAll();
      onChanged();
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function handleSaveSettings(e) {
    e.preventDefault();
    try {
      await apiFetch('/api/settings', {
        method: 'PUT',
        body: {
          hotel_name: settings.hotel_name,
          cutoff_time: settings.cutoff_time,
          tolerance_minutes: Number(settings.tolerance_minutes),
        },
      });
      notify('Parámetros operativos del hotel actualizados.', 'success');
      onChanged();
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  return (
    <div style={{ display: 'grid', gap: '1.25rem' }}>
      {/* Configuración Operativa (Hora de Corte & Tolerancia Penalidad) */}
      <div className="card">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.9rem' }}>
          <Settings size={18} color="#1e40af" />
          <h2 style={{ fontSize: '1.05rem', fontWeight: 700 }}>
            Parámetros Operativos del Hotel (RF-4.3 y RF-5.2)
          </h2>
        </div>

        <form onSubmit={handleSaveSettings} className="form-grid-3" style={{ alignItems: 'end' }}>
          <div className="form-field">
            <label>Nombre del Hotel (para tickets)</label>
            <input
              type="text"
              value={settings.hotel_name}
              onChange={(e) => setSettings({ ...settings, hotel_name: e.target.value })}
              required
            />
          </div>
          <div className="form-field">
            <label>Hora de Corte Estadía por Día (ej. 12:00 o 13:00)</label>
            <input
              type="time"
              value={settings.cutoff_time}
              onChange={(e) => setSettings({ ...settings, cutoff_time: e.target.value })}
              required
            />
          </div>
          <div style={{ display: 'flex', gap: '0.65rem', alignItems: 'flex-end' }}>
            <div className="form-field" style={{ flex: 1 }}>
              <label>Tolerancia Hora Extra (min)</label>
              <input
                type="number"
                min="0"
                max="120"
                value={settings.tolerance_minutes}
                onChange={(e) => setSettings({ ...settings, tolerance_minutes: e.target.value })}
                required
              />
            </div>
            <button type="submit" className="btn btn-primary">
              <Save size={15} /> Guardar
            </button>
          </div>
        </form>
      </div>

      {/* Catálogo de Habitaciones CRUD */}
      <div className="card">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '1rem',
            flexWrap: 'wrap',
            gap: '0.75rem',
          }}
        >
          <div>
            <h2 style={{ fontSize: '1.1rem', fontWeight: 800 }}>
              Catálogo de Habitaciones y Tarifario Dual
            </h2>
            <p style={{ fontSize: '0.82rem', color: '#64748b' }}>
              Capacidad fija sin excepciones: Simple (1), Matrimonial (2), Doble (2), Triple (3).
              Los cambios de tarifa solo aplican a nuevos Check-in.
            </p>
          </div>
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            <Plus size={16} /> Nueva Habitación
          </button>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Habitación</th>
                <th>Piso</th>
                <th>Categoría</th>
                <th>Aforo Fijo</th>
                <th>Tarifa / Hora</th>
                <th>Tarifa / Día</th>
                <th>Estado</th>
                <th>Activa</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {rooms.map((room) => (
                <tr key={room.id} style={{ opacity: room.active ? 1 : 0.55 }}>
                  <td>
                    <strong>Hab. {room.room_number}</strong>
                  </td>
                  <td>Piso {room.floor}</td>
                  <td>{room.category}</td>
                  <td>{room.max_capacity} pers. (Fijo)</td>
                  <td>{formatMoney(room.hourly_rate)}</td>
                  <td>{formatMoney(room.daily_rate)}</td>
                  <td>
                    <span
                      className={`status-chip chip-${
                        room.status === 'DISPONIBLE'
                          ? 'disponible'
                          : room.status === 'OCUPADA'
                          ? 'ocupada'
                          : 'en-limpieza'
                      }`}
                    >
                      {room.status}
                    </span>
                  </td>
                  <td>{room.active ? 'Sí' : 'Inactiva'}</td>
                  <td>
                    <div style={{ display: 'flex', gap: '0.4rem' }}>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => openEdit(room)}
                      >
                        <Edit2 size={13} /> Editar
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        disabled={room.active && room.status === 'OCUPADA'}
                        title={
                          room.status === 'OCUPADA'
                            ? 'No se puede desactivar mientras esté Ocupada'
                            : room.active
                            ? 'Desactivar habitación'
                            : 'Reactivar habitación'
                        }
                        onClick={() => toggleActive(room)}
                      >
                        <Power size={13} /> {room.active ? 'Desactivar' : 'Activar'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal Crear / Editar Habitación */}
      {showForm && (
        <div className="modal-backdrop">
          <div className="modal modal-sm">
            <div className="modal-header">
              <h2>{form.id ? `Editar Habitación ${form.room_number}` : 'Registrar Nueva Habitación'}</h2>
            </div>
            <form onSubmit={handleSaveRoom} noValidate>
              <div className="modal-body" style={{ display: 'grid', gap: '0.85rem' }}>
                {error && (
                  <div className="alert-box alert-error" style={{ marginBottom: 0 }}>
                    <AlertTriangle size={16} />
                    <span>{error}</span>
                  </div>
                )}

                <div className="form-grid">
                  <div className="form-field">
                    <label>Número de Habitación *</label>
                    <input
                      type="text"
                      placeholder="Ej. 401"
                      value={form.room_number}
                      onChange={(e) => setForm({ ...form, room_number: e.target.value })}
                      style={fieldErrors.room_number ? { borderColor: '#dc2626', background: '#fef2f2' } : undefined}
                      required
                    />
                  </div>
                  <div className="form-field">
                    <label>Piso *</label>
                    <input
                      type="number"
                      min="1"
                      max="50"
                      value={form.floor}
                      onChange={(e) => setForm({ ...form, floor: e.target.value })}
                      style={fieldErrors.floor ? { borderColor: '#dc2626', background: '#fef2f2' } : undefined}
                      required
                    />
                  </div>
                </div>

                <div className="form-grid">
                  <div className="form-field">
                    <label>Categoría *</label>
                    <select
                      value={form.category}
                      onChange={(e) => setForm({ ...form, category: e.target.value })}
                      style={fieldErrors.category ? { borderColor: '#dc2626', background: '#fef2f2' } : undefined}
                    >
                      <option value="Simple">Simple</option>
                      <option value="Matrimonial">Matrimonial</option>
                      <option value="Doble">Doble</option>
                      <option value="Triple">Triple</option>
                    </select>
                  </div>
                  <div className="form-field">
                    <label>Capacidad Máxima (Bloqueada)</label>
                    <input
                      type="text"
                      readOnly
                      value={`${CATEGORY_CAPACITY[form.category]} persona(s) — Estricta`}
                    />
                  </div>
                </div>

                <div className="form-grid">
                  <div className="form-field">
                    <label>Tarifa por Hora (S/) *</label>
                    <input
                      type="number"
                      step="0.50"
                      min="0.50"
                      placeholder="Ej. 25.00"
                      value={form.hourly_rate}
                      onChange={(e) => setForm({ ...form, hourly_rate: e.target.value })}
                      style={fieldErrors.hourly_rate ? { borderColor: '#dc2626', background: '#fef2f2' } : undefined}
                      required
                    />
                  </div>
                  <div className="form-field">
                    <label>Tarifa por Día / Noche (S/) *</label>
                    <input
                      type="number"
                      step="0.50"
                      min="0.50"
                      placeholder="Ej. 110.00"
                      value={form.daily_rate}
                      onChange={(e) => setForm({ ...form, daily_rate: e.target.value })}
                      style={fieldErrors.daily_rate ? { borderColor: '#dc2626', background: '#fef2f2' } : undefined}
                      required
                    />
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-outline" onClick={() => setShowForm(false)}>
                  Cancelar
                </button>
                <button type="submit" className="btn btn-primary" disabled={saving}>
                  {saving ? 'Guardando...' : 'Guardar Habitación'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
