import React, { useEffect, useState } from 'react';
import { X, Lock, Unlock, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { apiFetch } from '../api/client.js';
import { formatDateTimePeru, formatMoney } from '../utils/formatters.js';

export default function CashShiftModal({ activeShift, onClose, onShiftChanged }) {
  const [shiftDetail, setShiftDetail] = useState(null);
  const [notes, setNotes] = useState('');
  const [closedReport, setClosedReport] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (activeShift) {
      apiFetch('/api/cash-shifts/current')
        .then((res) => setShiftDetail(res.shift))
        .catch(() => {});
    }
  }, [activeShift]);

  async function handleOpenShift(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch('/api/cash-shifts/open', {
        method: 'POST',
        body: { opening_notes: notes },
      });
      onShiftChanged(res.shift, 'Turno de caja abierto correctamente.');
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCloseShift(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch('/api/cash-shifts/close', {
        method: 'POST',
        body: { closing_notes: notes },
      });
      setClosedReport(res.shift);
      onShiftChanged(null, `Cierre de Caja #${res.shift.id} completado y bloqueado.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop">
      <div className="modal modal-sm">
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            {closedReport ? (
              <CheckCircle2 size={18} color="#059669" />
            ) : activeShift ? (
              <Lock size={18} color="#dc2626" />
            ) : (
              <Unlock size={18} color="#059669" />
            )}
            <h2>
              {closedReport
                ? `Reporte Final — Turno #${closedReport.id} (Solo Lectura)`
                : activeShift
                ? `Cierre de Caja — Turno #${activeShift.id}`
                : 'Apertura de Caja por Turno'}
            </h2>
          </div>
          <button type="button" className="btn btn-outline btn-sm" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        {closedReport ? (
          <>
            <div className="modal-body">
              <div className="alert-box alert-success">
                <CheckCircle2 size={18} />
                <span>
                  El turno fue cerrado el {formatDateTimePeru(closedReport.closed_at)}. Este reporte
                  queda bloqueado en modo solo lectura para cuadre antifraude.
                </span>
              </div>

              <div className="card" style={{ padding: '0.9rem' }}>
                <div className="ticket-row">
                  <span>Efectivo:</span>
                  <strong>{formatMoney(closedReport.total_efectivo)}</strong>
                </div>
                <div className="ticket-row">
                  <span>Yape / Plin:</span>
                  <strong>{formatMoney(closedReport.total_yape_plin)}</strong>
                </div>
                <div className="ticket-row">
                  <span>Tarjetas:</span>
                  <strong>{formatMoney(closedReport.total_tarjeta)}</strong>
                </div>
                <div className="ticket-divider" />
                <div className="ticket-row" style={{ fontSize: '1.05rem', fontWeight: 800 }}>
                  <span>TOTAL RECAUDADO:</span>
                  <span>{formatMoney(closedReport.total_general)}</span>
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-primary" onClick={onClose}>
                Entendido
              </button>
            </div>
          </>
        ) : activeShift ? (
          <form onSubmit={handleCloseShift}>
            <div className="modal-body">
              {error && (
                <div className="alert-box alert-error">
                  <AlertTriangle size={16} />
                  <span>{error}</span>
                </div>
              )}

              <p style={{ fontSize: '0.84rem', color: '#475569', marginBottom: '0.85rem' }}>
                Apertura: <strong>{formatDateTimePeru(activeShift.opened_at)}</strong>. Al ejecutar
                el cierre, el reporte quedará bloqueado en modo solo lectura.
              </p>

              {shiftDetail && (
                <div className="card" style={{ padding: '0.9rem', marginBottom: '0.9rem', background: '#f8fafc' }}>
                  <div className="ticket-row">
                    <span>Efectivo:</span>
                    <strong>{formatMoney(shiftDetail.total_efectivo)}</strong>
                  </div>
                  <div className="ticket-row">
                    <span>Yape / Plin:</span>
                    <strong>{formatMoney(shiftDetail.total_yape_plin)}</strong>
                  </div>
                  <div className="ticket-row">
                    <span>Tarjetas:</span>
                    <strong>{formatMoney(shiftDetail.total_tarjeta)}</strong>
                  </div>
                  <div className="ticket-divider" />
                  <div className="ticket-row" style={{ fontSize: '1rem', fontWeight: 800 }}>
                    <span>Total del Turno ({shiftDetail.payments_count || 0} cobros):</span>
                    <span>{formatMoney(shiftDetail.total_general)}</span>
                  </div>
                </div>
              )}

              <div className="form-field">
                <label>Observaciones de cierre (opcional)</label>
                <textarea
                  rows={2}
                  placeholder="Ej. Cuadre exacto entregado a administración"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>
            </div>

            <div className="modal-footer">
              <button type="button" className="btn btn-outline" onClick={onClose}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-danger" disabled={busy}>
                <Lock size={15} /> {busy ? 'Cerrando...' : 'Confirmar Cierre de Caja'}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleOpenShift}>
            <div className="modal-body">
              {error && (
                <div className="alert-box alert-error">
                  <AlertTriangle size={16} />
                  <span>{error}</span>
                </div>
              )}
              <p style={{ fontSize: '0.86rem', color: '#475569', marginBottom: '0.9rem' }}>
                Para registrar Check-in, upgrades o cobros de Check-out debe tener un turno de caja
                abierto a su nombre.
              </p>
              <div className="form-field">
                <label>Nota de apertura (opcional)</label>
                <input
                  type="text"
                  placeholder="Ej. Turno Mañana — Fondo inicial conforme"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-outline" onClick={onClose}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-success" disabled={busy}>
                <Unlock size={15} /> {busy ? 'Abriendo...' : 'Abrir Turno de Caja'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
