'use client';

import { useCallback, useEffect, useState } from 'react';
import { authFetch, describeError } from '@/lib/api';
import { getUser } from '@/lib/auth';
import { HN_TZ, money } from '@/lib/online';

type Status = 'PENDING_PAYMENT' | 'PAID' | 'EXPIRED' | 'CANCELLED' | 'REFUND_PENDING' | 'REFUNDED' | 'NEEDS_REVIEW';

const STATUS_LABEL: Record<Status, string> = {
  PENDING_PAYMENT: 'Pendiente de pago',
  PAID: 'Pagada',
  EXPIRED: 'Vencida',
  CANCELLED: 'Cancelada',
  REFUND_PENDING: 'Reembolso en proceso',
  REFUNDED: 'Reembolsada',
  NEEDS_REVIEW: 'Requiere revisión',
};
const STATUS_COLOR: Partial<Record<Status, string>> = {
  PAID: 'var(--success-150)',
  NEEDS_REVIEW: 'var(--error-150)',
  REFUND_PENDING: 'var(--info-150)',
};

interface Settings {
  enabled: boolean;
  environment: 'sandbox' | 'production';
  currency: string;
  missing: string[];
  orderTtlMinutes: number;
  maxSeatsPerOrder: number;
  salesCutoffMinutes: number;
  memberDiscountPercent: number;
  queueMaxActive: number;
  turnstile: boolean;
  publicWebOrigin: string | null;
}

interface OrderRow {
  id: string;
  code: string;
  status: Status;
  movie: string;
  complex: string;
  screen: string;
  startsAt: string;
  quantity: number;
  total: number;
  currency: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  paymentStatus: string | null;
  createdAt: string;
  paidAt: string | null;
  reviewReason: string | null;
}

interface OrderList {
  page: number;
  pageSize: number;
  total: number;
  summary: { byStatus: Partial<Record<Status, number>>; last24h: { orders: number; tickets: number; revenue: number } };
  orders: OrderRow[];
}

interface QueueRow {
  showtimeId: string;
  movie: string;
  complex: string;
  screen: string;
  startsAt: string | null;
  issued: number;
  serving: number;
  waiting: number;
  pendingOrders: number;
}

const dateTime = (iso: string) => new Date(iso).toLocaleString('es-HN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: HN_TZ });

/** Ventas en línea: órdenes, pagos n1co, reembolsos y monitor de la sala de espera. */
export default function OnlineSalesPage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [data, setData] = useState<OrderList | null>(null);
  const [queues, setQueues] = useState<QueueRow[]>([]);
  const [status, setStatus] = useState<'' | Status>('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const role = getUser()?.role;
  const canRefund = role === 'SUPER_ADMIN' || role === 'CENTRAL_ADMIN';

  const load = useCallback(() => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (q.trim()) params.set('q', q.trim());
    params.set('page', String(page));
    return authFetch<OrderList>(`/online-sales/orders?${params}`)
      .then(setData)
      .catch((err) => setError(describeError(err, 'No se pudieron cargar las ventas en línea')));
  }, [status, q, page]);

  useEffect(() => {
    authFetch<Settings>('/online-sales/settings').then(setSettings).catch(() => undefined);
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    const loadQueues = () => authFetch<QueueRow[]>('/online-sales/queues').then(setQueues).catch(() => undefined);
    loadQueues();
    const timer = setInterval(loadQueues, 5000);
    return () => clearInterval(timer);
  }, []);

  const refund = async (order: OrderRow) => {
    const reason = prompt(`Motivo del reembolso de ${order.code} (${money(order.total, order.currency)}):`);
    if (!reason || reason.trim().length < 3) return;
    setBusy(order.id);
    setError(null);
    try {
      const result = await authFetch<{ status: string }>(`/online-sales/orders/${order.id}/refund`, {
        method: 'POST',
        body: JSON.stringify({ reason: reason.trim() }),
      });
      setNotice(result.status === 'REFUNDED' ? `${order.code} reembolsada.` : `${order.code}: reembolso en proceso con n1co.`);
      await load();
    } catch (err) {
      setError(describeError(err, 'No se pudo reembolsar'));
    } finally {
      setBusy(null);
    }
  };

  const reconcile = async (order: OrderRow) => {
    setBusy(order.id);
    try {
      await authFetch(`/online-sales/orders/${order.id}/reconcile`, { method: 'POST' });
      setNotice(`${order.code}: estado consultado a n1co.`);
      await load();
    } catch (err) {
      setError(describeError(err, 'No se pudo consultar a n1co'));
    } finally {
      setBusy(null);
    }
  };

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <header style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span className="kicker">Boletería</span>
        <h1>Ventas en línea</h1>
        <span style={{ fontSize: 14, color: 'var(--black-60)' }}>
          Compras hechas en la web pública (<a href="/cartelera" target="_blank">/cartelera</a>) y pagadas con n1co.
        </span>
      </header>

      {settings && (
        <section
          className="card"
          style={{
            background: !settings.enabled || settings.missing.length ? 'var(--error-10)' : settings.environment === 'sandbox' ? 'var(--info-10)' : 'var(--success-10)',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            fontSize: 14,
          }}
        >
          <strong>
            {settings.enabled ? 'Venta en línea activa' : 'Venta en línea apagada'} · n1co{' '}
            {settings.environment === 'sandbox' ? 'modo PRUEBAS (sandbox)' : 'PRODUCCIÓN'} · {settings.currency}
          </strong>
          {settings.missing.length > 0 && <span>Falta configurar en Vercel: {settings.missing.join(', ')}</span>}
          <span style={{ color: 'var(--black-60)' }}>
            {settings.orderTtlMinutes} min para pagar · máx. {settings.maxSeatsPerOrder} butacas · cierra {settings.salesCutoffMinutes} min antes ·{' '}
            {settings.queueMaxActive} compradores simultáneos por función · anti-bot {settings.turnstile ? 'activo' : 'sin configurar'}
          </span>
        </section>
      )}

      {data && (
        <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
          <div className="card">
            <span className="kicker">Últimas 24 h</span>
            <div style={{ fontSize: 24 }}>{money(data.summary.last24h.revenue, settings?.currency ?? 'HNL')}</div>
            <span style={{ fontSize: 13, color: 'var(--black-60)' }}>
              {data.summary.last24h.orders} compras · {data.summary.last24h.tickets} boletos
            </span>
          </div>
          {(['PENDING_PAYMENT', 'NEEDS_REVIEW', 'REFUND_PENDING'] as Status[]).map((s) => (
            <button key={s} className="card" onClick={() => setStatus(s)} style={{ border: 'none', textAlign: 'left' }}>
              <span className="kicker" style={{ color: STATUS_COLOR[s] }}>
                {STATUS_LABEL[s]}
              </span>
              <div style={{ fontSize: 24 }}>{data.summary.byStatus[s] ?? 0}</div>
            </button>
          ))}
        </section>
      )}

      {queues.length > 0 && (
        <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h2>Salas de espera (en vivo)</h2>
          <table>
            <thead>
              <tr>
                <th>Función</th>
                <th>Turnos emitidos</th>
                <th>Atendiendo hasta</th>
                <th>Esperando</th>
                <th>Pagando ahora</th>
              </tr>
            </thead>
            <tbody>
              {queues.map((row) => (
                <tr key={row.showtimeId}>
                  <td>
                    {row.movie} · {row.complex} · {row.screen}
                    {row.startsAt ? ` · ${dateTime(row.startsAt)}` : ''}
                  </td>
                  <td>{row.issued}</td>
                  <td>#{row.serving}</td>
                  <td>{row.waiting}</td>
                  <td>{row.pendingOrders}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label>
            Estado
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as Status | '');
                setPage(1);
              }}
            >
              <option value="">Todos</option>
              {(Object.keys(STATUS_LABEL) as Status[]).map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
          <label style={{ flex: 1, minWidth: 220 }}>
            Buscar
            <input placeholder="Código MC-…, correo, teléfono o nombre" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && setPage(1)} />
          </label>
          <button className="btn-secondary" onClick={() => load()}>
            Actualizar
          </button>
        </div>
        {error && <p className="error-text">{error}</p>}
        {notice && <p style={{ color: 'var(--success-150)', margin: 0, fontSize: 14 }}>{notice}</p>}

        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Código</th>
                <th>Estado</th>
                <th>Función</th>
                <th>Comprador</th>
                <th>Boletos</th>
                <th>Total</th>
                <th>Creada</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data?.orders.map((order) => (
                <tr key={order.id}>
                  <td style={{ fontFamily: 'monospace' }}>{order.code}</td>
                  <td>
                    <span style={{ color: STATUS_COLOR[order.status], fontWeight: 600 }}>{STATUS_LABEL[order.status]}</span>
                    {order.reviewReason && <div style={{ fontSize: 12, color: 'var(--error-150)' }}>{order.reviewReason}</div>}
                  </td>
                  <td>
                    {order.movie}
                    <div style={{ fontSize: 12, color: 'var(--black-60)' }}>
                      {order.complex} · {order.screen} · {dateTime(order.startsAt)}
                    </div>
                  </td>
                  <td>
                    {order.customerName}
                    <div style={{ fontSize: 12, color: 'var(--black-60)' }}>
                      {order.customerEmail} · {order.customerPhone}
                    </div>
                  </td>
                  <td>{order.quantity}</td>
                  <td>{money(order.total, order.currency)}</td>
                  <td style={{ fontSize: 12 }}>{dateTime(order.createdAt)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {(order.status === 'PENDING_PAYMENT' || order.status === 'REFUND_PENDING' || order.status === 'NEEDS_REVIEW') && (
                      <button className="btn-secondary" style={{ padding: '4px 10px', fontSize: 12 }} disabled={busy === order.id} onClick={() => reconcile(order)}>
                        Consultar n1co
                      </button>
                    )}{' '}
                    {canRefund && (order.status === 'PAID' || order.status === 'NEEDS_REVIEW') && (
                      <button className="btn-secondary" style={{ padding: '4px 10px', fontSize: 12 }} disabled={busy === order.id} onClick={() => refund(order)}>
                        Reembolsar
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {data && !data.orders.length && <p style={{ color: 'var(--black-60)' }}>No hay compras con ese filtro.</p>}
        </div>
        {pages > 1 && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button className="btn-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              Anterior
            </button>
            <span style={{ fontSize: 14 }}>
              Página {page} de {pages}
            </span>
            <button className="btn-secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>
              Siguiente
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
