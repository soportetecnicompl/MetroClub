'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { authFetch, describeError } from '@/lib/api';

interface LoyaltyRule {
  id: string;
  name: string;
  isActive: boolean;
  benefitValidityDays: number;
  lowDemandMaxOccupancyPct: number;
  purchaseCodeValidityDays: number;
}

interface Tier {
  id: string;
  name: string;
  minVisits: number;
  description: string | null;
  color: string | null;
  isActive: boolean;
}

interface Reward {
  id: string;
  name: string;
  description: string | null;
  tierId: string | null;
  tier: { id: string; name: string; minVisits: number } | null;
  everyNVisits: number | null;
  validityDays: number | null;
  lowDemandOnly: boolean;
  allowedWeekdays: number[];
  monetaryValue: string | null;
  standaloneValue: string | null;
  isActive: boolean;
}

const WEEKDAYS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

const emptyReward = {
  name: '',
  description: '',
  mode: 'every' as 'every' | 'tier',
  tierId: '',
  everyNVisits: '5',
  validityDays: '',
  lowDemandOnly: false,
  allowedWeekdays: [] as number[],
  monetaryValue: '',
  standaloneValue: '',
};

const money = (value: string | null) => (value != null ? `L. ${Number(value).toFixed(2)}` : '—');

export default function LoyaltyPage() {
  const [rule, setRule] = useState<LoyaltyRule | null>(null);
  const [settings, setSettings] = useState({ benefitValidityDays: 30, lowDemandMaxOccupancyPct: 40, purchaseCodeValidityDays: 7 });
  const [tiers, setTiers] = useState<Tier[]>([]);
  const [rewards, setRewards] = useState<Reward[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [tierForm, setTierForm] = useState({ name: '', minVisits: '', color: '#A8A9AD', description: '' });
  const [editingTierId, setEditingTierId] = useState<string | null>(null);

  const [rewardForm, setRewardForm] = useState(emptyReward);
  const [editingRewardId, setEditingRewardId] = useState<string | null>(null);

  const fail = (err: unknown, msg: string) => setError(describeError(err, msg));

  const load = async () => {
    try {
      const [rules, tierList, rewardList] = await Promise.all([
        authFetch<LoyaltyRule[]>('/loyalty/rules'),
        authFetch<Tier[]>('/loyalty/tiers?includeInactive=true'),
        authFetch<Reward[]>('/loyalty/rewards?includeInactive=true'),
      ]);
      const active = rules.find((r) => r.isActive) ?? null;
      setRule(active);
      if (active) {
        setSettings({
          benefitValidityDays: active.benefitValidityDays,
          lowDemandMaxOccupancyPct: active.lowDemandMaxOccupancyPct,
          purchaseCodeValidityDays: active.purchaseCodeValidityDays,
        });
      }
      setTiers(tierList);
      setRewards(rewardList);
    } catch (err) {
      fail(err, 'No se pudo cargar la configuración');
    }
  };

  useEffect(() => {
    load();
  }, []);

  const saveSettings = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      if (rule) {
        await authFetch(`/loyalty/rules/${rule.id}`, { method: 'PATCH', body: JSON.stringify(settings) });
      } else {
        await authFetch('/loyalty/rules', { method: 'POST', body: JSON.stringify({ name: 'Regla MetroClub', ...settings }) });
      }
      setNotice('Configuración guardada');
      load();
    } catch (err) {
      fail(err, 'No se pudo guardar la configuración');
    }
  };

  const saveTier = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const body = {
      name: tierForm.name,
      minVisits: Number(tierForm.minVisits),
      color: tierForm.color || undefined,
      description: tierForm.description || undefined,
    };
    try {
      if (editingTierId) await authFetch(`/loyalty/tiers/${editingTierId}`, { method: 'PATCH', body: JSON.stringify(body) });
      else await authFetch('/loyalty/tiers', { method: 'POST', body: JSON.stringify(body) });
      setTierForm({ name: '', minVisits: '', color: '#A8A9AD', description: '' });
      setEditingTierId(null);
      load();
    } catch (err) {
      fail(err, 'No se pudo guardar el nivel');
    }
  };

  const toggleTier = async (tier: Tier) => {
    try {
      if (tier.isActive) await authFetch(`/loyalty/tiers/${tier.id}`, { method: 'DELETE' });
      else await authFetch(`/loyalty/tiers/${tier.id}`, { method: 'PATCH', body: JSON.stringify({ isActive: true }) });
      load();
    } catch (err) {
      fail(err, 'No se pudo cambiar el nivel');
    }
  };

  const editReward = (reward: Reward) => {
    setEditingRewardId(reward.id);
    setRewardForm({
      name: reward.name,
      description: reward.description ?? '',
      mode: reward.everyNVisits ? 'every' : 'tier',
      tierId: reward.tierId ?? '',
      everyNVisits: reward.everyNVisits ? String(reward.everyNVisits) : '',
      validityDays: reward.validityDays ? String(reward.validityDays) : '',
      lowDemandOnly: reward.lowDemandOnly,
      allowedWeekdays: reward.allowedWeekdays,
      monetaryValue: reward.monetaryValue != null ? String(Number(reward.monetaryValue)) : '',
      standaloneValue: reward.standaloneValue != null ? String(Number(reward.standaloneValue)) : '',
    });
    window.scrollTo({ top: document.getElementById('reward-form')?.offsetTop ?? 0, behavior: 'smooth' });
  };

  const saveReward = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const f = rewardForm;
    const body = {
      name: f.name,
      description: f.description || undefined,
      tierId: f.tierId || null,
      everyNVisits: f.mode === 'every' && f.everyNVisits ? Number(f.everyNVisits) : null,
      validityDays: f.validityDays ? Number(f.validityDays) : null,
      lowDemandOnly: f.lowDemandOnly,
      allowedWeekdays: f.allowedWeekdays,
      monetaryValue: f.monetaryValue ? Number(f.monetaryValue) : null,
      standaloneValue: f.standaloneValue ? Number(f.standaloneValue) : null,
    };
    if (f.mode === 'tier' && !f.tierId) return setError('Selecciona el nivel que desbloquea este beneficio');
    try {
      if (editingRewardId) await authFetch(`/loyalty/rewards/${editingRewardId}`, { method: 'PATCH', body: JSON.stringify(body) });
      else await authFetch('/loyalty/rewards', { method: 'POST', body: JSON.stringify(body) });
      setRewardForm(emptyReward);
      setEditingRewardId(null);
      load();
    } catch (err) {
      fail(err, 'No se pudo guardar el beneficio');
    }
  };

  const toggleReward = async (reward: Reward) => {
    try {
      if (reward.isActive) await authFetch(`/loyalty/rewards/${reward.id}`, { method: 'DELETE' });
      else await authFetch(`/loyalty/rewards/${reward.id}`, { method: 'PATCH', body: JSON.stringify({ isActive: true }) });
      load();
    } catch (err) {
      fail(err, 'No se pudo cambiar el beneficio');
    }
  };

  const describeTrigger = (reward: Reward) => {
    if (reward.everyNVisits) {
      return `Cada ${reward.everyNVisits} visitas${reward.tier ? ` (desde ${reward.tier.name})` : ''}`;
    }
    return reward.tier ? `Al llegar a ${reward.tier.name} (${reward.tier.minVisits} visitas)` : '—';
  };

  const activeTiers = tiers.filter((t) => t.isActive);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <h1>Lealtad</h1>
        <span style={{ fontSize: 14, color: 'var(--black-60)' }}>
          El cliente junta <strong>visitas</strong> (no dinero). Cada visita viene de una compra real, sube de nivel y
          desbloquea beneficios en especie que vencen.
        </span>
      </div>
      {error && <p className="error-text">{error}</p>}
      {notice && <p style={{ color: 'var(--success-150)' }}>{notice}</p>}

      <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <h2>Reglas del programa</h2>
        <form onSubmit={saveSettings} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, alignItems: 'end' }}>
          <label>
            Vigencia de beneficios (días)
            <input type="number" min={1} max={365} required value={settings.benefitValidityDays} onChange={(e) => setSettings({ ...settings, benefitValidityDays: Number(e.target.value) })} />
          </label>
          <label>
            Baja demanda: ocupación máxima (%)
            <input type="number" min={0} max={100} required value={settings.lowDemandMaxOccupancyPct} onChange={(e) => setSettings({ ...settings, lowDemandMaxOccupancyPct: Number(e.target.value) })} />
          </label>
          <label>
            Días para escanear el QR de la compra
            <input type="number" min={1} max={90} required value={settings.purchaseCodeValidityDays} onChange={(e) => setSettings({ ...settings, purchaseCodeValidityDays: Number(e.target.value) })} />
          </label>
          <button type="submit" className="btn-primary">
            Guardar reglas
          </button>
        </form>
        <span style={{ fontSize: 12, color: 'var(--black-60)' }}>
          Fijo por seguridad: 1 visita máxima por cliente por día, y cada QR de boleto/factura se quema al usarse. Ya no
          existen puntos por gasto.
        </span>
      </section>

      <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <h2>Niveles</h2>
        <form onSubmit={saveTier} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
          <input placeholder="Nombre (ej. Plata)" required value={tierForm.name} onChange={(e) => setTierForm({ ...tierForm, name: e.target.value })} />
          <input type="number" min={0} placeholder="Visitas mínimas" required value={tierForm.minVisits} onChange={(e) => setTierForm({ ...tierForm, minVisits: e.target.value })} />
          <input type="color" value={tierForm.color} onChange={(e) => setTierForm({ ...tierForm, color: e.target.value })} style={{ width: 48, padding: 2 }} />
          <input placeholder="Descripción (opcional)" value={tierForm.description} onChange={(e) => setTierForm({ ...tierForm, description: e.target.value })} />
          <button type="submit" className="btn-primary">
            {editingTierId ? 'Guardar nivel' : 'Agregar nivel'}
          </button>
          {editingTierId && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setEditingTierId(null);
                setTierForm({ name: '', minVisits: '', color: '#A8A9AD', description: '' });
              }}
            >
              Cancelar
            </button>
          )}
        </form>
        <table>
          <thead>
            <tr>
              <th>Nivel</th>
              <th>Desde</th>
              <th>Descripción</th>
              <th>Estado</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {tiers.map((tier) => (
              <tr key={tier.id}>
                <td>
                  <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 10, background: tier.color ?? '#ccc', marginRight: 8 }} />
                  {tier.name}
                </td>
                <td>{tier.minVisits} visitas</td>
                <td>{tier.description ?? '—'}</td>
                <td>
                  <span className="badge">{tier.isActive ? 'Activo' : 'Inactivo'}</span>
                </td>
                <td style={{ display: 'flex', gap: 8 }}>
                  <button
                    className="btn-secondary"
                    style={{ padding: '6px 12px' }}
                    onClick={() => {
                      setEditingTierId(tier.id);
                      setTierForm({ name: tier.name, minVisits: String(tier.minVisits), color: tier.color ?? '#A8A9AD', description: tier.description ?? '' });
                    }}
                  >
                    Editar
                  </button>
                  <button className="btn-secondary" style={{ padding: '6px 12px' }} onClick={() => toggleTier(tier)}>
                    {tier.isActive ? 'Desactivar' : 'Reactivar'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }} id="reward-form">
        <h2>Beneficios</h2>
        <form onSubmit={saveReward} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, alignItems: 'end' }}>
          <label>
            Nombre
            <input required placeholder="Ej. Upgrade de combo" value={rewardForm.name} onChange={(e) => setRewardForm({ ...rewardForm, name: e.target.value })} />
          </label>
          <label>
            Descripción
            <input placeholder="Lo que ve el cliente" value={rewardForm.description} onChange={(e) => setRewardForm({ ...rewardForm, description: e.target.value })} />
          </label>
          <label>
            ¿Cuándo se otorga?
            <select value={rewardForm.mode} onChange={(e) => setRewardForm({ ...rewardForm, mode: e.target.value as 'every' | 'tier' })}>
              <option value="every">Cada N visitas</option>
              <option value="tier">Una vez, al alcanzar un nivel</option>
            </select>
          </label>
          {rewardForm.mode === 'every' && (
            <label>
              Cada cuántas visitas
              <input type="number" min={1} required value={rewardForm.everyNVisits} onChange={(e) => setRewardForm({ ...rewardForm, everyNVisits: e.target.value })} />
            </label>
          )}
          <label>
            {rewardForm.mode === 'tier' ? 'Nivel' : 'Desde el nivel (opcional)'}
            <select value={rewardForm.tierId} onChange={(e) => setRewardForm({ ...rewardForm, tierId: e.target.value })}>
              <option value="">{rewardForm.mode === 'tier' ? 'Selecciona…' : 'Cualquier nivel'}</option>
              {activeTiers.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.minVisits} visitas)
                </option>
              ))}
            </select>
          </label>
          <label>
            Vigencia (días)
            <input type="number" min={1} max={365} placeholder={`${settings.benefitValidityDays} (por defecto)`} value={rewardForm.validityDays} onChange={(e) => setRewardForm({ ...rewardForm, validityDays: e.target.value })} />
          </label>
          <label>
            Costo para Metro (L.)
            <input type="number" min={0} step="0.01" placeholder="Para ROI" value={rewardForm.monetaryValue} onChange={(e) => setRewardForm({ ...rewardForm, monetaryValue: e.target.value })} />
          </label>
          <label>
            Precio normal al público (L.)
            <input type="number" min={0} step="0.01" placeholder="Para NIIF 15" value={rewardForm.standaloneValue} onChange={(e) => setRewardForm({ ...rewardForm, standaloneValue: e.target.value })} />
          </label>
          <label style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" checked={rewardForm.lowDemandOnly} onChange={(e) => setRewardForm({ ...rewardForm, lowDemandOnly: e.target.checked })} style={{ width: 18, height: 18 }} />
            Solo en funciones de baja demanda
          </label>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 14, fontWeight: 600 }}>Días permitidos (vacío = todos)</span>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              {WEEKDAYS.map((label, day) => {
                const on = rewardForm.allowedWeekdays.includes(day);
                return (
                  <button
                    type="button"
                    key={day}
                    className={on ? 'btn-primary' : 'btn-secondary'}
                    style={{ padding: '4px 8px', fontSize: 12 }}
                    onClick={() =>
                      setRewardForm({
                        ...rewardForm,
                        allowedWeekdays: on ? rewardForm.allowedWeekdays.filter((d) => d !== day) : [...rewardForm.allowedWeekdays, day].sort(),
                      })
                    }
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" className="btn-primary">
              {editingRewardId ? 'Guardar cambios' : 'Crear beneficio'}
            </button>
            {editingRewardId && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setEditingRewardId(null);
                  setRewardForm(emptyReward);
                }}
              >
                Cancelar
              </button>
            )}
          </div>
        </form>

        <table>
          <thead>
            <tr>
              <th>Beneficio</th>
              <th>Se otorga</th>
              <th>Condiciones</th>
              <th>Vigencia</th>
              <th>Costo</th>
              <th>Precio público</th>
              <th>Estado</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rewards.map((reward) => (
              <tr key={reward.id}>
                <td>{reward.name}</td>
                <td>{describeTrigger(reward)}</td>
                <td>
                  {[
                    reward.lowDemandOnly ? 'Baja demanda' : null,
                    reward.allowedWeekdays.length ? reward.allowedWeekdays.map((d) => WEEKDAYS[d]).join(', ') : null,
                  ]
                    .filter(Boolean)
                    .join(' · ') || '—'}
                </td>
                <td>{reward.validityDays ?? settings.benefitValidityDays} días</td>
                <td>{money(reward.monetaryValue)}</td>
                <td>{money(reward.standaloneValue)}</td>
                <td>
                  <span className="badge">{reward.isActive ? 'Activo' : 'Inactivo'}</span>
                </td>
                <td style={{ display: 'flex', gap: 8 }}>
                  <button className="btn-secondary" style={{ padding: '6px 12px' }} onClick={() => editReward(reward)}>
                    Editar
                  </button>
                  <button className="btn-secondary" style={{ padding: '6px 12px' }} onClick={() => toggleReward(reward)}>
                    {reward.isActive ? 'Desactivar' : 'Reactivar'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
