'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { authFetch, describeError } from '@/lib/api';
import { QrScanner } from '@/components/QrScanner';

interface Complex {
  id: string;
  name: string;
  city: string;
}

interface Client {
  id: string;
  name: string;
  whatsapp: string;
  stamps: number;
  dniLast4: string | null;
  identifiedBy?: 'WALLET' | 'CARD' | 'NFC';
  cardCode?: string | null;
}

interface Benefit {
  id: string;
  status: string;
  expiresAt: string;
  reward: { id: string; name: string; description: string | null; lowDemandOnly: boolean; allowedWeekdays: number[] };
}

interface ShowtimeDemand {
  id: string;
  movie: string;
  screen: string;
  startsAt: string;
  occupancyPct: number | null;
  lowDemand: boolean;
}

interface VisitResult {
  client: Client;
  benefits: Array<{ reward: { name: string }; expiresAt: string }>;
  progress: {
    currentTier: { name: string } | null;
    nextTier: { name: string; visitsToGo: number } | null;
    nextReward: { name: string; stampsCost: number } | null;
  };
}

interface Progress {
  currentTier: { name: string } | null;
  nextTier: { name: string; visitsToGo: number } | null;
  nextReward: { name: string; stampsCost: number } | null;
}

interface Toast {
  id: number;
  message: string;
  kind: 'error' | 'success';
}

type Step = 'lookup' | 'enroll' | 'client';
type Scanning = null | 'client' | 'purchase' | 'card';

const WEEKDAYS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const IDENTIFIED_LABEL = { WALLET: 'Wallet', CARD: 'Tarjeta física', NFC: 'Chip NFC' };

const formatDate = (iso: string) => new Date(iso).toLocaleDateString('es-HN', { day: '2-digit', month: 'short' });
const formatTime = (iso: string) => new Date(iso).toLocaleTimeString('es-HN', { hour: '2-digit', minute: '2-digit' });
const looksLikePhone = (value: string) => /^\+?[\d\s-]{8,}$/.test(value.trim()) && !/[a-f]/i.test(value);
const isPurchaseQr = (value: string) => /[?&]c=MV-|^MV-/i.test(value.trim());

export default function StaffPage() {
  const [step, setStep] = useState<Step>('lookup');
  const [complexes, setComplexes] = useState<Complex[]>([]);
  const [complexId, setComplexId] = useState('');
  const [scanning, setScanning] = useState<Scanning>('client');
  const [scanKey, setScanKey] = useState(0);

  const [lookupInput, setLookupInput] = useState('');
  const [name, setName] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [dniLast4, setDniLast4] = useState('');
  const [consent, setConsent] = useState(false);

  const [client, setClient] = useState<Client | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [benefits, setBenefits] = useState<Benefit[]>([]);
  const [visitMode, setVisitMode] = useState<'code' | 'invoice'>('code');
  const [purchaseCode, setPurchaseCode] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [amount, setAmount] = useState('');
  const [visitMessage, setVisitMessage] = useState<string | null>(null);

  const [redeemingId, setRedeemingId] = useState<string | null>(null);
  const [verification, setVerification] = useState('');
  const [showtimes, setShowtimes] = useState<ShowtimeDemand[]>([]);
  const [showtimeId, setShowtimeId] = useState('');

  const [cardCode, setCardCode] = useState('');
  const [nfcUid, setNfcUid] = useState('');
  const [newDni, setNewDni] = useState('');

  const [loading, setLoading] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const pushToast = (message: string, kind: Toast['kind'] = 'error') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, message, kind }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 8000);
  };

  useEffect(() => {
    const load = () =>
      authFetch<Complex[]>('/complexes')
        .then((data) => {
          setComplexes(data);
          if (data[0]) setComplexId((current) => current || data[0].id);
          else pushToast('No hay complejos activos configurados — pide a un admin que cree uno.');
        })
        .catch((err) => {
          pushToast(describeError(err, 'No se pudo cargar la lista de complejos, reintentando…'));
          setTimeout(load, 4000);
        });
    load();
  }, []);

  const loadClientData = useCallback(async (c: Client) => {
    const [benefitList, card] = await Promise.all([
      authFetch<Benefit[]>(`/loyalty/clients/${c.id}/benefits?onlyAvailable=true`),
      authFetch<Progress>(`/public/clients/${c.id}/card`).catch(() => null),
    ]);
    setBenefits(benefitList);
    if (card) setProgress(card);
  }, []);

  const openClient = async (c: Client) => {
    setClient(c);
    setStep('client');
    setScanning(null);
    setVisitMessage(null);
    setRedeemingId(null);
    await loadClientData(c).catch((err) => pushToast(describeError(err, 'No se pudieron cargar los beneficios')));
  };

  const resolveCode = async (raw: string) => {
    if (isPurchaseQr(raw)) {
      pushToast('Ese es el QR de una compra. Primero identifica al cliente (Wallet, tarjeta o WhatsApp).');
      setScanKey((k) => k + 1);
      return;
    }
    setLoading(true);
    try {
      const found = await authFetch<Client>(`/clients/resolve?code=${encodeURIComponent(raw)}`);
      await openClient(found);
    } catch (err) {
      pushToast(describeError(err, 'No se pudo identificar al cliente'));
      setScanKey((k) => k + 1);
    } finally {
      setLoading(false);
    }
  };

  const handleLookup = async (event: FormEvent) => {
    event.preventDefault();
    const value = lookupInput.trim();
    if (!value) return;
    if (!looksLikePhone(value)) return resolveCode(value);

    setLoading(true);
    try {
      const found = await authFetch<Client | null>(`/clients/lookup?whatsapp=${encodeURIComponent(value)}`);
      // Un UID de chip NFC puede ser solo dígitos: si no es un WhatsApp conocido, se intenta como tarjeta.
      const byCard = found ? null : await authFetch<Client>(`/clients/resolve?code=${encodeURIComponent(value)}`).catch(() => null);
      if (found ?? byCard) await openClient((found ?? byCard)!);
      else {
        setWhatsapp(value);
        setStep('enroll');
        setScanning(null);
      }
    } catch (err) {
      pushToast(describeError(err, 'No se pudo buscar al cliente'));
    } finally {
      setLoading(false);
    }
  };

  const handleEnroll = async (event: FormEvent) => {
    event.preventDefault();
    setLoading(true);
    try {
      const created = await authFetch<Client>('/clients/enroll', {
        method: 'POST',
        body: JSON.stringify({ name, whatsapp, birthDate: birthDate || undefined, dniLast4: dniLast4 || undefined }),
      });
      await openClient(created);
    } catch (err) {
      pushToast(describeError(err, 'No se pudo inscribir al cliente'));
    } finally {
      setLoading(false);
    }
  };

  const registerVisit = async (codeOverride?: string) => {
    if (!client) return;
    const code = codeOverride ?? purchaseCode;
    if (visitMode === 'code' && !code.trim()) return pushToast('Escanea o escribe el código del boleto/factura');
    if (visitMode === 'invoice' && !invoiceNumber.trim()) return pushToast('Escribe el número de factura');

    setLoading(true);
    try {
      const result = await authFetch<VisitResult>(`/clients/${client.id}/visits`, {
        method: 'POST',
        body: JSON.stringify(
          visitMode === 'code' || codeOverride
            ? { complexId, purchaseCode: code.trim() }
            : { complexId, invoiceNumber: invoiceNumber.trim(), amountSpent: amount ? Number(amount) : undefined },
        ),
      });
      setClient({ ...client, stamps: result.client.stamps });
      setProgress(result.progress);
      const unlocked = result.benefits.map((b) => `${b.reward.name} (vence ${formatDate(b.expiresAt)})`);
      setVisitMessage(
        `+1 visita (lleva ${result.client.stamps}).` + (unlocked.length ? ` 🎁 Desbloqueó: ${unlocked.join(', ')}` : ''),
      );
      setPurchaseCode('');
      setInvoiceNumber('');
      setAmount('');
      await loadClientData(client);
    } catch (err) {
      pushToast(describeError(err, 'No se sumó la visita'));
    } finally {
      setLoading(false);
      setScanning(null);
    }
  };

  const startRedeem = async (benefit: Benefit) => {
    setRedeemingId(benefit.id);
    setVerification('');
    setShowtimeId('');
    if (benefit.reward.lowDemandOnly) {
      try {
        setShowtimes(await authFetch<ShowtimeDemand[]>(`/loyalty/low-demand-showtimes?complexId=${complexId}`));
      } catch (err) {
        pushToast(describeError(err, 'No se pudieron cargar las funciones de hoy'));
      }
    }
  };

  const confirmRedeem = async (benefit: Benefit) => {
    if (!client) return;
    setLoading(true);
    try {
      await authFetch(`/loyalty/benefits/${benefit.id}/redeem`, {
        method: 'POST',
        body: JSON.stringify({ verification, complexId, showtimeId: showtimeId || undefined }),
      });
      pushToast(`Canjeado: ${benefit.reward.name}`, 'success');
      setRedeemingId(null);
      await loadClientData(client);
    } catch (err) {
      pushToast(describeError(err, 'No se pudo canjear'));
    } finally {
      setLoading(false);
    }
  };

  const assignCard = async (event: FormEvent) => {
    event.preventDefault();
    if (!client) return;
    try {
      const card = await authFetch<{ code: string }>('/cards/assign', {
        method: 'POST',
        body: JSON.stringify({ clientId: client.id, code: cardCode || undefined, nfcUid: nfcUid || undefined }),
      });
      pushToast(`Tarjeta ${card.code} asignada a ${client.name}`, 'success');
      setCardCode('');
      setNfcUid('');
    } catch (err) {
      pushToast(describeError(err, 'No se pudo asignar la tarjeta'));
    }
  };

  const saveDni = async () => {
    if (!client) return;
    try {
      await authFetch(`/clients/${client.id}`, { method: 'PATCH', body: JSON.stringify({ dniLast4: newDni }) });
      setClient({ ...client, dniLast4: newDni });
      setNewDni('');
      pushToast('Dato de verificación guardado', 'success');
    } catch (err) {
      pushToast(describeError(err, 'No se pudo guardar'));
    }
  };

  const reset = () => {
    setStep('lookup');
    setClient(null);
    setProgress(null);
    setBenefits([]);
    setLookupInput('');
    setName('');
    setWhatsapp('');
    setBirthDate('');
    setDniLast4('');
    setConsent(false);
    setVisitMessage(null);
    setRedeemingId(null);
    setScanning('client');
    setScanKey((k) => k + 1);
  };

  const complexSelect = (
    <label>
      Complejo
      <select value={complexId} onChange={(e) => setComplexId(e.target.value)}>
        {complexes.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name} — {c.city}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20, maxWidth: 460 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span className="kicker">Modo staff</span>
        <h1>Visitas y beneficios</h1>
      </div>

      <div style={{ position: 'fixed', top: 16, right: 16, zIndex: 1000, display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 340 }}>
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className="card"
            style={{
              display: 'flex',
              gap: 10,
              padding: '12px 14px',
              borderLeft: `4px solid ${toast.kind === 'error' ? 'var(--error-150)' : 'var(--success-150)'}`,
              boxShadow: '0 4px 16px rgba(0,0,0,0.15)',
            }}
          >
            <span style={{ fontSize: 13, lineHeight: 1.4, flex: 1 }}>{toast.message}</span>
            <button
              type="button"
              onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))}
              aria-label="Cerrar"
              style={{ border: 'none', background: 'none', cursor: 'pointer' }}
            >
              ✕
            </button>
          </div>
        ))}
      </div>

      {step === 'lookup' && (
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <span style={{ fontSize: 16, fontWeight: 600, textAlign: 'center' }}>
            Identifica al cliente: QR de su Wallet, su tarjeta física o su chip NFC
          </span>
          <QrScanner
            active={scanning === 'client'}
            resetKey={scanKey}
            onDetect={resolveCode}
            hint="Apunta al QR del Wallet o de la tarjeta física"
          />
          {scanning !== 'client' && (
            <button className="btn-secondary" onClick={() => setScanning('client')}>
              Abrir cámara
            </button>
          )}
          <form onSubmit={handleLookup} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <label>
              WhatsApp, código de tarjeta o lector NFC
              <input
                autoFocus
                value={lookupInput}
                onChange={(e) => setLookupInput(e.target.value)}
                placeholder="+504 9999-9999 · MCT-XXXX-XXXX · acerca el chip"
              />
            </label>
            <button type="submit" className="btn-primary" disabled={loading}>
              {loading ? 'Buscando…' : 'Buscar'}
            </button>
          </form>
        </div>
      )}

      {step === 'enroll' && (
        <form onSubmit={handleEnroll} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <span style={{ fontSize: 14, color: 'var(--black-60)' }}>
            Cliente nuevo — completa sus datos para crear su MetroClub.
          </span>
          <label>
            Nombre completo
            <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Ej. Ana Martínez" />
          </label>
          <label>
            WhatsApp
            <input required value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} />
          </label>
          <label>
            Fecha de cumpleaños (opcional)
            <input type="date" value={birthDate} onChange={(e) => setBirthDate(e.target.value)} />
          </label>
          <label>
            Últimos 4 dígitos de su identidad (recomendado si usa tarjeta física)
            <input inputMode="numeric" maxLength={4} pattern="\d{4}" value={dniLast4} onChange={(e) => setDniLast4(e.target.value.replace(/\D/g, ''))} />
          </label>
          <label style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
            <input type="checkbox" required checked={consent} onChange={(e) => setConsent(e.target.checked)} style={{ width: 18, height: 18, marginTop: 2 }} />
            <span style={{ fontWeight: 400, color: 'var(--black-60)' }}>
              El cliente autoriza recibir mensajes de WhatsApp de Metrocinemas y acepta el tratamiento de sus datos.
            </span>
          </label>
          <button type="submit" className="btn-primary" disabled={loading}>
            {loading ? 'Creando…' : 'Crear MetroClub'}
          </button>
          <button type="button" className="btn-secondary" onClick={reset}>
            Cancelar
          </button>
        </form>
      )}

      {step === 'client' && client && (
        <>
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ fontSize: 16, fontWeight: 600 }}>{client.name}</span>
                <span style={{ fontSize: 12, color: 'var(--black-60)' }}>{client.whatsapp}</span>
              </div>
              {client.identifiedBy && <span className="badge">{IDENTIFIED_LABEL[client.identifiedBy]}</span>}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', background: 'var(--background-page)', borderRadius: 'var(--radius-sm)', padding: '12px 14px' }}>
              <span style={{ fontSize: 13, color: 'var(--black-60)' }}>
                Nivel <strong>{progress?.currentTier?.name ?? '—'}</strong>
                {progress?.nextTier ? ` · faltan ${progress.nextTier.visitsToGo} para ${progress.nextTier.name}` : ''}
              </span>
              <span style={{ fontSize: 13, fontWeight: 700 }}>{client.stamps} visitas</span>
            </div>
            {progress?.nextReward && (
              <span style={{ fontSize: 12, color: 'var(--black-60)' }}>
                Próximo beneficio: {progress.nextReward.name} en la visita {progress.nextReward.stampsCost}
              </span>
            )}
          </div>

          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h2 style={{ fontSize: 16 }}>Sumar visita</h2>
            <span style={{ fontSize: 12, color: 'var(--black-60)' }}>
              Solo con una compra real: el QR del boleto/factura o el número de factura. Máximo 1 visita por día.
            </span>
            {complexSelect}
            <div style={{ display: 'flex', gap: 8 }}>
              <button className={visitMode === 'code' ? 'btn-primary' : 'btn-secondary'} style={{ flex: 1 }} onClick={() => setVisitMode('code')}>
                QR de la compra
              </button>
              <button className={visitMode === 'invoice' ? 'btn-primary' : 'btn-secondary'} style={{ flex: 1 }} onClick={() => setVisitMode('invoice')}>
                No. de factura
              </button>
            </div>

            {visitMode === 'code' ? (
              <>
                <QrScanner active={scanning === 'purchase'} onDetect={(text) => registerVisit(text)} hint="Apunta al QR impreso en el boleto o factura" />
                <div style={{ display: 'flex', gap: 8 }}>
                  <input style={{ flex: 1 }} placeholder="MV-XXXX-XXXX-XX" value={purchaseCode} onChange={(e) => setPurchaseCode(e.target.value)} />
                  <button className="btn-secondary" onClick={() => setScanning(scanning === 'purchase' ? null : 'purchase')}>
                    {scanning === 'purchase' ? 'Cerrar' : '📷'}
                  </button>
                </div>
              </>
            ) : (
              <div style={{ display: 'flex', gap: 8 }}>
                <input style={{ flex: 2 }} placeholder="No. de factura" value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} />
                <input style={{ flex: 1 }} type="number" min={0} step="0.01" placeholder="Monto L." value={amount} onChange={(e) => setAmount(e.target.value)} />
              </div>
            )}

            <button className="btn-primary" onClick={() => registerVisit()} disabled={loading || !complexId}>
              {loading ? 'Registrando…' : 'Sumar visita'}
            </button>
            {visitMessage && (
              <div style={{ fontSize: 14, background: 'var(--success-10)', color: 'var(--success-150)', borderRadius: 'var(--radius-sm)', padding: '10px 12px' }}>
                ✓ {visitMessage}
              </div>
            )}
          </div>

          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h2 style={{ fontSize: 16 }}>Beneficios disponibles</h2>
            {benefits.length === 0 && <span style={{ fontSize: 13, color: 'var(--black-60)' }}>Sin beneficios por canjear.</span>}
            {benefits.map((benefit) => (
              <div key={benefit.id} style={{ border: '1px solid var(--black-10)', borderRadius: 'var(--radius-sm)', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <strong style={{ fontSize: 14 }}>{benefit.reward.name}</strong>
                  <span style={{ fontSize: 12, color: 'var(--black-60)' }}>vence {formatDate(benefit.expiresAt)}</span>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {benefit.reward.lowDemandOnly && <span className="badge">Solo baja demanda</span>}
                  {benefit.reward.allowedWeekdays.length > 0 && (
                    <span className="badge">Solo {benefit.reward.allowedWeekdays.map((d) => WEEKDAYS[d]).join(', ')}</span>
                  )}
                </div>

                {redeemingId === benefit.id ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <label>
                      Pide al cliente los últimos 4 dígitos de su teléfono o identidad
                      <input autoFocus inputMode="numeric" value={verification} onChange={(e) => setVerification(e.target.value)} placeholder="••••" />
                    </label>
                    {benefit.reward.lowDemandOnly && (
                      <label>
                        Función de hoy (solo baja demanda)
                        <select value={showtimeId} onChange={(e) => setShowtimeId(e.target.value)}>
                          <option value="">Selecciona la función…</option>
                          {showtimes.map((s) => (
                            <option key={s.id} value={s.id} disabled={!s.lowDemand}>
                              {formatTime(s.startsAt)} · {s.movie} · {s.screen} · {s.occupancyPct ?? '—'}%{s.lowDemand ? '' : ' (llena)'}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        className="btn-primary"
                        style={{ flex: 1 }}
                        disabled={loading || verification.replace(/\D/g, '').length < 4 || (benefit.reward.lowDemandOnly && !showtimeId)}
                        onClick={() => confirmRedeem(benefit)}
                      >
                        Confirmar canje
                      </button>
                      <button className="btn-secondary" onClick={() => setRedeemingId(null)}>
                        Cancelar
                      </button>
                    </div>
                  </div>
                ) : (
                  <button className="btn-secondary" onClick={() => startRedeem(benefit)}>
                    Canjear
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h2 style={{ fontSize: 16 }}>Tarjeta física (cliente sin teléfono)</h2>
            <form onSubmit={assignCard} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <QrScanner
                active={scanning === 'card'}
                onDetect={(text) => {
                  setCardCode(text);
                  setScanning(null);
                }}
                hint="Apunta al QR de la tarjeta PVC"
              />
              <div style={{ display: 'flex', gap: 8 }}>
                <input style={{ flex: 1 }} placeholder="Código MCT-XXXX-XXXX" value={cardCode} onChange={(e) => setCardCode(e.target.value)} />
                <button type="button" className="btn-secondary" onClick={() => setScanning(scanning === 'card' ? null : 'card')}>
                  {scanning === 'card' ? 'Cerrar' : '📷'}
                </button>
              </div>
              <input placeholder="UID del chip NFC (opcional: acerca la tarjeta al lector)" value={nfcUid} onChange={(e) => setNfcUid(e.target.value)} />
              <button type="submit" className="btn-secondary" disabled={!cardCode && !nfcUid}>
                Asignar tarjeta a {client.name.split(' ')[0]}
              </button>
            </form>
            {!client.dniLast4 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 12, color: 'var(--black-60)' }}>
                  Sin identidad registrada: al canjear solo podrá verificarse con su teléfono. Agrega los últimos 4 dígitos:
                </span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input style={{ flex: 1 }} inputMode="numeric" maxLength={4} value={newDni} onChange={(e) => setNewDni(e.target.value.replace(/\D/g, ''))} placeholder="1234" />
                  <button className="btn-secondary" disabled={newDni.length !== 4} onClick={saveDni}>
                    Guardar
                  </button>
                </div>
              </div>
            )}
          </div>

          <a href={`/mi-tarjeta/${client.id}`} target="_blank" rel="noreferrer" style={{ fontSize: 13, textAlign: 'center', color: 'var(--blue-100)', fontWeight: 600 }}>
            Ver tarjeta digital del cliente ↗
          </a>
          <button className="btn-secondary" onClick={reset}>
            Atender a otro cliente
          </button>
        </>
      )}
    </div>
  );
}
