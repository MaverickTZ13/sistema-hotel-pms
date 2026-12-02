import React, { useEffect, useState } from 'react';
import {
  X,
  ArrowUpRight,
  LogOut,
  Clock,
  AlertTriangle,
  Users,
  UserPlus,
  Edit2,
  CheckCircle2,
  Receipt,
  ShieldAlert,
} from 'lucide-react';
import { apiFetch } from '../api/client.js';
import {
  formatDateTimePeru,
  formatDurationHHMMSS,
  formatMoney,
  getPeruTodayISO,
  PAYMENT_METHOD_LABELS,
  validateBirthDateClient,
} from '../utils/formatters.js';

const EMPTY_COMPANION = {
  dni: '',
  first_name: '',
  last_name: '',
  birth_date: '',
  autocompleted: false,
};

export default function StayDetailModal({
  room,
  activeShift,
  serverNowMs,
  onClose,
  onGuestAdded,
  onGuestUpdated,
  onUpgraded,
  onCheckedOut,
  onNeedOpenShift,
}) {
  const [detail, setDetail] = useState(null);
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [upgradeMethod, setUpgradeMethod] = useState('EFECTIVO');
  const [checkoutMethod, setCheckoutMethod] = useState('');
  const [busy, setBusy] = useState(false);
  const [showAddGuest, setShowAddGuest] = useState(false);
  const [newGuest, setNewGuest] = useState(EMPTY_COMPANION);
  const [addingGuest, setAddingGuest] = useState(false);
  const [editingGuest, setEditingGuest] = useState(null);
  const [savingGuestEdit, setSavingGuestEdit] = useState(false);

  const stayId = room.active_stay?.id;

  async function loadDetail() {
    if (!stayId) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch(`/api/stays/${stayId}`);
      setDetail(res.stay);
      setSettings(res.settings);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadDetail();
  }, [stayId]);

  async function handleUpgrade() {
    if (!activeShift) {
      setError('Debe abrir caja antes de realizar un Upgrade.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch(`/api/stays/${stayId}/upgrade`, {
        method: 'POST',
        body: { payment_method: upgradeMethod },
      });
      await loadDetail();
      onUpgraded(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCheckout() {
    if (!activeShift) {
      setError('Debe abrir caja antes de confirmar el Check-out.');
      return;
    }
    if (detail?.pending_total > 0 && !checkoutMethod) {
      setError('Debe seleccionar el método de pago (Efectivo, Yape/Plin o Tarjeta) para cobrar el saldo pendiente.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch(`/api/stays/${stayId}/checkout`, {
        method: 'POST',
        body: { payment_method: checkoutMethod || undefined },
      });
      onCheckedOut(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const todayPeruIso = getPeruTodayISO(serverNowMs);
  const newGuestEval = validateBirthDateClient(newGuest.birth_date, serverNowMs);
  const newGuestIsFuture = Boolean(newGuest.birth_date) && newGuestEval.isFuture;
  const newGuestIsInvalid = Boolean(newGuest.birth_date) && !newGuestEval.valid && !newGuestEval.isFuture;
  const newGuestAge = newGuestEval.valid ? newGuestEval.age : null;

  async function handleNewGuestDniChange(rawValue) {
    const clean = rawValue.replace(/\D/g, '').slice(0, 8);
    setNewGuest((prev) => ({ ...prev, dni: clean, autocompleted: false }));
    if (clean.length === 8) {
      try {
        const res = await apiFetch(`/api/guests/by-dni/${clean}`);
        if (res.found && res.guest) {
          setNewGuest((prev) =>
            prev.dni === clean
              ? {
                  ...prev,
                  first_name: res.guest.first_name,
                  last_name: res.guest.last_name,
                  birth_date: res.guest.birth_date,
                  autocompleted: true,
                }
              : prev
          );
        }
      } catch {
        // Silencioso si no hay coincidencia
      }
    }
  }

  async function handleAddCompanion(e) {
    e.preventDefault();
    setError('');

    if (!/^\d{8}$/.test(newGuest.dni)) {
      setError('El DNI debe tener exactamente 8 dígitos numéricos.');
      return;
    }
    if (!newGuest.first_name.trim() || !newGuest.last_name.trim() || !newGuest.birth_date) {
      setError('Complete nombres, apellidos y fecha de nacimiento del acompañante.');
      return;
    }
    const ev = validateBirthDateClient(newGuest.birth_date, serverNowMs);
    if (!ev.valid) {
      setError(
        ev.isFuture
          ? 'La fecha de nacimiento del acompañante no puede ser futura.'
          : 'La fecha de nacimiento del acompañante es inválida.'
      );
      return;
    }

    setAddingGuest(true);
    try {
      const res = await apiFetch(`/api/stays/${stayId}/guests`, {
        method: 'POST',
        body: {
          dni: newGuest.dni,
          first_name: newGuest.first_name.trim(),
          last_name: newGuest.last_name.trim(),
          birth_date: newGuest.birth_date,
        },
      });
      setNewGuest(EMPTY_COMPANION);
      setShowAddGuest(false);
      await loadDetail();
      if (onGuestAdded) onGuestAdded(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setAddingGuest(false);
    }
  }

  const editGuestEval = editingGuest
    ? validateBirthDateClient(editingGuest.birth_date, serverNowMs)
    : { valid: false, isFuture: false, isTooOld: false, age: null };
  const editGuestIsFuture = Boolean(editingGuest?.birth_date) && editGuestEval.isFuture;
  const editGuestIsInvalid =
    Boolean(editingGuest?.birth_date) && !editGuestEval.valid && !editGuestEval.isFuture;
  const editGuestAge = editGuestEval.valid ? editGuestEval.age : null;
  const editTitularMinorBlocked =
    Boolean(editingGuest?.is_titular) && editGuestAge !== null && editGuestAge < 18;

  function startEditGuest(g) {
    setError('');
    setShowAddGuest(false);
    setEditingGuest({
      id: g.id,
      dni: g.dni,
      is_titular: Boolean(g.is_titular),
      first_name: g.first_name,
      last_name: g.last_name,
      birth_date: g.birth_date,
    });
  }

  async function handleSaveGuestEdit(e) {
    e.preventDefault();
    if (!editingGuest) return;
    setError('');

    if (!editingGuest.first_name.trim() || !editingGuest.last_name.trim() || !editingGuest.birth_date) {
      setError('Nombres, apellidos y fecha de nacimiento son obligatorios.');
      return;
    }
    const ev = validateBirthDateClient(editingGuest.birth_date, serverNowMs);
    if (!ev.valid) {
      setError(
        ev.isFuture
          ? 'La fecha de nacimiento no puede ser futura.'
          : 'La fecha de nacimiento es inválida.'
      );
      return;
    }
    if (editingGuest.is_titular && ev.age < 18) {
      setError('El huésped titular debe ser mayor de 18 años.');
      return;
    }

    setSavingGuestEdit(true);
    try {
      const res = await apiFetch(`/api/stays/${stayId}/guests/${editingGuest.id}`, {
        method: 'PUT',
        body: {
          first_name: editingGuest.first_name.trim(),
          last_name: editingGuest.last_name.trim(),
          birth_date: editingGuest.birth_date,
        },
      });
      setEditingGuest(null);
      await loadDetail();
      if (onGuestUpdated) onGuestUpdated(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingGuestEdit(false);
    }
  }

  const remainingSec = detail
    ? Math.floor((new Date(detail.expected_check_out_at).getTime() - serverNowMs) / 1000)
    : 0;

  return (
    <div className="modal-backdrop">
      <div className="modal">
        <div className="modal-header">
          <div>
            <h2>
              Gestión de Estadía — Hab. {room.room_number} ({room.category})
            </h2>
            <div style={{ fontSize: '0.8rem', color: '#64748b' }}>
              Piso {room.floor} · Estado actual: Ocupada
            </div>
          </div>
          <button type="button" className="btn btn-outline btn-sm" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          {!activeShift && (
            <div className="alert-box alert-error" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                <ShieldAlert size={18} />
                <span>Debe abrir caja para cobrar upgrades o ejecutar check-out.</span>
              </div>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => {
                  onClose();
                  onNeedOpenShift();
                }}
              >
                Abrir Caja
              </button>
            </div>
          )}

          {error && (
            <div className="alert-box alert-error">
              <AlertTriangle size={18} />
              <span>{error}</span>
            </div>
          )}

          {loading || !detail ? (
            <div style={{ padding: '2rem', textAlign: 'center', color: '#64748b' }}>
              Cargando detalle de estadía...
            </div>
          ) : (
            <>
              {/* Estado de tiempo en vivo */}
              <div
                className={`alert-box ${
                  remainingSec <= 0
                    ? 'alert-error'
                    : remainingSec <= 15 * 60
                    ? 'alert-warning'
                    : 'alert-success'
                }`}
                style={{ justifyContent: 'space-between', alignItems: 'center' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                  <Clock size={20} />
                  <div>
                    <div style={{ fontWeight: 700 }}>
                      {remainingSec <= 0
                        ? 'TIEMPO VENCIDO — Contactar a la habitación'
                        : remainingSec <= 15 * 60
                        ? 'POR VENCER (menos de 15 minutos)'
                        : detail.modality === 'HORAS'
                        ? `Estadía Por Horas (${detail.quantity}h)`
                        : `Estadía Por Días (${detail.quantity}d)`}
                      {detail.upgraded_from_hours ? ' · Convertida desde Horas' : ''}
                    </div>
                    <div style={{ fontSize: '0.8rem' }}>
                      Ingreso: {formatDateTimePeru(detail.check_in_at)} · Límite:{' '}
                      <strong>{formatDateTimePeru(detail.expected_check_out_at)}</strong>
                    </div>
                  </div>
                </div>
                <div
                  style={{
                    fontFamily: 'Consolas, monospace',
                    fontWeight: 800,
                    fontSize: '1.15rem',
                  }}
                >
                  {remainingSec <= 0
                    ? `+${formatDurationHHMMSS(Math.abs(remainingSec))}`
                    : formatDurationHHMMSS(remainingSec)}
                </div>
              </div>

              {/* Huéspedes registrados + opción de agregar acompañante tardío si hay cupo */}
              <div className="card" style={{ marginBottom: '1rem', padding: '0.9rem' }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '0.5rem',
                    gap: '0.5rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: '0.86rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <Users size={15} /> Huéspedes Registrados ({detail.guests.length}/{detail.max_capacity})
                  </div>

                  {detail.guests.length < detail.max_capacity ? (
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      onClick={() => {
                        setShowAddGuest((prev) => !prev);
                        setError('');
                      }}
                    >
                      <UserPlus size={14} /> {showAddGuest ? 'Ocultar formulario' : 'Agregar Acompañante'}
                    </button>
                  ) : (
                    <span style={{ fontSize: '0.75rem', color: '#64748b', fontWeight: 600 }}>
                      Aforo máximo alcanzado
                    </span>
                  )}
                </div>

                {detail.guests.map((g) => (
                  <div key={g.id} style={{ borderBottom: '1px solid #f1f5f9', padding: '0.35rem 0' }}>
                    {editingGuest?.id === g.id ? (
                      <form
                        onSubmit={handleSaveGuestEdit}
                        noValidate
                        style={{
                          padding: '0.75rem',
                          background: '#f8fafc',
                          border: '1px solid #cbd5e1',
                          borderRadius: '10px',
                          marginTop: '0.25rem',
                        }}
                      >
                        <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#1e293b', marginBottom: '0.5rem' }}>
                          Corregir datos — DNI <code>{g.dni}</code> {g.is_titular ? '(Titular · ≥ 18 años)' : '(Acompañante)'}
                        </div>
                        <div className="form-grid">
                          <div className="form-field">
                            <label>Nombres *</label>
                            <input
                              type="text"
                              value={editingGuest.first_name}
                              onChange={(e) =>
                                setEditingGuest((prev) => ({ ...prev, first_name: e.target.value }))
                              }
                              required
                            />
                          </div>
                          <div className="form-field">
                            <label>Apellidos *</label>
                            <input
                              type="text"
                              value={editingGuest.last_name}
                              onChange={(e) =>
                                setEditingGuest((prev) => ({ ...prev, last_name: e.target.value }))
                              }
                              required
                            />
                          </div>
                          <div className="form-field">
                            <label>DNI (bloqueado)</label>
                            <input type="text" value={editingGuest.dni} readOnly />
                          </div>
                          <div className="form-field">
                            <label>
                              Fecha de Nacimiento *{' '}
                              {editGuestIsFuture && (
                                <span style={{ color: '#dc2626' }}>(Fecha futura inválida)</span>
                              )}
                              {editGuestIsInvalid && (
                                <span style={{ color: '#dc2626' }}>(Fecha inválida)</span>
                              )}
                              {editGuestAge !== null && (
                                <span style={{ color: editTitularMinorBlocked ? '#dc2626' : '#059669' }}>
                                  ({editGuestAge} {editGuestAge === 1 ? 'año' : 'años'})
                                </span>
                              )}
                            </label>
                            <input
                              type="date"
                              min="1900-01-01"
                              max={todayPeruIso}
                              value={editingGuest.birth_date}
                              onChange={(e) =>
                                setEditingGuest((prev) => ({ ...prev, birth_date: e.target.value }))
                              }
                              style={
                                editGuestIsFuture || editGuestIsInvalid || editTitularMinorBlocked
                                  ? { borderColor: '#dc2626', background: '#fef2f2' }
                                  : undefined
                              }
                              required
                            />
                          </div>
                        </div>

                        {editTitularMinorBlocked && (
                          <div className="alert-box alert-error" style={{ marginTop: '0.5rem', marginBottom: 0 }}>
                            <AlertTriangle size={15} />
                            <span>El huésped titular debe ser mayor de 18 años.</span>
                          </div>
                        )}

                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.65rem' }}>
                          <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            onClick={() => setEditingGuest(null)}
                          >
                            Cancelar
                          </button>
                          <button
                            type="submit"
                            className="btn btn-primary btn-sm"
                            disabled={
                              savingGuestEdit ||
                              editGuestIsFuture ||
                              editGuestIsInvalid ||
                              editTitularMinorBlocked
                            }
                          >
                            {savingGuestEdit ? 'Guardando...' : 'Guardar Cambios'}
                          </button>
                        </div>
                      </form>
                    ) : (
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '0.5rem',
                          fontSize: '0.84rem',
                          flexWrap: 'wrap',
                        }}
                      >
                        <span>
                          <strong>
                            {g.first_name} {g.last_name}
                          </strong>{' '}
                          {g.is_titular ? '(Titular)' : '(Acompañante)'}
                        </span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                          <span style={{ color: '#64748b' }}>
                            DNI: <code>{g.dni}</code> · Nac: {g.birth_date}
                          </span>
                          <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            style={{ padding: '0.2rem 0.5rem', fontSize: '0.75rem' }}
                            onClick={() => startEditGuest(g)}
                            title="Corregir nombres, apellidos o fecha de nacimiento"
                          >
                            <Edit2 size={12} /> Editar
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}

                {showAddGuest && detail.guests.length < detail.max_capacity && (
                  <form
                    onSubmit={handleAddCompanion}
                    noValidate
                    style={{
                      marginTop: '0.75rem',
                      padding: '0.85rem',
                      background: '#f8fafc',
                      border: '1px solid #e2e8f0',
                      borderRadius: '10px',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginBottom: '0.55rem',
                      }}
                    >
                      <strong style={{ fontSize: '0.82rem', color: '#1e293b' }}>
                        Nuevo Acompañante ({detail.guests.length + 1}/{detail.max_capacity})
                      </strong>
                      {newGuest.autocompleted && (
                        <span
                          style={{
                            fontSize: '0.74rem',
                            color: '#059669',
                            fontWeight: 600,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.25rem',
                          }}
                        >
                          <CheckCircle2 size={13} /> Cliente frecuente autocompletado
                        </span>
                      )}
                    </div>

                    <div className="form-grid">
                      <div className="form-field">
                        <label>DNI (8 dígitos) *</label>
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={8}
                          placeholder="Ej. 45678912"
                          value={newGuest.dni}
                          onChange={(e) => handleNewGuestDniChange(e.target.value)}
                          required
                        />
                      </div>

                      <div className="form-field">
                        <label>
                          Fecha de Nacimiento *{' '}
                          {newGuestIsFuture && (
                            <span style={{ color: '#dc2626' }}>(Fecha futura inválida)</span>
                          )}
                          {newGuestIsInvalid && (
                            <span style={{ color: '#dc2626' }}>(Fecha inválida)</span>
                          )}
                          {newGuestAge !== null && (
                            <span style={{ color: newGuestAge < 18 ? '#b45309' : '#059669' }}>
                              ({newGuestAge} {newGuestAge === 1 ? 'año' : 'años'})
                            </span>
                          )}
                        </label>
                        <input
                          type="date"
                          min="1900-01-01"
                          max={todayPeruIso}
                          value={newGuest.birth_date}
                          onChange={(e) =>
                            setNewGuest((prev) => ({ ...prev, birth_date: e.target.value }))
                          }
                          style={
                            newGuestIsFuture || newGuestIsInvalid
                              ? { borderColor: '#dc2626', background: '#fef2f2' }
                              : undefined
                          }
                          required
                        />
                      </div>

                      <div className="form-field">
                        <label>Nombres *</label>
                        <input
                          type="text"
                          placeholder="Nombres completos"
                          value={newGuest.first_name}
                          onChange={(e) =>
                            setNewGuest((prev) => ({ ...prev, first_name: e.target.value }))
                          }
                          required
                        />
                      </div>

                      <div className="form-field">
                        <label>Apellidos *</label>
                        <input
                          type="text"
                          placeholder="Apellidos completos"
                          value={newGuest.last_name}
                          onChange={(e) =>
                            setNewGuest((prev) => ({ ...prev, last_name: e.target.value }))
                          }
                          required
                        />
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'flex-end',
                        gap: '0.5rem',
                        marginTop: '0.7rem',
                      }}
                    >
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => {
                          setShowAddGuest(false);
                          setNewGuest(EMPTY_COMPANION);
                        }}
                      >
                        Cancelar
                      </button>
                      <button
                        type="submit"
                        className="btn btn-primary btn-sm"
                        disabled={addingGuest || newGuestIsFuture || newGuestIsInvalid}
                      >
                        <UserPlus size={14} /> {addingGuest ? 'Guardando...' : 'Guardar Acompañante'}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* HU-4.4: Upgrade de Por Horas a Estadía por Día */}
              {detail.modality === 'HORAS' && detail.upgrade_preview && (
                <div
                  className="card"
                  style={{
                    marginBottom: '1rem',
                    padding: '0.95rem',
                    background: '#fffbeb',
                    borderColor: '#fcd34d',
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: '0.9rem', color: '#92400e', marginBottom: '0.4rem' }}>
                    Conversión (Upgrade) a Estadía por Día
                  </div>
                  <div style={{ fontSize: '0.82rem', color: '#78350f', marginBottom: '0.7rem' }}>
                    Tarifa por día vigente: <strong>{formatMoney(detail.upgrade_preview.daily_rate)}</strong> ·
                    Ya abonado: <strong>{formatMoney(detail.upgrade_preview.already_paid)}</strong> ·
                    Saldo diferencial a cobrar:{' '}
                    <strong>{formatMoney(detail.upgrade_preview.differential_to_pay)}</strong>
                    <br />
                    Nueva hora límite (corte estándar):{' '}
                    <strong>{formatDateTimePeru(detail.upgrade_preview.new_expected_check_out_at)}</strong>
                  </div>

                  <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'flex-end', flexWrap: 'wrap' }}>
                    {detail.upgrade_preview.differential_to_pay > 0 && (
                      <div className="form-field" style={{ minWidth: '170px' }}>
                        <label>Método de pago diferencial</label>
                        <select
                          value={upgradeMethod}
                          onChange={(e) => setUpgradeMethod(e.target.value)}
                        >
                          <option value="EFECTIVO">Efectivo</option>
                          <option value="YAPE_PLIN">Yape / Plin</option>
                          <option value="TARJETA">Tarjeta</option>
                        </select>
                      </div>
                    )}
                    <button
                      type="button"
                      className="btn btn-warning"
                      disabled={busy || !activeShift}
                      onClick={handleUpgrade}
                    >
                      <ArrowUpRight size={16} /> Convertir a Estadía por Día
                    </button>
                  </div>
                </div>
              )}

              {/* HU-5.2 + HU-5.3: Resumen financiero y Check-out */}
              <div className="card" style={{ padding: '0.95rem' }}>
                <div style={{ fontWeight: 700, fontSize: '0.9rem', marginBottom: '0.6rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <Receipt size={16} /> Liquidación y Check-out
                </div>

                <div style={{ fontSize: '0.85rem', display: 'grid', gap: '0.35rem', marginBottom: '0.75rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>Monto Base de Estadía:</span>
                    <strong>{formatMoney(detail.base_amount)}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>Total Abonado hasta el momento:</span>
                    <strong style={{ color: '#059669' }}>{formatMoney(detail.amount_paid)}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>
                      Penalidad Hora Extra (tolerancia {settings?.tolerance_minutes ?? 15} min ·{' '}
                      {detail.penalty.extraHours}h extra × {formatMoney(detail.hourly_rate_snapshot)}):
                    </span>
                    <strong style={{ color: detail.penalty.overtimeAmount > 0 ? '#dc2626' : '#0f172a' }}>
                      {formatMoney(detail.penalty.overtimeAmount)}
                    </strong>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      paddingTop: '0.45rem',
                      borderTop: '1px solid #e2e8f0',
                      fontSize: '0.96rem',
                    }}
                  >
                    <strong>Total pendiente a cobrar en Check-out:</strong>
                    <strong style={{ color: detail.pending_total > 0 ? '#dc2626' : '#059669' }}>
                      {formatMoney(detail.pending_total)}
                    </strong>
                  </div>
                </div>

                {detail.pending_total > 0 && (
                  <div className="form-field" style={{ marginBottom: '0.85rem', maxWidth: '260px' }}>
                    <label>Método de pago para saldo/penalidad *</label>
                    <select
                      value={checkoutMethod}
                      onChange={(e) => setCheckoutMethod(e.target.value)}
                    >
                      <option value="">-- Seleccionar medio de pago --</option>
                      <option value="EFECTIVO">Efectivo</option>
                      <option value="YAPE_PLIN">Yape / Plin</option>
                      <option value="TARJETA">Tarjeta</option>
                    </select>
                  </div>
                )}

                {detail.payments?.length > 0 && (
                  <div style={{ fontSize: '0.76rem', color: '#64748b', marginTop: '0.4rem' }}>
                    Pagos registrados:{' '}
                    {detail.payments
                      .map(
                        (p) =>
                          `${p.concept} (${PAYMENT_METHOD_LABELS[p.method] || p.method}: ${formatMoney(
                            p.amount
                          )})`
                      )
                      .join(' · ')}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-outline" onClick={onClose}>
            Cerrar
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy || loading || !detail || !activeShift}
            onClick={handleCheckout}
          >
            <LogOut size={16} />{' '}
            {busy
              ? 'Procesando...'
              : detail?.pending_total > 0
              ? `Cobrar ${formatMoney(detail.pending_total)} y Ejecutar Check-out`
              : 'Ejecutar Check-out y Pasar a Limpieza'}
          </button>
        </div>
      </div>
    </div>
  );
}
