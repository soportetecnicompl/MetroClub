'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import { authFetch, describeError, downloadFile } from '@/lib/api';

interface Card {
  id: string;
  code: string;
  nfcUid: string | null;
  status: 'UNASSIGNED' | 'ACTIVE' | 'BLOCKED';
  assignedAt: string | null;
  client: { id: string; name: string; whatsapp: string } | null;
}

interface CardList {
  items: Card[];
  total: number;
  counts: Partial<Record<Card['status'], number>>;
}

const STATUS_LABEL = { UNASSIGNED: 'Sin asignar', ACTIVE: 'Activa', BLOCKED: 'Bloqueada' };

function CardQr({ value }: { value: string }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    if (ref.current) QRCode.toCanvas(ref.current, value, { width: 120, margin: 1 }).catch(() => undefined);
  }, [value]);
  return <canvas ref={ref} />;
}

/** Tarjetas físicas (PVC con QR o chip NTAG213) para clientes sin teléfono. */
export default function CardsPage() {
  const [data, setData] = useState<CardList | null>(null);
  const [status, setStatus] = useState<'' | Card['status']>('');
  const [count, setCount] = useState('50');
  const [lastBatch, setLastBatch] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    authFetch<CardList>(`/cards${status ? `?status=${status}` : ''}`)
      .then(setData)
      .catch((err) => setError(describeError(err, 'No se pudo cargar la lista de tarjetas')));

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const generate = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      const result = await authFetch<{ created: number; codes: string[] }>('/cards/batch', {
        method: 'POST',
        body: JSON.stringify({ count: Number(count) }),
      });
      setLastBatch(result.codes);
      load();
    } catch (err) {
      setError(describeError(err, 'No se pudo generar el lote'));
    }
  };

  const block = async (card: Card) => {
    if (!confirm(`¿Bloquear la tarjeta ${card.code}? Dejará de identificar al cliente (sus visitas y beneficios se conservan).`)) return;
    try {
      await authFetch(`/cards/${card.id}/block`, { method: 'POST' });
      load();
    } catch (err) {
      setError(describeError(err, 'No se pudo bloquear la tarjeta'));
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <h1>Tarjetas físicas</h1>
        <span style={{ fontSize: 14, color: 'var(--black-60)' }}>
          Para clientes sin teléfono: tarjeta PVC con QR único (o chip NTAG213). Solo identifica al cliente — no guarda
          saldo. Se asigna en la pantalla de Staff; al canjear se pide un dato extra.
        </span>
      </div>
      {error && <p className="error-text">{error}</p>}

      <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2>Generar lote para imprenta</h2>
        <form onSubmit={generate} style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
          <label>
            Cantidad
            <input type="number" min={1} max={1000} value={count} onChange={(e) => setCount(e.target.value)} />
          </label>
          <button className="btn-primary" type="submit">
            Generar códigos
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => downloadFile('/cards/export?status=UNASSIGNED', 'tarjetas-sin-asignar.csv').catch((err) => setError(describeError(err, 'No se pudo descargar')))}
          >
            Descargar CSV (sin asignar)
          </button>
        </form>
        <span style={{ fontSize: 12, color: 'var(--black-60)' }}>
          El CSV trae un código por fila: la imprenta imprime cada código como QR en la tarjeta. Si la tarjeta lleva chip,
          el UID se registra al entregarla.
        </span>
        {lastBatch.length > 0 && (
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
            {lastBatch.slice(0, 12).map((code) => (
              <div key={code} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                <CardQr value={code} />
                <span style={{ fontSize: 11, fontFamily: 'monospace' }}>{code}</span>
              </div>
            ))}
            {lastBatch.length > 12 && <span style={{ fontSize: 12 }}>… y {lastBatch.length - 12} más (ver CSV)</span>}
          </div>
        )}
      </section>

      <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <h2 style={{ marginRight: 'auto' }}>Inventario</h2>
          {(['UNASSIGNED', 'ACTIVE', 'BLOCKED'] as const).map((s) => (
            <span key={s} className="badge">
              {STATUS_LABEL[s]}: {data?.counts[s] ?? 0}
            </span>
          ))}
          <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="">Todas</option>
            <option value="UNASSIGNED">Sin asignar</option>
            <option value="ACTIVE">Activas</option>
            <option value="BLOCKED">Bloqueadas</option>
          </select>
        </div>
        <table>
          <thead>
            <tr>
              <th>Código</th>
              <th>Chip NFC</th>
              <th>Cliente</th>
              <th>Estado</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {data?.items.map((card) => (
              <tr key={card.id}>
                <td style={{ fontFamily: 'monospace' }}>{card.code}</td>
                <td style={{ fontFamily: 'monospace' }}>{card.nfcUid ?? '—'}</td>
                <td>{card.client ? <a href={`/clients/${card.client.id}`}>{card.client.name}</a> : '—'}</td>
                <td>
                  <span className="badge">{STATUS_LABEL[card.status]}</span>
                </td>
                <td>
                  {card.status !== 'BLOCKED' && (
                    <button className="btn-secondary" style={{ padding: '6px 12px' }} onClick={() => block(card)}>
                      Bloquear
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && data.total > data.items.length && (
          <span style={{ fontSize: 12, color: 'var(--black-60)' }}>Mostrando {data.items.length} de {data.total}.</span>
        )}
      </section>
    </div>
  );
}
