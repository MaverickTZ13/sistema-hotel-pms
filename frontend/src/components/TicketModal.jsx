import React from 'react';
import { Printer, X, CheckCircle2 } from 'lucide-react';
import { formatDateTimePeru, formatMoney, PAYMENT_METHOD_LABELS } from '../utils/formatters.js';

export default function TicketModal({ ticket, onClose }) {
  if (!ticket) return null;

  return (
    <div className="modal-backdrop">
      <div className="modal modal-sm">
        <div className="modal-header no-print">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <CheckCircle2 size={20} color="#059669" />
            <h2>Comprobante de Check-out</h2>
          </div>
          <button type="button" className="btn btn-outline btn-sm" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <div className="ticket-paper printable-ticket-area">
            <div style={{ textAlign: 'center', marginBottom: '0.6rem' }}>
              <div style={{ fontWeight: 800, fontSize: '1rem' }}>{ticket.hotel_name}</div>
              <div style={{ fontSize: '0.78rem' }}>BOLETA / TICKET DE HOSPEDAJE</div>
              <div style={{ fontWeight: 700 }}>{ticket.ticket_number}</div>
            </div>

            <div className="ticket-divider" />

            <div className="ticket-row">
              <span>Emisión:</span>
              <span>{formatDateTimePeru(ticket.issued_at)}</span>
            </div>
            <div className="ticket-row">
              <span>Atendido por:</span>
              <span>{ticket.cashier_name}</span>
            </div>
            <div className="ticket-row">
              <span>Habitación:</span>
              <strong>
                Hab. {ticket.room_number} ({ticket.room_category})
              </strong>
            </div>
            <div className="ticket-row">
              <span>Titular:</span>
              <span>{ticket.titular?.full_name || '—'}</span>
            </div>
            <div className="ticket-row">
              <span>DNI Titular:</span>
              <span>{ticket.titular?.dni || '—'}</span>
            </div>
            <div className="ticket-row">
              <span>Ocupantes:</span>
              <span>{ticket.guests_count} persona(s)</span>
            </div>

            <div className="ticket-divider" />

            <div className="ticket-row">
              <span>Modalidad:</span>
              <span>
                {ticket.modality === 'HORAS'
                  ? `Por Horas (${ticket.quantity}h)`
                  : `Por Días (${ticket.quantity}d)`}
                {ticket.upgraded_from_hours ? ' (Upgrade)' : ''}
              </span>
            </div>
            <div className="ticket-row">
              <span>Ingreso:</span>
              <span>{formatDateTimePeru(ticket.check_in_at)}</span>
            </div>
            <div className="ticket-row">
              <span>Salida real:</span>
              <span>{formatDateTimePeru(ticket.actual_check_out_at)}</span>
            </div>

            <div className="ticket-divider" />

            <div className="ticket-row">
              <span>Monto Base Estadía:</span>
              <strong>{formatMoney(ticket.base_amount)}</strong>
            </div>
            <div className="ticket-row">
              <span>Recargo Hora Extra ({ticket.extra_hours}h):</span>
              <strong>{formatMoney(ticket.overtime_amount)}</strong>
            </div>

            <div className="ticket-divider" />

            <div className="ticket-row" style={{ fontSize: '1rem', fontWeight: 800 }}>
              <span>TOTAL PAGADO:</span>
              <span>{formatMoney(ticket.total_paid)}</span>
            </div>

            {ticket.payments?.length > 0 && (
              <>
                <div className="ticket-divider" />
                <div style={{ fontSize: '0.75rem', fontWeight: 700, marginBottom: '0.25rem' }}>
                  DETALLE DE PAGOS:
                </div>
                {ticket.payments.map((p) => (
                  <div className="ticket-row" key={p.id} style={{ fontSize: '0.76rem' }}>
                    <span>
                      {p.concept} ({PAYMENT_METHOD_LABELS[p.method] || p.method})
                    </span>
                    <span>{formatMoney(p.amount)}</span>
                  </div>
                ))}
              </>
            )}

            <div className="ticket-divider" />
            <div style={{ textAlign: 'center', fontSize: '0.75rem' }}>
              Gracias por su preferencia.
              <br />
              Habitación {ticket.room_number} transferida a En Limpieza.
            </div>
          </div>
        </div>

        <div className="modal-footer no-print">
          <button type="button" className="btn btn-outline" onClick={onClose}>
            Cerrar
          </button>
          <button type="button" className="btn btn-primary" onClick={() => window.print()}>
            <Printer size={16} /> Imprimir Boleta / Ticket
          </button>
        </div>
      </div>
    </div>
  );
}
