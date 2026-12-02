import React, { useEffect, useState } from 'react';
import { Wallet, Lock, Unlock, Eye, X, BarChart3 } from 'lucide-react';
import { apiFetch } from '../api/client.js';
import { formatDateTimePeru, formatMoney, PAYMENT_METHOD_LABELS } from '../utils/formatters.js';

const PERIOD_OPTIONS = [
  { key: 'today', label: 'Hoy' },
  { key: 'week', label: 'Últimos 7 días' },
  { key: 'month', label: 'Este mes' },
  { key: 'all', label: 'Todo' },
];

export default function CashShiftsPage({ activeShift, onOpenShiftModal, notify }) {
  const [shifts, setShifts] = useState([]);
  const [currentDetail, setCurrentDetail] = useState(null);
  const [selectedReport, setSelectedReport] = useState(null);
  const [period, setPeriod] = useState('today');
  const [balance, setBalance] = useState(null);

  async function loadShifts() {
    try {
      const [listRes, curRes] = await Promise.all([
        apiFetch('/api/cash-shifts'),
        apiFetch('/api/cash-shifts/current'),
      ]);
      setShifts(listRes.shifts);
      setCurrentDetail(curRes.shift);
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function loadBalance(selectedPeriod) {
    try {
      const res = await apiFetch(`/api/cash-shifts/balance?period=${selectedPeriod}`);
      setBalance(res.balance);
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  useEffect(() => {
    loadShifts();
  }, [activeShift?.id]);

  useEffect(() => {
    loadBalance(period);
  }, [period, activeShift?.id]);

  async function openReport(shiftId) {
    try {
      const res = await apiFetch(`/api/cash-shifts/${shiftId}`);
      setSelectedReport(res.shift);
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  const totalBalance = Number(balance?.total_general || 0);
  const pctEfectivo = totalBalance > 0 ? Math.round((balance.total_efectivo / totalBalance) * 100) : 0;
  const pctYape = totalBalance > 0 ? Math.round((balance.total_yape_plin / totalBalance) * 100) : 0;
  const pctTarjeta = totalBalance > 0 ? Math.max(0, 100 - pctEfectivo - pctYape) : 0;

  return (
    <div style={{ display: 'grid', gap: '1.25rem' }}>
      {/* Balance Consolidado de Ingresos (solo visualización) */}
      <div className="card">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.85rem',
            marginBottom: '1rem',
          }}
        >
          <div>
            <h1 style={{ fontSize: '1.25rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <BarChart3 size={22} color="#1e40af" /> Balance de Ingresos
            </h1>
            <p style={{ fontSize: '0.84rem', color: '#64748b' }}>
              {balance?.scope === 'ALL'
                ? 'Resumen consolidado de todos los ingresos registrados en el hotel.'
                : 'Resumen consolidado de los ingresos registrados en tus turnos.'}
            </p>
          </div>

          <div className="filter-bar">
            {PERIOD_OPTIONS.map((opt) => (
              <button
                key={opt.key}
                type="button"
                className={`filter-btn ${period === opt.key ? 'active' : ''}`}
                onClick={() => setPeriod(opt.key)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="kpi-grid" style={{ marginBottom: '0.9rem' }}>
          <div className="kpi-card">
            <div className="kpi-label">Efectivo ({pctEfectivo}%)</div>
            <div className="kpi-value" style={{ color: '#059669' }}>
              {formatMoney(balance?.total_efectivo)}
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Yape / Plin ({pctYape}%)</div>
            <div className="kpi-value" style={{ color: '#7c3aed' }}>
              {formatMoney(balance?.total_yape_plin)}
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Tarjeta ({pctTarjeta}%)</div>
            <div className="kpi-value" style={{ color: '#2563eb' }}>
              {formatMoney(balance?.total_tarjeta)}
            </div>
          </div>
          <div className="kpi-card" style={{ background: '#0f172a', color: '#fff' }}>
            <div className="kpi-label" style={{ color: '#94a3b8' }}>
              Balance Total ({balance?.stays_count || 0} estadías · {balance?.payments_count || 0} cobros)
            </div>
            <div className="kpi-value">{formatMoney(balance?.total_general)}</div>
          </div>
        </div>

        {totalBalance > 0 && (
          <div style={{ marginBottom: '0.85rem' }}>
            <div
              style={{
                display: 'flex',
                height: '10px',
                borderRadius: '999px',
                overflow: 'hidden',
                background: '#e2e8f0',
              }}
            >
              {pctEfectivo > 0 && <div style={{ width: `${pctEfectivo}%`, background: '#059669' }} />}
              {pctYape > 0 && <div style={{ width: `${pctYape}%`, background: '#7c3aed' }} />}
              {pctTarjeta > 0 && <div style={{ width: `${pctTarjeta}%`, background: '#2563eb' }} />}
            </div>
          </div>
        )}

        <div
          style={{
            display: 'flex',
            gap: '1rem',
            flexWrap: 'wrap',
            fontSize: '0.82rem',
            color: '#475569',
            paddingTop: '0.5rem',
            borderTop: '1px solid #f1f5f9',
          }}
        >
          <span>
            Check-in: <strong>{formatMoney(balance?.by_concept?.CHECK_IN)}</strong>
          </span>
          <span>
            Upgrades a Día: <strong>{formatMoney(balance?.by_concept?.UPGRADE_DIA)}</strong>
          </span>
          <span>
            Horas Extra: <strong>{formatMoney(balance?.by_concept?.HORA_EXTRA)}</strong>
          </span>
          <span>
            Saldos Check-out: <strong>{formatMoney(balance?.by_concept?.CHECK_OUT_SALDO)}</strong>
          </span>
        </div>
      </div>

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
            <h2 style={{ fontSize: '1.1rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Wallet size={20} color="#1e40af" /> Control de Turnos y Caja (RF-1.3)
            </h2>
            <p style={{ fontSize: '0.84rem', color: '#64748b' }}>
              Cuadre exacto por Efectivo, Yape/Plin y Tarjetas. Los reportes cerrados quedan
              bloqueados en modo solo lectura.
            </p>
          </div>

          <button
            type="button"
            className={`btn ${activeShift ? 'btn-danger' : 'btn-success'}`}
            onClick={onOpenShiftModal}
          >
            {activeShift ? <Lock size={16} /> : <Unlock size={16} />}
            {activeShift ? `Cerrar Caja (Turno #${activeShift.id})` : 'Abrir Nuevo Turno de Caja'}
          </button>
        </div>

        {currentDetail ? (
          <div className="kpi-grid" style={{ marginBottom: 0 }}>
            <div className="kpi-card">
              <div className="kpi-label">Efectivo (Turno Actual)</div>
              <div className="kpi-value" style={{ color: '#059669' }}>
                {formatMoney(currentDetail.total_efectivo)}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Yape / Plin (Turno Actual)</div>
              <div className="kpi-value" style={{ color: '#7c3aed' }}>
                {formatMoney(currentDetail.total_yape_plin)}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Tarjetas (Turno Actual)</div>
              <div className="kpi-value" style={{ color: '#2563eb' }}>
                {formatMoney(currentDetail.total_tarjeta)}
              </div>
            </div>
            <div className="kpi-card" style={{ background: '#0f172a', color: '#fff' }}>
              <div className="kpi-label" style={{ color: '#94a3b8' }}>
                Total Recaudado ({currentDetail.payments_count || 0} pagos)
              </div>
              <div className="kpi-value">{formatMoney(currentDetail.total_general)}</div>
            </div>
          </div>
        ) : (
          <div className="alert-box alert-warning" style={{ marginBottom: 0 }}>
            Actualmente no tienes un turno de caja abierto. Haz clic en{' '}
            <strong>Abrir Nuevo Turno de Caja</strong> para empezar a operar.
          </div>
        )}
      </div>

      {/* Historial de turnos */}
      <div className="card">
        <h2 style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: '0.9rem' }}>
          Historial de Turnos de Caja
        </h2>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Turno</th>
                <th>Responsable</th>
                <th>Apertura</th>
                <th>Cierre</th>
                <th>Estado</th>
                <th>Efectivo</th>
                <th>Yape/Plin</th>
                <th>Tarjeta</th>
                <th>Total</th>
                <th>Detalle</th>
              </tr>
            </thead>
            <tbody>
              {shifts.length === 0 ? (
                <tr>
                  <td colSpan={10} style={{ textAlign: 'center', color: '#64748b', padding: '1.5rem' }}>
                    Aún no existen turnos registrados.
                  </td>
                </tr>
              ) : (
                shifts.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <strong>#{s.id}</strong>
                    </td>
                    <td>{s.full_name}</td>
                    <td>{formatDateTimePeru(s.opened_at)}</td>
                    <td>{formatDateTimePeru(s.closed_at)}</td>
                    <td>
                      <span
                        className={`status-chip ${
                          s.status === 'OPEN' ? 'chip-disponible' : 'chip-en-limpieza'
                        }`}
                      >
                        {s.status === 'OPEN' ? 'ABIERTO' : 'CERRADO (SOLO LECTURA)'}
                      </span>
                    </td>
                    <td>{formatMoney(s.total_efectivo)}</td>
                    <td>{formatMoney(s.total_yape_plin)}</td>
                    <td>{formatMoney(s.total_tarjeta)}</td>
                    <td>
                      <strong>{formatMoney(s.total_general)}</strong>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => openReport(s.id)}
                      >
                        <Eye size={13} /> Ver
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal Detalle de Reporte de Turno (Solo lectura) */}
      {selectedReport && (
        <div className="modal-backdrop">
          <div className="modal">
            <div className="modal-header">
              <div>
                <h2>
                  Reporte de Caja — Turno #{selectedReport.id} ({selectedReport.full_name})
                </h2>
                <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
                  Estado: {selectedReport.status === 'CLOSED' ? 'Bloqueado (Solo lectura)' : 'Abierto'}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => setSelectedReport(null)}
              >
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">
              <div className="kpi-grid">
                <div className="kpi-card">
                  <div className="kpi-label">Efectivo</div>
                  <div className="kpi-value">{formatMoney(selectedReport.total_efectivo)}</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Yape / Plin</div>
                  <div className="kpi-value">{formatMoney(selectedReport.total_yape_plin)}</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Tarjeta</div>
                  <div className="kpi-value">{formatMoney(selectedReport.total_tarjeta)}</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Total General</div>
                  <div className="kpi-value">{formatMoney(selectedReport.total_general)}</div>
                </div>
              </div>

              <h3 style={{ fontSize: '0.9rem', marginBottom: '0.5rem' }}>
                Movimientos de Ingreso del Turno ({selectedReport.payments?.length || 0})
              </h3>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Fecha y Hora</th>
                      <th>Hab.</th>
                      <th>Concepto</th>
                      <th>Medio de Pago</th>
                      <th>Monto</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedReport.payments?.length ? (
                      selectedReport.payments.map((p) => (
                        <tr key={p.id}>
                          <td>{formatDateTimePeru(p.created_at)}</td>
                          <td>Hab. {p.room_number}</td>
                          <td>{p.concept}</td>
                          <td>{PAYMENT_METHOD_LABELS[p.method] || p.method}</td>
                          <td>
                            <strong>{formatMoney(p.amount)}</strong>
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={5} style={{ textAlign: 'center', color: '#64748b' }}>
                          Sin cobros registrados en este turno.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setSelectedReport(null)}
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
