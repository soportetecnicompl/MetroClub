'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { apiFetch, ApiError } from '@/lib/api';
import { forgetMember, getRememberedMember, rememberMember } from '@/lib/member';

interface ClaimResult {
  clientId: string;
  name: string;
  visits: number;
  currentTier: { name: string } | null;
  nextTier: { name: string; visitsToGo: number } | null;
  nextReward: { name: string; stampsCost: number } | null;
  unlocked: Array<{ name: string; expiresAt: string }>;
}

const formatDate = (iso: string) => new Date(iso).toLocaleDateString('es-HN', { day: 'numeric', month: 'long' });

/**
 * "Suma tu visita": el cliente escanea con su teléfono el QR único de su boleto o factura.
 * Si el teléfono ya recuerda su MetroClub, la visita se suma sola; si no, pide su WhatsApp.
 */
export default function ClaimVisitPage() {
  const [code, setCode] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  const [state, setState] = useState<'loading' | 'ask' | 'done' | 'error'>('loading');
  const [result, setResult] = useState<ClaimResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notEnrolled, setNotEnrolled] = useState(false);

  const claim = async (params: { clientId?: string; whatsapp?: string }, codeValue = code) => {
    setError(null);
    setNotEnrolled(false);
    try {
      const data = await apiFetch<ClaimResult>('/public/visit-codes/claim', {
        method: 'POST',
        body: JSON.stringify({ code: codeValue, ...params }),
      });
      rememberMember(data.clientId);
      setResult(data);
      setState('done');
    } catch (err) {
      if (err instanceof ApiError && err.status === 404 && /inscr/i.test(err.message)) {
        if (params.clientId) forgetMember(); // el id guardado ya no existe: pedir WhatsApp
        setNotEnrolled(!params.clientId);
        setState('ask');
        if (!params.clientId) setError(err.message);
        return;
      }
      setError(
        err instanceof ApiError
          ? err.status === 429
            ? 'Demasiados intentos — espera un minuto.'
            : err.message
          : 'No se pudo sumar la visita. Intenta de nuevo.',
      );
      setState(params.clientId ? 'error' : 'ask');
    }
  };

  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get('c') ?? '';
    setCode(value);
    if (!value) {
      setState('error');
      setError('Este enlace no trae un código. Escanea el QR impreso en tu boleto o factura.');
      return;
    }
    const remembered = getRememberedMember();
    if (remembered) claim({ clientId: remembered }, value);
    else setState('ask');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    claim({ whatsapp });
  };

  return (
    <main style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '32px 16px' }}>
      <div style={{ width: '100%', maxWidth: 390, display: 'flex', flexDirection: 'column', gap: 20, textAlign: 'center' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span className="kicker">MetroClub</span>
          <h1>Suma tu visita</h1>
          {code && <span style={{ fontSize: 12, color: 'var(--black-60)', fontFamily: 'monospace' }}>{code}</span>}
        </div>

        {state === 'loading' && <span style={{ color: 'var(--black-60)' }}>Sumando tu visita…</span>}

        {state === 'done' && result && (
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 40 }}>🎬</div>
            <strong style={{ fontSize: 18 }}>¡Listo, {result.name.split(' ')[0]}! +1 visita</strong>
            <span style={{ fontSize: 14 }}>
              Llevas <strong>{result.visits}</strong> visitas · Nivel <strong>{result.currentTier?.name ?? '—'}</strong>
            </span>
            {result.unlocked.length > 0 && (
              <div style={{ background: 'var(--success-10)', color: 'var(--success-150)', borderRadius: 'var(--radius-sm)', padding: 12, fontSize: 14 }}>
                🎁 Desbloqueaste:{' '}
                {result.unlocked.map((b) => `${b.name} (válido hasta el ${formatDate(b.expiresAt)})`).join(', ')}
              </div>
            )}
            {result.nextTier && (
              <span style={{ fontSize: 13, color: 'var(--black-60)' }}>
                Te faltan {result.nextTier.visitsToGo} visitas para nivel {result.nextTier.name}.
              </span>
            )}
            {result.nextReward && (
              <span style={{ fontSize: 13, color: 'var(--black-60)' }}>
                Próximo beneficio: {result.nextReward.name} en tu visita {result.nextReward.stampsCost}.
              </span>
            )}
            <a href={`/mi-tarjeta/${result.clientId}`} className="btn-primary" style={{ textAlign: 'center' }}>
              Ver mi tarjeta
            </a>
          </div>
        )}

        {state === 'ask' && (
          <form onSubmit={handleSubmit} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <span style={{ fontSize: 14, color: 'var(--black-60)' }}>Escribe el WhatsApp con el que te inscribiste.</span>
            <input
              placeholder="WhatsApp (ej. +504 9999-9999)"
              required
              value={whatsapp}
              onChange={(e) => setWhatsapp(e.target.value)}
            />
            {error && <p className="error-text">{error}</p>}
            <button type="submit" className="btn-primary">
              Sumar visita
            </button>
            {notEnrolled && (
              <a href={`/join?c=${encodeURIComponent(code)}`} className="btn-secondary" style={{ textAlign: 'center' }}>
                Inscribirme y sumar esta visita
              </a>
            )}
          </form>
        )}

        {state === 'error' && (
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <p className="error-text">{error}</p>
            <span style={{ fontSize: 12, color: 'var(--black-60)' }}>
              Recuerda: cada código se usa una sola vez y se suma máximo una visita por día.
            </span>
          </div>
        )}
      </div>
    </main>
  );
}
