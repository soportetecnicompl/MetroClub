'use client';

import Script from 'next/script';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { apiFetch, ApiError } from '@/lib/api';
import { getRememberedMember } from '@/lib/member';
import {
  clearQueueTicket,
  FORMAT_LABEL,
  loadQueueTicket,
  money,
  orderLink,
  saveQueueTicket,
  showtimeLabel,
  type QueueStatus,
  type SeatCell,
  type ShowtimeInfo,
} from '@/lib/online';

const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '';

type Stage = 'loading' | 'intro' | 'waiting' | 'seats' | 'closed' | 'error';

declare global {
  interface Window {
    turnstile?: { render: (el: HTMLElement, opts: Record<string, unknown>) => string; reset: (id?: string) => void };
  }
}

/**
 * Compra en línea de una función: fila virtual → butacas → datos → pago (en /boletos/[orden]).
 */
export default function ComprarPage() {
  const { id: showtimeId } = useParams<{ id: string }>();
  const router = useRouter();
  const [info, setInfo] = useState<ShowtimeInfo | null>(null);
  const [stage, setStage] = useState<Stage>('loading');
  const [message, setMessage] = useState<string | null>(null);
  const [ticket, setTicket] = useState<{ token: string; number: number } | null>(null);
  const [queue, setQueue] = useState<QueueStatus | null>(null);
  const [admissionEnds, setAdmissionEnds] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [seats, setSeats] = useState<SeatCell[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [form, setForm] = useState({ name: '', email: '', phone: '' });
  const [acceptedRisk, setAcceptedRisk] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState('');
  const turnstileRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // 1) Datos de la función y, si ya había turno en esta pestaña, retomarlo.
  useEffect(() => {
    apiFetch<ShowtimeInfo>(`/public/showtimes/${showtimeId}`)
      .then((data) => {
        setInfo(data);
        if (!data.salesOpen) {
          setStage('closed');
          return;
        }
        const saved = loadQueueTicket(showtimeId);
        if (saved) {
          setTicket(saved);
          setStage('waiting');
        } else setStage('intro');
      })
      .catch(() => {
        setStage('error');
        setMessage('No encontramos esta función.');
      });
  }, [showtimeId]);

  const renderTurnstile = useCallback(() => {
    if (!TURNSTILE_SITE_KEY || !turnstileRef.current || !window.turnstile || turnstileRef.current.childElementCount) return;
    window.turnstile.render(turnstileRef.current, {
      sitekey: TURNSTILE_SITE_KEY,
      language: 'es',
      callback: (token: string) => setTurnstileToken(token),
      'expired-callback': () => setTurnstileToken(''),
    });
  }, []);
  useEffect(() => {
    if (stage === 'intro') renderTurnstile();
  }, [stage, renderTurnstile]);

  const join = async () => {
    setMessage(null);
    try {
      const result = await apiFetch<{ token: string; number: number }>(`/public/queue/${showtimeId}/join`, {
        method: 'POST',
        body: JSON.stringify({ turnstileToken: turnstileToken || undefined }),
      });
      const saved = { token: result.token, number: result.number };
      saveQueueTicket(showtimeId, saved);
      setTicket(saved);
      setStage('waiting');
    } catch (err) {
      setMessage(err instanceof ApiError ? (err.status === 429 ? 'Demasiados intentos. Espera un minuto.' : err.message) : 'No se pudo entrar a la fila.');
      if (TURNSTILE_SITE_KEY) window.turnstile?.reset();
    }
  };

  // 2) Fila virtual: se consulta el estado (igual para todos, cacheado en la CDN) cada 3–5 s.
  const checkAdmission = useCallback(async () => {
    if (!ticket) return;
    const result = await apiFetch<{ state: string; expiresAt?: string }>('/public/queue/admission', {
      method: 'POST',
      body: JSON.stringify({ queueToken: ticket.token }),
    });
    if (result.state === 'ADMITTED' && result.expiresAt) {
      setAdmissionEnds(new Date(result.expiresAt).getTime());
      setStage('seats');
    } else if (result.state === 'LAPSED' || result.state === 'USED') {
      clearQueueTicket(showtimeId);
      setTicket(null);
      setStage('intro');
      setMessage(result.state === 'LAPSED' ? 'Se te pasó el turno. Vuelve a entrar a la fila.' : 'Ese turno ya se usó. Vuelve a entrar a la fila.');
    }
  }, [ticket, showtimeId]);

  useEffect(() => {
    if (stage !== 'waiting' || !ticket) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const status = await apiFetch<QueueStatus>(`/public/queue/${showtimeId}/status`);
        if (stopped) return;
        setQueue(status);
        if (status.soldOut) {
          clearQueueTicket(showtimeId);
          setStage('closed');
          setMessage('¡Función agotada! Revisa otros horarios en la cartelera.');
          return;
        }
        if (status.serving >= ticket.number) {
          await checkAdmission();
          if (stopped) return;
        }
      } catch {
        /* reintento en el siguiente ciclo */
      }
      timer = setTimeout(poll, 3000 + Math.random() * 2000);
    };
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [stage, ticket, showtimeId, checkAdmission]);

  // 3) Mapa de butacas (se refresca cada 5 s mientras elige).
  const loadSeats = useCallback(async () => {
    const map = await apiFetch<{ seats: SeatCell[] }>(`/public/showtimes/${showtimeId}/seat-map`);
    setSeats(map.seats);
    setSelected((prev) => prev.filter((id) => map.seats.find((s) => s.id === id)?.status === 'AVAILABLE'));
  }, [showtimeId]);

  useEffect(() => {
    if (stage !== 'seats') return;
    loadSeats().catch(() => undefined);
    const timer = setInterval(() => loadSeats().catch(() => undefined), 5000);
    // Señal de vida: mientras elige, conserva su cupo; si cierra la pestaña, el cupo pasa al siguiente.
    const heartbeat = setInterval(() => checkAdmission().catch(() => undefined), 15000);
    return () => {
      clearInterval(timer);
      clearInterval(heartbeat);
    };
  }, [stage, loadSeats, checkAdmission]);

  useEffect(() => {
    if (stage === 'seats' && admissionEnds && now > admissionEnds && !submitting) {
      clearQueueTicket(showtimeId);
      setTicket(null);
      setStage('intro');
      setMessage('Se acabó tu tiempo para elegir butacas. Vuelve a entrar a la fila.');
    }
  }, [now, admissionEnds, stage, submitting, showtimeId]);

  const rows = useMemo(() => {
    const byRow = new Map<string, SeatCell[]>();
    for (const seat of seats) byRow.set(seat.row, [...(byRow.get(seat.row) ?? []), seat]);
    return [...byRow.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [seats]);

  const toggleSeat = (seat: SeatCell) => {
    if (seat.status !== 'AVAILABLE' || !info) return;
    setSelected((prev) =>
      prev.includes(seat.id) ? prev.filter((id) => id !== seat.id) : prev.length >= info.maxSeatsPerOrder ? prev : [...prev, seat.id],
    );
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ticket || !info) return;
    if (!selected.length) {
      setFormError('Elige al menos una butaca.');
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      const order = await apiFetch<{ id: string; accessToken: string }>('/public/checkout/orders', {
        method: 'POST',
        body: JSON.stringify({
          queueToken: ticket.token,
          seatIds: selected,
          name: form.name,
          email: form.email,
          phone: form.phone,
          acceptedRisk: info.atRisk ? acceptedRisk : undefined,
          memberId: getRememberedMember() ?? undefined,
        }),
      });
      clearQueueTicket(showtimeId);
      router.push(orderLink(order.id, order.accessToken));
    } catch (err) {
      setSubmitting(false);
      if (err instanceof ApiError && err.status === 409) {
        setFormError(err.message);
        await loadSeats().catch(() => undefined);
      } else if (err instanceof ApiError && err.status === 403) {
        clearQueueTicket(showtimeId);
        setTicket(null);
        setStage('intro');
        setMessage(err.message);
      } else {
        setFormError(err instanceof ApiError ? err.message : 'No se pudo reservar. Intenta de nuevo.');
      }
    }
  };

  const seatLabel = (id: string) => {
    const seat = seats.find((s) => s.id === id);
    return seat ? `${seat.row}${seat.number}` : '';
  };
  const ahead = queue && ticket ? Math.max(0, ticket.number - queue.serving) : null;
  const unit = info?.price ?? 0;
  const secondsLeft = admissionEnds ? Math.max(0, Math.round((admissionEnds - now) / 1000)) : null;

  return (
    <main style={{ maxWidth: 760, margin: '0 auto', padding: '24px 16px', display: 'flex', flexDirection: 'column', gap: 16 }}>
      {TURNSTILE_SITE_KEY && (
        <Script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" strategy="afterInteractive" onLoad={renderTurnstile} />
      )}
      <a href="/cartelera" style={{ fontSize: 14 }}>
        ← Cartelera
      </a>

      {info && (
        <header className="card" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span className="kicker">{info.complex.name}</span>
          <h1 style={{ fontSize: 24 }}>{info.movie.title}</h1>
          <span style={{ fontSize: 14, color: 'var(--black-60)', textTransform: 'capitalize' }}>
            {showtimeLabel(info.startsAt)} · {info.screen} · {FORMAT_LABEL[info.format] ?? info.format}
            {info.price != null ? ` · ${money(info.price, info.currency)} por boleto` : ''}
          </span>
          {info.atRisk && (
            <span style={{ fontSize: 13, color: 'var(--error-150)' }}>
              Esta función aún no alcanza el mínimo de asistentes y podría cambiar de horario.
            </span>
          )}
        </header>
      )}

      {message && <p className="error-text">{message}</p>}
      {stage === 'loading' && <span style={{ color: 'var(--black-60)' }}>Cargando…</span>}
      {stage === 'error' && <a href="/cartelera">Volver a la cartelera</a>}
      {stage === 'closed' && !message && (
        <div className="card">Esta función ya no está a la venta en línea. Puedes comprar en taquilla o elegir otro horario.</div>
      )}

      {stage === 'intro' && (
        <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h2>Comprar boletos</h2>
          <span style={{ fontSize: 14, color: 'var(--black-60)' }}>
            Si hay mucha gente comprando, te asignamos un turno y te avisamos aquí mismo cuando sea tu momento de elegir
            butacas. No cierres esta pestaña.
          </span>
          {TURNSTILE_SITE_KEY && <div ref={turnstileRef} />}
          <button className="btn-primary" onClick={join} disabled={!!TURNSTILE_SITE_KEY && !turnstileToken}>
            Entrar a comprar
          </button>
        </section>
      )}

      {stage === 'waiting' && ticket && (
        <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12, textAlign: 'center' }}>
          <span className="kicker">Sala de espera</span>
          <strong style={{ fontSize: 40, lineHeight: '48px' }}>#{ticket.number}</strong>
          {ahead == null ? (
            <span>Revisando tu turno…</span>
          ) : ahead > 0 ? (
            <span>
              Hay <strong>{ahead}</strong> persona{ahead === 1 ? '' : 's'} antes que tú.
              {queue?.paused ? ' Todas las butacas están apartadas: si alguien no paga, se liberan y la fila avanza.' : ''}
            </span>
          ) : (
            <span>¡Es tu turno! Abriendo el mapa de butacas…</span>
          )}
          {queue && (
            <div style={{ height: 8, background: 'var(--black-10)', borderRadius: 8, overflow: 'hidden' }}>
              <div
                style={{
                  width: `${Math.min(100, Math.round((queue.serving / Math.max(1, ticket.number)) * 100))}%`,
                  height: '100%',
                  background: 'var(--blue-100)',
                  transition: 'width 0.5s',
                }}
              />
            </div>
          )}
          {queue && <span style={{ fontSize: 13, color: 'var(--black-60)' }}>Butacas disponibles: {queue.availableSeats}</span>}
          <span style={{ fontSize: 12, color: 'var(--black-40)' }}>No recargues ni cierres esta pestaña: perderías tu lugar si la cierras.</span>
        </section>
      )}

      {stage === 'seats' && info && (
        <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
              <h2>Elige tus butacas (máx. {info.maxSeatsPerOrder})</h2>
              {secondsLeft != null && (
                <span className="badge" style={{ background: secondsLeft < 60 ? 'var(--error-10)' : undefined, color: secondsLeft < 60 ? 'var(--error-150)' : undefined }}>
                  {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')} para elegir
                </span>
              )}
            </div>
            <div style={{ textAlign: 'center', fontSize: 11, letterSpacing: 4, color: 'var(--black-40)', borderTop: '3px solid var(--coral-30)', paddingTop: 4 }}>
              PANTALLA
            </div>
            <div style={{ overflowX: 'auto' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'center', minWidth: 'fit-content' }}>
                {rows.map(([row, rowSeats]) => (
                  <div key={row} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                    <span style={{ width: 18, fontSize: 12, color: 'var(--black-60)' }}>{row}</span>
                    {rowSeats.map((seat) => {
                      const isSelected = selected.includes(seat.id);
                      const background = isSelected ? 'var(--blue-100)' : seat.status === 'AVAILABLE' ? 'var(--black-0)' : 'var(--coral-30)';
                      return (
                        <button
                          type="button"
                          key={seat.id}
                          onClick={() => toggleSeat(seat)}
                          disabled={seat.status !== 'AVAILABLE'}
                          title={`${seat.row}${seat.number}${seat.status !== 'AVAILABLE' ? ' (ocupada)' : ''}`}
                          aria-pressed={isSelected}
                          style={{
                            width: 26,
                            height: 26,
                            borderRadius: 6,
                            border: '1px solid var(--coral-30)',
                            background,
                            color: isSelected ? '#fff' : 'var(--black-60)',
                            fontSize: 10,
                            padding: 0,
                            cursor: seat.status === 'AVAILABLE' ? 'pointer' : 'not-allowed',
                          }}
                        >
                          {seat.number}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 16, fontSize: 12, color: 'var(--black-60)', justifyContent: 'center' }}>
              <span>⬜ Libre</span>
              <span style={{ color: 'var(--blue-100)' }}>■ Tu selección</span>
              <span>▩ Ocupada</span>
            </div>
          </section>

          <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h2>Tus datos</h2>
            <label>
              Nombre completo
              <input required minLength={2} maxLength={100} autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label>
              Correo
              <input required type="email" autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </label>
            <label>
              WhatsApp
              <input required autoComplete="tel" placeholder="9999-9999" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            </label>
            {info.atRisk && (
              <label style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, fontWeight: 400, fontSize: 13 }}>
                <input type="checkbox" required checked={acceptedRisk} onChange={(e) => setAcceptedRisk(e.target.checked)} />
                Entiendo que esta función podría cambiar de horario si no alcanza el mínimo de asistentes.
              </label>
            )}
          </section>

          <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>
                {selected.length} boleto{selected.length === 1 ? '' : 's'} {selected.length ? `(${selected.map(seatLabel).sort().join(', ')})` : ''}
              </span>
              <strong>{money(unit * selected.length, info.currency)}</strong>
            </div>
            {info.memberDiscountPercent > 0 && (
              <span style={{ fontSize: 12, color: 'var(--black-60)' }}>
                Miembros MetroClub: {info.memberDiscountPercent}% de descuento al pagar.
              </span>
            )}
            {formError && <p className="error-text">{formError}</p>}
            <button type="submit" className="btn-primary" disabled={submitting || !selected.length}>
              {submitting ? 'Apartando butacas…' : 'Continuar al pago'}
            </button>
            <span style={{ fontSize: 12, color: 'var(--black-40)' }}>
              Tus butacas quedan apartadas {info.orderTtlMinutes} minutos mientras pagas.
            </span>
          </section>
        </form>
      )}
    </main>
  );
}
