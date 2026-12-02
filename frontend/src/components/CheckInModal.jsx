import React, { useRef, useState } from 'react';
import { X, UserPlus, Trash2, AlertTriangle, CheckCircle2, ShieldAlert } from 'lucide-react';
import { apiFetch } from '../api/client.js';
import {
  formatMoney,
  getPeruTodayISO,
  validateBirthDateClient,
} from '../utils/formatters.js';

function createEmptyGuest() {
  return { dni: '', first_name: '', last_name: '', birth_date: '', autocompleted: false };
}

export default function CheckInModal({
  room,
  activeShift,
  serverNowMs,
  onClose,
  onSuccess,
  onNeedOpenShift,
}) {
  const [modality, setModality] = useState('HORAS');
  const [quantity, setQuantity] = useState('3');
  const [paymentMethod, setPaymentMethod] = useState('EFECTIVO');
  const [guests, setGuests] = useState([createEmptyGuest()]);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  const maxCapacity = room.max_capacity;
  const parsedQty = Number(quantity);
  const unitRate = modality === 'HORAS' ? room.hourly_rate : modality === 'DIAS' ? room.daily_rate : 0;
  const subtotal = Number.isFinite(parsedQty) && parsedQty > 0 ? parsedQty * Number(unitRate) : 0;

  async function handleDniChange(index, rawValue) {
    const clean = rawValue.replace(/\D/g, '').slice(0, 8);
    setGuests((prev) =>
      prev.map((g, i) => (i === index ? { ...g, dni: clean, autocompleted: false } : g))
    );

    // HU-3.4: Autocompletado automático al completar 8 dígitos
    if (clean.length === 8) {
      try {
        const res = await apiFetch(`/api/guests/by-dni/${clean}`);
        if (res.found && res.guest) {
          setGuests((prev) =>
            prev.map((g, i) =>
              i === index && g.dni === clean
                ? {
                    ...g,
                    first_name: res.guest.first_name,
                    last_name: res.guest.last_name,
                    birth_date: res.guest.birth_date,
                    autocompleted: true,
                  }
                : g
            )
          );
        }
      } catch {
        // Silencioso si no hay coincidencia o error transitorio
      }
    }
  }

  function updateGuestField(index, field, value) {
    setGuests((prev) => prev.map((g, i) => (i === index ? { ...g, [field]: value } : g)));
  }

  function addGuestSlot() {
    if (guests.length >= maxCapacity) return;
    setGuests((prev) => [...prev, createEmptyGuest()]);
  }

  function removeGuestSlot(index) {
    if (index === 0) return;
    setGuests((prev) => prev.filter((_, i) => i !== index));
  }

  const todayPeruIso = getPeruTodayISO(serverNowMs);
  const allowsMinorCompanion = ['Matrimonial', 'Doble', 'Triple'].includes(room.category);

  const guestEvaluations = guests.map((g) => validateBirthDateClient(g.birth_date, serverNowMs));
  const titularEval = guestEvaluations[0];
  const hasInvalidBirthDate = guests.some(
    (g, i) => g.birth_date && !guestEvaluations[i].valid
  );
  const titularIsMinor = titularEval?.valid && titularEval.age < 18;
  const hasBlockedMinor =
    titularIsMinor ||
    (!allowsMinorCompanion &&
      guestEvaluations.some((ev, i) => i > 0 && ev.valid && ev.age < 18));

  async function handleSubmit(e) {
    e.preventDefault();
    if (submittingRef.current) return;
    setError('');

    if (!activeShift) {
      setError('Debe abrir caja antes de registrar ingresos.');
      return;
    }

    if (!modality || !['HORAS', 'DIAS'].includes(modality)) {
      setError('Debe seleccionar una modalidad válida (Por Horas o Por Días).');
      return;
    }

    const qtyNum = Number(quantity);
    if (!Number.isInteger(qtyNum) || qtyNum <= 0) {
      setError('La cantidad de horas o días debe ser un entero mayor a cero.');
      return;
    }

    if (guests.length > maxCapacity) {
      setError(`Error de incongruencia habitacional: máximo ${maxCapacity} ocupante(s).`);
      return;
    }

    const dnis = new Set();
    for (let i = 0; i < guests.length; i += 1) {
      const g = guests[i];
      const label = i === 0 ? 'titular' : `acompañante #${i}`;
      if (!/^\d{8}$/.test(g.dni)) {
        setError('El DNI debe tener exactamente 8 dígitos numéricos.');
        return;
      }
      if (dnis.has(g.dni)) {
        setError('No se puede registrar el mismo DNI dos veces en la misma habitación.');
        return;
      }
      dnis.add(g.dni);

      if (!g.first_name.trim() || !g.last_name.trim() || !g.birth_date) {
        setError(`Complete nombres, apellidos y fecha de nacimiento del ${label}.`);
        return;
      }

      const ev = validateBirthDateClient(g.birth_date, serverNowMs);
      if (!ev.valid) {
        setError(
          ev.isFuture
            ? `La fecha de nacimiento del ${label} no puede ser futura.`
            : `La fecha de nacimiento del ${label} es inválida.`
        );
        return;
      }

      if (i === 0 && ev.age < 18) {
        setError(
          `No se permite el ingreso a menores de 18 años sin un adulto titular responsable (titular: ${ev.age} años según fecha del servidor).`
        );
        return;
      }
      if (i > 0 && ev.age < 18 && !allowsMinorCompanion) {
        setError(
          `No se permite el ingreso a menores de 18 años en habitación ${room.category}.`
        );
        return;
      }
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const res = await apiFetch('/api/stays/checkin', {
        method: 'POST',
        body: {
          room_id: room.id,
          modality,
          quantity: qtyNum,
          payment_method: paymentMethod,
          guests: guests.map(({ dni, first_name, last_name, birth_date }) => ({
            dni,
            first_name: first_name.trim(),
            last_name: last_name.trim(),
            birth_date,
          })),
        },
      });
      onSuccess(res.stay);
    } catch (err) {
      setError(err.message);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="modal-backdrop">
      <div className="modal">
        <div className="modal-header">
          <div>
            <h2>
              Check-in — Habitación {room.room_number} ({room.category})
            </h2>
            <div style={{ fontSize: '0.8rem', color: '#64748b' }}>
              Piso {room.floor} · Candado de capacidad estricta: máximo {maxCapacity} persona(s)
            </div>
          </div>
          <button type="button" className="btn btn-outline btn-sm" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', flex: 1 }}>
          <div className="modal-body">
            {!activeShift && (
              <div className="alert-box alert-error" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                  <ShieldAlert size={18} />
                  <span>
                    <strong>Caja cerrada:</strong> Debe abrir caja antes de registrar ingresos.
                  </span>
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
                <AlertTriangle size={18} style={{ flexShrink: 0 }} />
                <span>{error}</span>
              </div>
            )}

            {/* Modalidad y Cobro Inicial (HU-4.1) */}
            <div style={{ marginBottom: '1.1rem' }}>
              <h3 style={{ fontSize: '0.9rem', marginBottom: '0.6rem', color: '#1e293b' }}>
                1. Modalidad de Estadía y Pago Inicial
              </h3>
              <div className="form-grid-3">
                <div className="form-field">
                  <label>Modalidad *</label>
                  <select
                    value={modality}
                    onChange={(e) => {
                      const next = e.target.value;
                      setModality(next);
                      if (next === 'HORAS') setQuantity('3');
                      else if (next === 'DIAS') setQuantity('1');
                    }}
                  >
                    <option value="">-- Seleccionar modalidad --</option>
                    <option value="HORAS">Por Horas ({formatMoney(room.hourly_rate)}/h)</option>
                    <option value="DIAS">Por Días ({formatMoney(room.daily_rate)}/día)</option>
                  </select>
                </div>

                <div className="form-field">
                  <label>{modality === 'DIAS' ? 'Cantidad de Días *' : 'Cantidad de Horas *'}</label>
                  <input
                    type="number"
                    min="1"
                    max={modality === 'DIAS' ? 60 : 24}
                    step="1"
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    required
                  />
                </div>

                <div className="form-field">
                  <label>Método de Pago Inicial *</label>
                  <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
                    <option value="EFECTIVO">Efectivo</option>
                    <option value="YAPE_PLIN">Yape / Plin</option>
                    <option value="TARJETA">Tarjeta</option>
                  </select>
                </div>
              </div>

              <div
                style={{
                  marginTop: '0.75rem',
                  padding: '0.75rem 1rem',
                  background: '#eff6ff',
                  border: '1px solid #bfdbfe',
                  borderRadius: '10px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <span style={{ fontSize: '0.86rem', color: '#1e3a8a' }}>
                  Subtotal a cobrar ({quantity} {modality === 'HORAS' ? 'hora(s)' : 'día(s)'} ×{' '}
                  {formatMoney(unitRate)}):
                </span>
                <strong style={{ fontSize: '1.2rem', color: '#1e40af' }}>{formatMoney(subtotal)}</strong>
              </div>
            </div>

            {/* Registro de Huéspedes con Candado de Capacidad (HU-3.1, HU-3.2, HU-3.3, HU-3.4) */}
            <div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: '0.6rem',
                }}
              >
                <h3 style={{ fontSize: '0.9rem', color: '#1e293b' }}>
                  2. Huéspedes ({guests.length} / {maxCapacity} permitido
                  {maxCapacity > 1 ? 's' : ''})
                </h3>
                {guests.length < maxCapacity ? (
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={addGuestSlot}
                  >
                    <UserPlus size={14} /> Agregar Acompañante
                  </button>
                ) : (
                  <span style={{ fontSize: '0.76rem', color: '#64748b', fontWeight: 600 }}>
                    Aforo máximo alcanzado ({room.category}: {maxCapacity})
                  </span>
                )}
              </div>

              {guests.map((guest, idx) => {
                const ev = guestEvaluations[idx];
                const age = ev.valid ? ev.age : null;
                const isFutureDate = Boolean(guest.birth_date) && ev.isFuture;
                const isInvalidDate = Boolean(guest.birth_date) && !ev.valid && !ev.isFuture;
                const isMinor = age !== null && age < 18;
                const isMinorBlocked = isMinor && (idx === 0 || !allowsMinorCompanion);
                const isMinorAccompaniedAllowed = isMinor && idx > 0 && allowsMinorCompanion;
                return (
                  <div className="guest-slot" key={idx}>
                    <div className="guest-slot-header">
                      <strong style={{ fontSize: '0.84rem' }}>
                        {idx === 0
                          ? 'Huésped Titular (Obligatorio · Mayor de 18 años)'
                          : `Acompañante #${idx}`}
                      </strong>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        {guest.autocompleted && (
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
                        {idx > 0 && (
                          <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            onClick={() => removeGuestSlot(idx)}
                            style={{ color: '#dc2626', borderColor: '#fecaca' }}
                          >
                            <Trash2 size={13} /> Quitar
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="form-grid">
                      <div className="form-field">
                        <label>DNI (8 dígitos exactos) *</label>
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={8}
                          placeholder="Ej. 72345678"
                          value={guest.dni}
                          onChange={(e) => handleDniChange(idx, e.target.value)}
                          required
                        />
                      </div>

                      <div className="form-field">
                        <label>
                          Fecha de Nacimiento *{' '}
                          {isFutureDate && (
                            <span style={{ color: '#dc2626' }}>(Fecha futura inválida)</span>
                          )}
                          {isInvalidDate && (
                            <span style={{ color: '#dc2626' }}>(Fecha inválida)</span>
                          )}
                          {age !== null && (
                            <span
                              style={{
                                color: isMinorBlocked
                                  ? '#dc2626'
                                  : isMinorAccompaniedAllowed
                                  ? '#b45309'
                                  : '#059669',
                              }}
                            >
                              ({age} {age === 1 ? 'año' : 'años'})
                            </span>
                          )}
                        </label>
                        <input
                          type="date"
                          min="1900-01-01"
                          max={todayPeruIso}
                          value={guest.birth_date}
                          onChange={(e) => updateGuestField(idx, 'birth_date', e.target.value)}
                          style={
                            isFutureDate || isInvalidDate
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
                          value={guest.first_name}
                          onChange={(e) => updateGuestField(idx, 'first_name', e.target.value)}
                          required
                        />
                      </div>

                      <div className="form-field">
                        <label>Apellidos *</label>
                        <input
                          type="text"
                          placeholder="Apellidos completos"
                          value={guest.last_name}
                          onChange={(e) => updateGuestField(idx, 'last_name', e.target.value)}
                          required
                        />
                      </div>
                    </div>

                    {(isFutureDate || isInvalidDate) && (
                      <div className="alert-box alert-error" style={{ marginTop: '0.65rem', marginBottom: 0 }}>
                        <AlertTriangle size={16} />
                        <span>
                          <strong>Fecha inválida:</strong>{' '}
                          {isFutureDate
                            ? 'La fecha de nacimiento no puede ser posterior a la fecha actual del servidor.'
                            : 'Ingrese una fecha de nacimiento válida (desde 1900 hasta hoy).'}
                        </span>
                      </div>
                    )}

                    {isMinorBlocked && (
                      <div className="alert-box alert-error" style={{ marginTop: '0.65rem', marginBottom: 0 }}>
                        <AlertTriangle size={16} />
                        <span>
                          <strong>Bloqueo de mayoría de edad:</strong> El huésped titular debe ser mayor de 18 años ({age}{' '}
                          {age === 1 ? 'año' : 'años'} detectado{age === 1 ? '' : 's'}). No se permite el ingreso a menores sin un adulto titular responsable.
                        </span>
                      </div>
                    )}

                    {isMinorAccompaniedAllowed && (
                      <div className="alert-box alert-warning" style={{ marginTop: '0.65rem', marginBottom: 0 }}>
                        <CheckCircle2 size={16} />
                        <span>
                          <strong>Acompañante menor de edad ({age} {age === 1 ? 'año' : 'años'}):</strong>{' '}
                          Permitido en habitación {room.category} bajo responsabilidad del huésped titular mayor de edad.
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}

              <div style={{ fontSize: '0.76rem', color: '#64748b' }}>
                Tip de prueba (clientes frecuentes precargados): DNI <code>72345678</code>,{' '}
                <code>45678912</code> o <code>70112233</code>.
              </div>
            </div>
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-outline" onClick={onClose}>
              Cancelar
            </button>
            <button
              type="submit"
              className="btn btn-success"
              disabled={submitting || !activeShift || hasBlockedMinor || hasInvalidBirthDate}
            >
              {submitting ? 'Registrando...' : `Confirmar Check-in (${formatMoney(subtotal)})`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
