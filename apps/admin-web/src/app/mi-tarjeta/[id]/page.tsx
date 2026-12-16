'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { apiFetch, ApiError } from '@/lib/api';
import { rememberMember } from '@/lib/member';

interface TierProgress {
  id: string;
  name: string;
  stampsCost: number | null;
  achieved: boolean;
}

interface CardBenefit {
  id: string;
  name: string;
  description: string | null;
  expiresAt: string;
  lowDemandOnly: boolean;
  allowedWeekdays: number[];
}

interface CardData {
  name: string;
  whatsappLast4: string;
  visits: number;
  currentTier: { name: string; color: string | null } | null;
  nextTier: { name: string; minVisits: number; visitsToGo: number } | null;
  rewards: TierProgress[];
  nextReward: { name: string; stampsCost: number } | null;
  benefits: CardBenefit[];
  googleWalletSaveUrl: string | null;
}

const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const formatDate = (iso: string) => new Date(iso).toLocaleDateString('es-HN', { day: 'numeric', month: 'long' });
const daysLeft = (iso: string) => Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000));

export default function ClientCardPage() {
  const params = useParams<{ id: string }>();
  const [card, setCard] = useState<CardData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<CardData>(`/public/clients/${params.id}/card`)
      .then((data) => {
        setCard(data);
        // Este teléfono queda "recordado" para sumar visitas escaneando el QR de la compra.
        rememberMember(params.id);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudo cargar tu tarjeta'));
  }, [params.id]);

  if (error || !card) {
    return (
      <main style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {error ? <p className="error-text">{error}</p> : <span style={{ color: 'var(--black-60)' }}>Cargando tu tarjeta…</span>}
      </main>
    );
  }

  // Barra de progreso hacia el próximo beneficio (o el próximo nivel si no hay beneficio configurado).
  const target = card.nextReward?.stampsCost ?? card.nextTier?.minVisits ?? null;
  const pct = target ? Math.min(100, Math.round((card.visits / Math.max(1, target)) * 100)) : 100;

  return (
    <main style={{ minHeight: '100vh', display: 'flex', justifyContent: 'center', padding: '32px 16px' }}>
      <div style={{ width: '100%', maxWidth: 390, display: 'flex', flexDirection: 'column', gap: 20 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span className="kicker">Tarjeta digital</span>
          <h1>MetroClub</h1>
        </div>

        <div
          style={{
            borderRadius: 'var(--radius-md)',
            background: 'linear-gradient(to bottom, #fba701, #121e6c)',
            color: '#fff',
            padding: 24,
            display: 'flex',
            flexDirection: 'column',
            gap: 18,
            boxShadow: 'var(--shadow-4)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontSize: 11, opacity: 0.85, textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 700 }}>
                Metrocinemas
              </span>
              <span style={{ fontSize: 20, fontWeight: 600 }}>MetroClub</span>
            </div>
            {card.currentTier && (
              <span
                style={{
                  background: card.currentTier.color ?? 'rgba(255,255,255,0.25)',
                  color: '#121e6c',
                  borderRadius: 100,
                  padding: '4px 12px',
                  fontSize: 12,
                  fontWeight: 700,
                }}
              >
                Nivel {card.currentTier.name}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 16, fontWeight: 600 }}>{card.name}</span>
            <span style={{ fontSize: 12, opacity: 0.85 }}>•••• {card.whatsappLast4}</span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, opacity: 0.9 }}>
              <span>{card.visits} {card.visits === 1 ? 'visita' : 'visitas'}</span>
              <span>{card.nextReward ? `${card.nextReward.name} en la visita ${card.nextReward.stampsCost}` : ''}</span>
            </div>
            <div style={{ height: 10, borderRadius: 10, background: 'rgba(255,255,255,0.3)', overflow: 'hidden' }}>
              <div style={{ width: `${pct}%`, height: '100%', background: '#fff' }} />
            </div>
            {card.nextTier && (
              <span style={{ fontSize: 12, opacity: 0.85 }}>
                Te faltan {card.nextTier.visitsToGo} visitas para nivel {card.nextTier.name}
              </span>
            )}
          </div>
        </div>

        {card.googleWalletSaveUrl && (
          <a href={card.googleWalletSaveUrl} target="_blank" rel="noreferrer" className="btn-primary" style={{ textAlign: 'center' }}>
            Agregar a Google Wallet
          </a>
        )}

        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <span style={{ fontSize: 14, fontWeight: 600 }}>Tus beneficios</span>
          {card.benefits.length === 0 && (
            <span style={{ fontSize: 13, color: 'var(--black-60)' }}>Aún no tienes beneficios por usar. ¡Sigue sumando visitas!</span>
          )}
          {card.benefits.map((b) => (
            <div key={b.id} style={{ display: 'flex', flexDirection: 'column', gap: 2, borderBottom: '1px solid var(--black-10)', paddingBottom: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <strong style={{ fontSize: 14 }}>{b.name}</strong>
                <span className="badge" style={daysLeft(b.expiresAt) <= 5 ? { background: 'var(--error-10)', color: 'var(--error-150)' } : undefined}>
                  {daysLeft(b.expiresAt)} días
                </span>
              </div>
              {b.description && <span style={{ fontSize: 12, color: 'var(--black-60)' }}>{b.description}</span>}
              <span style={{ fontSize: 12, color: 'var(--black-60)' }}>
                Válido hasta el {formatDate(b.expiresAt)}
                {b.lowDemandOnly ? ' · en funciones con buena disponibilidad' : ''}
                {b.allowedWeekdays.length ? ` · solo ${b.allowedWeekdays.map((d) => WEEKDAYS[d]).join(', ')}` : ''}
              </span>
            </div>
          ))}
        </div>

        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <span style={{ fontSize: 14, fontWeight: 600 }}>Niveles</span>
          {card.rewards.map((tier) => (
            <div key={tier.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
              <span>{tier.name}</span>
              <span
                className="badge"
                style={
                  tier.achieved
                    ? { background: 'var(--success-10)', color: 'var(--success-150)' }
                    : { background: 'var(--black-10)', color: 'var(--black-40)' }
                }
              >
                {tier.achieved ? 'Alcanzado' : `${tier.stampsCost} visitas`}
              </span>
            </div>
          ))}
        </div>

        <span style={{ fontSize: 12, color: 'var(--black-60)', textAlign: 'center' }}>
          Para sumar: escanea el QR de tu boleto o factura con la cámara de tu teléfono (1 visita por día).
        </span>
      </div>
    </main>
  );
}
