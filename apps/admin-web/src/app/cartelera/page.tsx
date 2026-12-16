'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { apiFetch, describeError } from '@/lib/api';
import { FORMAT_LABEL, HN_TZ, money } from '@/lib/online';

interface Catalog {
  salesEnabled: boolean;
  currency: string;
  complexes: Array<{ id: string; name: string; city: string }>;
  movies: Array<{
    movie: { id: string; title: string; durationMin: number; rating: string | null; synopsis: string | null; posterUrl: string | null };
    showtimes: Array<{ id: string; complexId: string; startsAt: string; format: string; screen: string; price: number | null; atRisk: boolean }>;
  }>;
}

const dayKey = (iso: string) => new Date(iso).toLocaleDateString('es-HN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: HN_TZ });
const hour = (iso: string) => new Date(iso).toLocaleTimeString('es-HN', { hour: 'numeric', minute: '2-digit', timeZone: HN_TZ });

/** Cartelera pública: el punto de entrada de la compra en línea. */
export default function CarteleraPage() {
  const [data, setData] = useState<Catalog | null>(null);
  const [complexId, setComplexId] = useState('');
  const [day, setDay] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const saved = localStorage.getItem('metroclub_complex') ?? '';
    setComplexId(saved);
    apiFetch<Catalog>('/public/cartelera')
      .then(setData)
      .catch((err) => setError(describeError(err, 'No se pudo cargar la cartelera')));
  }, []);

  const days = useMemo(() => {
    const set = new Set<string>();
    data?.movies.forEach((m) => m.showtimes.filter((s) => !complexId || s.complexId === complexId).forEach((s) => set.add(dayKey(s.startsAt))));
    return [...set];
  }, [data, complexId]);

  useEffect(() => {
    if (days.length && !days.includes(day)) setDay(days[0]);
  }, [days, day]);

  const movies = (data?.movies ?? [])
    .map((m) => ({ ...m, showtimes: m.showtimes.filter((s) => (!complexId || s.complexId === complexId) && dayKey(s.startsAt) === day) }))
    .filter((m) => m.showtimes.length);

  return (
    <main style={{ maxWidth: 960, margin: '0 auto', padding: '32px 16px', display: 'flex', flexDirection: 'column', gap: 20 }}>
      <header style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span className="kicker">Metro Cinemas</span>
        <h1>Cartelera y boletos en línea</h1>
      </header>

      {error && <p className="error-text">{error}</p>}
      {data && !data.salesEnabled && (
        <div className="card" style={{ background: 'var(--info-10)', color: 'var(--info-150)' }}>
          La compra en línea está temporalmente cerrada. Puedes ver los horarios y comprar en taquilla.
        </div>
      )}

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <label style={{ minWidth: 220 }}>
          Complejo
          <select
            value={complexId}
            onChange={(e) => {
              setComplexId(e.target.value);
              localStorage.setItem('metroclub_complex', e.target.value);
            }}
          >
            <option value="">Todos</option>
            {data?.complexes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {c.city}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {days.map((d) => (
          <button key={d} onClick={() => setDay(d)} className={d === day ? 'btn-primary' : 'btn-secondary'} style={{ padding: '8px 16px', textTransform: 'capitalize' }}>
            {d}
          </button>
        ))}
      </div>

      {!data && !error && <span style={{ color: 'var(--black-60)' }}>Cargando cartelera…</span>}
      {data && !movies.length && <span style={{ color: 'var(--black-60)' }}>No hay funciones a la venta para este día.</span>}

      {movies.map(({ movie, showtimes }) => (
        <article key={movie.id} className="card" style={{ display: 'flex', gap: 16 }}>
          {movie.posterUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={movie.posterUrl} alt="" width={96} height={142} style={{ borderRadius: 8, objectFit: 'cover', flexShrink: 0 }} />
          ) : (
            <div style={{ width: 96, height: 142, borderRadius: 8, background: 'var(--coral-10)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 32, flexShrink: 0 }}>🎬</div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
            <h2 style={{ fontSize: 18 }}>{movie.title}</h2>
            <span style={{ fontSize: 13, color: 'var(--black-60)' }}>
              {movie.durationMin} min{movie.rating ? ` · ${movie.rating}` : ''}
            </span>
            {movie.synopsis && <p style={{ margin: 0, fontSize: 14, color: 'var(--black-60)' }}>{movie.synopsis}</p>}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {showtimes.map((s) => (
                <Link
                  key={s.id}
                  href={`/comprar/${s.id}`}
                  className="btn-secondary"
                  style={{ padding: '6px 12px', fontSize: 14, textDecoration: 'none', display: 'flex', flexDirection: 'column', alignItems: 'center', lineHeight: '18px' }}
                >
                  <strong>{hour(s.startsAt)}</strong>
                  <span style={{ fontSize: 11 }}>
                    {FORMAT_LABEL[s.format] ?? s.format} · {s.price != null ? money(s.price, data!.currency) : '—'}
                  </span>
                </Link>
              ))}
            </div>
          </div>
        </article>
      ))}
    </main>
  );
}
