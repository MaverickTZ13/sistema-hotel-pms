import React, { useEffect, useState } from 'react';
import {
  X,
  ArrowUpRight,
  LogOut,
  Clock,
  AlertTriangle,
  Users,
  Receipt,
  ShieldAlert,
} from 'lucide-react';
import { apiFetch } from '../api/client.js';
import {
  formatDateTimePeru,
  formatDurationHHMMSS,
  formatMoney,
  PAYMENT_METHOD_LABELS,
} from '../utils/formatters.js';

export default function StayDetailModal({
  room,
  activeShift,
  serverNowMs,
  onClose,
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

              {/* Huéspedes registrados */}
              <div className="card" style={{ marginBottom: '1rem', padding: '0.9rem' }}>
                <div style={{ fontWeight: 700, fontSize: '0.86rem', marginBottom: '0.5rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <Users size={15} /> Huéspedes Registrados ({detail.guests.length}/{detail.max_capacity})
                </div>
                {detail.guests.map((g) => (
                  <div
                    key={g.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: '0.84rem',
                      padding: '0.3rem 0',
                      borderBottom: '1px solid #f1f5f9',
                    }}
                  >
                    <span>
                      <strong>
                        {g.first_name} {g.last_name}
                      </strong>{' '}
                      {g.is_titular ? '(Titular)' : '(Acompañante)'}
                    </span>
                    <span style={{ color: '#64748b' }}>
                      DNI: <code>{g.dni}</code> · Nac: {g.birth_date}
                    </span>
                  </div>
                ))}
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
