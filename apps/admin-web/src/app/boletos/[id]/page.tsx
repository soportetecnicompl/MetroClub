'use client';

import QRCode from 'qrcode';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { loadN1co, type Element as N1coElement, type N1coClient } from '@n1co/elements';
import { apiFetch, ApiError } from '@/lib/api';
import { FORMAT_LABEL, money, showtimeLabel, viewOrder, type BuyerOrder } from '@/lib/online';

/** Solo para desarrollo local con scripts/n1co-mock.ts (nunca definida en producción). */
const MOCK_URL = process.env.NEXT_PUBLIC_N1CO_MOCK_URL ?? '';

function TicketQr({ value }: { value: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (ref.current) QRCode.toCanvas(ref.current, value, { width: 180, margin: 1 }).catch(() => undefined);
  }, [value]);
  return <canvas ref={ref} />;
}

const STATUS_TEXT: Record<BuyerOrder['status'], string> = {
  PENDING_PAYMENT: 'Pendiente de pago',
  PAID: 'Pagada',
  EXPIRED: 'Vencida',
  CANCELLED: 'Cancelada',
  REFUND_PENDING: 'Reembolso en proceso',
  REFUNDED: 'Reembolsada',
  NEEDS_REVIEW: 'En revisión',
};

/**
 * Pago y boletos de una orden en línea. El token de acceso viene en el fragmento (#t=…):
 * nunca viaja en la URL hacia el servidor.
 */
export default function BoletosPage() {
  const { id: orderId } = useParams<{ id: string }>();
  const [token, setToken] = useState<string | null>(null);
  const [order, setOrder] = useState<BuyerOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [payError, setPayError] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [cardReady, setCardReady] = useState(false);
  const [now, setNow] = useState(Date.now());
  const clientRef = useRef<N1coClient | null>(null);
  const cardRef = useRef<N1coElement | null>(null);

  useEffect(() => {
    const t = new URLSearchParams(window.location.hash.slice(1)).get('t');
    if (!t) {
      setError('Este enlace está incompleto. Usa el enlace completo que recibiste al comprar.');
      return;
    }
    setToken(t);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const refresh = useCallback(
    async (fromPayment = false) => {
      if (!token) return null;
      try {
        const data = await viewOrder(orderId, token, fromPayment);
        setOrder(data);
        return data;
      } catch (err) {
        setError(err instanceof ApiError && err.status === 404 ? 'No encontramos esta compra.' : 'No se pudo cargar la compra.');
        return null;
      }
    },
    [orderId, token],
  );

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Recuadro de tarjeta de n1co (los datos de la tarjeta nunca pasan por nuestra página).
  useEffect(() => {
    if (order?.status !== 'PENDING_PAYMENT' || !order.payment || cardRef.current) return;
    if (MOCK_URL && order.payment.publishableKey.startsWith('pk_test_mock')) {
      setCardReady(true);
      return;
    }
    let cancelled = false;
    loadN1co(order.payment.publishableKey, { environment: order.payment.environment })
      .then((client) => {
        if (!client || cancelled) return;
        clientRef.current = client;
        const card = client.elements().create('card', { locale: 'es' });
        card.on('ready', () => setCardReady(true));
        card.mount('#n1co-card');
        cardRef.current = card;
      })
      .catch(() => setPayError('No se pudo cargar el formulario de pago. Revisa tu conexión y recarga.'));
    return () => {
      cancelled = true;
    };
  }, [order]);

  const waitForTickets = async () => {
    for (let i = 0; i < 15; i++) {
      const data = await refresh(true);
      if (!data || data.status !== 'PENDING_PAYMENT') return;
      await new Promise((r) => setTimeout(r, 2000));
    }
  };

  const pay = async () => {
    if (!order?.payment) return;
    setPaying(true);
    setPayError(null);
    try {
      if (MOCK_URL && order.payment.publishableKey.startsWith('pk_test_mock')) {
        await fetch(`${MOCK_URL}/__test/pay`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ intent_token: order.payment.intentToken, outcome: 'succeeded' }),
        });
      } else {
        if (!clientRef.current || !cardRef.current) return;
        const intent = await clientRef.current.confirmPayment({ intent_token: order.payment.intentToken, card: cardRef.current });
        if (intent.status !== 'succeeded' && intent.status !== 'processing') {
          setPayError(intent.last_error?.message ?? 'El pago no se completó. Intenta de nuevo.');
          await refresh(true);
          return;
        }
      }
      await waitForTickets();
    } catch (err) {
      const code = (err as { code?: string }).code;
      setPayError(
        code === 'invalid_card' || code === 'incomplete'
          ? 'Revisa los datos de la tarjeta.'
          : (err as Error).message || 'El pago no se completó. Intenta de nuevo.',
      );
    } finally {
      setPaying(false);
    }
  };

  const cancel = async () => {
    if (!token || !confirm('¿Cancelar la compra y liberar las butacas?')) return;
    try {
      await apiFetch(`/public/checkout/orders/${orderId}/cancel`, { method: 'POST', body: JSON.stringify({ t: token }) });
    } catch (err) {
      setPayError(err instanceof ApiError ? err.message : 'No se pudo cancelar.');
    }
    await refresh(true);
  };

  const secondsLeft = order ? Math.max(0, Math.round((new Date(order.expiresAt).getTime() - now) / 1000)) : 0;
  useEffect(() => {
    if (order?.status === 'PENDING_PAYMENT' && secondsLeft === 0 && !paying) refresh(true);
  }, [secondsLeft, order?.status, paying, refresh]);

  return (
    <main style={{ maxWidth: 560, margin: '0 auto', padding: '24px 16px', display: 'flex', flexDirection: 'column', gap: 16 }}>
      <a href="/cartelera" style={{ fontSize: 14 }}>
        ← Cartelera
      </a>
      {error && <p className="error-text">{error}</p>}
      {!order && !error && <span style={{ color: 'var(--black-60)' }}>Cargando tu compra…</span>}

      {order && (
        <>
          <header className="card" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span className="kicker">Compra {order.code}</span>
              <span className="badge">{STATUS_TEXT[order.status]}</span>
            </div>
            {order.showtime && (
              <>
                <h1 style={{ fontSize: 22 }}>{order.showtime.movie}</h1>
                <span style={{ fontSize: 14, color: 'var(--black-60)', textTransform: 'capitalize' }}>
                  {showtimeLabel(order.showtime.startsAt)} · {order.showtime.complex} · {order.showtime.screen} ·{' '}
                  {FORMAT_LABEL[order.showtime.format] ?? order.showtime.format}
                </span>
              </>
            )}
            <span style={{ fontSize: 14 }}>
              Butacas: <strong>{order.seats.join(', ')}</strong> · Total <strong>{money(order.total, order.currency)}</strong>
            </span>
          </header>

          {order.status === 'PENDING_PAYMENT' && (
            <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                <h2>Pago con tarjeta</h2>
                <span className="badge" style={{ background: secondsLeft < 60 ? 'var(--error-10)' : undefined, color: secondsLeft < 60 ? 'var(--error-150)' : undefined }}>
                  {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')}
                </span>
              </div>
              {order.payment?.environment === 'sandbox' && (
                <span style={{ fontSize: 12, color: 'var(--info-150)', background: 'var(--info-10)', padding: 8, borderRadius: 8 }}>
                  Modo de pruebas: usa una tarjeta de prueba de n1co. No se cobra dinero real.
                </span>
              )}
              <div id="n1co-card" style={{ minHeight: MOCK_URL ? 0 : 120 }} />
              {MOCK_URL && order.payment?.publishableKey.startsWith('pk_test_mock') && (
                <span style={{ fontSize: 12, color: 'var(--black-60)' }}>Simulador local de n1co: el pago se aprueba al presionar Pagar.</span>
              )}
              {(payError || order.paymentMessage) && <p className="error-text">{payError ?? order.paymentMessage}</p>}
              <button className="btn-primary" onClick={pay} disabled={paying || !cardReady || secondsLeft === 0}>
                {paying ? 'Procesando pago…' : `Pagar ${money(order.total, order.currency)}`}
              </button>
              <button className="btn-secondary" onClick={cancel} disabled={paying}>
                Cancelar compra
              </button>
              <span style={{ fontSize: 12, color: 'var(--black-40)' }}>
                Los datos de tu tarjeta se escriben directamente en el formulario seguro de n1co: Metro Cinemas nunca los ve.
              </span>
            </section>
          )}

          {order.status === 'PAID' && (
            <>
              <section className="card" style={{ background: 'var(--success-10)', color: 'var(--success-150)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                <strong>¡Listo, {order.customerName.split(' ')[0]}! Tus boletos están confirmados.</strong>
                <span style={{ fontSize: 13 }}>
                  Guarda este enlace: es la única forma de ver tus boletos. Presenta cada QR en la entrada de la sala.
                </span>
              </section>
              {order.tickets.map((ticket) => (
                <section key={ticket.id} className="card" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                  <span className="kicker">Butaca {ticket.seat}</span>
                  {ticket.qrToken ? <TicketQr value={ticket.qrToken} /> : <span>Boleto {ticket.status.toLowerCase()}</span>}
                  {ticket.visitCode && !ticket.visitCode.claimed && (
                    <a href={ticket.visitCode.url} style={{ fontSize: 13 }}>
                      Suma tu visita MetroClub con este boleto →
                    </a>
                  )}
                  {ticket.visitCode?.claimed && <span style={{ fontSize: 12, color: 'var(--success-150)' }}>Visita MetroClub sumada ✓</span>}
                </section>
              ))}
            </>
          )}

          {(order.status === 'EXPIRED' || order.status === 'CANCELLED') && (
            <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <strong>{order.status === 'EXPIRED' ? 'Se acabó el tiempo para pagar.' : 'Compra cancelada.'}</strong>
              <span style={{ fontSize: 14 }}>No se hizo ningún cobro y las butacas se liberaron.</span>
              <a href={order.showtime ? `/cartelera` : '/cartelera'} className="btn-primary" style={{ textAlign: 'center' }}>
                Volver a la cartelera
              </a>
            </section>
          )}

          {(order.status === 'REFUNDED' || order.status === 'REFUND_PENDING' || order.status === 'NEEDS_REVIEW') && (
            <section className="card" style={{ fontSize: 14 }}>
              {order.status === 'REFUNDED'
                ? 'Esta compra fue reembolsada a tu tarjeta. El banco puede tardar unos días en reflejarlo.'
                : 'Estamos revisando esta compra. Si se hizo un cobro sin boletos, se reembolsa automáticamente.'}{' '}
              Código de soporte: <strong>{order.code}</strong>.
            </section>
          )}
        </>
      )}
    </main>
  );
}
