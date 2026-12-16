'use client';

import { useEffect, useState } from 'react';
import { authFetch, describeError, downloadFile } from '@/lib/api';

interface RewardRow {
  rewardId: string;
  name: string;
  unitStandaloneValue: number;
  missingStandaloneValue: boolean;
  outstandingCount: number;
  outstandingValue: number;
  outstandingCost: number;
  historicalRedeemed: number;
  historicalExpired: number;
  redemptionRate: number | null;
  redemptionRateUsed: number;
  expectedLiability: number;
  inProgressValue: number;
}

interface Report {
  asOf: string;
  period: { from: string; to: string };
  totals: {
    outstandingCount: number;
    outstandingValue: number;
    outstandingCost: number;
    expectedLiability: number;
    inProgressValue: number;
    historicalRedemptionRate: number | null;
  };
  movement: {
    grantedCount: number;
    grantedValue: number;
    redeemedCount: number;
    redeemedValue: number;
    expiredCount: number;
    expiredValue: number;
  };
  rewards: RewardRow[];
  warnings: string[];
}

const L = (n: number) => `L. ${n.toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const toInput = (d: Date) => d.toISOString().slice(0, 10);

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: '1 1 200px' }}>
      <span className="kicker" style={{ color: 'var(--black-60)' }}>{label}</span>
      <span style={{ fontSize: 24, fontWeight: 700 }}>{value}</span>
      {hint && <span style={{ fontSize: 12, color: 'var(--black-60)' }}>{hint}</span>}
    </div>
  );
}

/** NIIF 15: insumos para que el contador calcule el ingreso diferido del programa. */
export default function DeferredRevenuePage() {
  const now = new Date();
  const [from, setFrom] = useState(toInput(new Date(now.getFullYear(), now.getMonth(), 1)));
  const [to, setTo] = useState(toInput(now));
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);

  const query = `from=${from}&to=${to}T23:59:59`;

  useEffect(() => {
    authFetch<Report>(`/reports/deferred-revenue?${query}`)
      .then(setReport)
      .catch((err) => setError(describeError(err, 'No se pudo cargar el reporte')));
  }, [query]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <h1>Ingreso diferido (NIIF 15)</h1>
        <span style={{ fontSize: 14, color: 'var(--black-60)', maxWidth: 820 }}>
          Los beneficios futuros son una obligación de desempeño: parte de la venta se difiere hasta que el beneficio se
          canjea o vence. Este reporte da los insumos; la política contable y el asiento los define el contador.
        </span>
      </div>
      {error && <p className="error-text">{error}</p>}

      <div style={{ display: 'flex', gap: 12, alignItems: 'end', flexWrap: 'wrap' }}>
        <label>
          Desde
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          Hasta
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <button
          className="btn-secondary"
          onClick={() => downloadFile(`/reports/deferred-revenue/export?${query}`, `ingreso-diferido-${to}.csv`).catch((err) => setError(describeError(err, 'No se pudo descargar')))}
        >
          Descargar CSV para contabilidad
        </button>
      </div>

      {report && (
        <>
          {report.warnings.length > 0 && (
            <div className="card" style={{ background: 'var(--error-10)', color: 'var(--error-150)', fontSize: 13 }}>
              {report.warnings.map((w) => (
                <div key={w}>⚠ {w}</div>
              ))}
            </div>
          )}

          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <Stat
              label="Pasivo vigente (precio público)"
              value={L(report.totals.outstandingValue)}
              hint={`${report.totals.outstandingCount} beneficios sin canjear`}
            />
            <Stat
              label="Pasivo esperado"
              value={L(report.totals.expectedLiability)}
              hint={`× tasa de canje ${report.totals.historicalRedemptionRate ?? 100}%${report.totals.historicalRedemptionRate == null ? ' (sin historial: 100%)' : ''}`}
            />
            <Stat label="Derechos en formación" value={L(report.totals.inProgressValue)} hint="Progreso parcial hacia el próximo beneficio (informativo)" />
            <Stat label="Costo real si se canjea todo" value={L(report.totals.outstandingCost)} hint="Lo que le costaría a Metro" />
          </div>

          <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h2>Movimiento del periodo</h2>
            <table>
              <thead>
                <tr>
                  <th>Concepto</th>
                  <th>Cantidad</th>
                  <th>Valor (precio público)</th>
                  <th>Efecto contable sugerido</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Beneficios otorgados</td>
                  <td>{report.movement.grantedCount}</td>
                  <td>{L(report.movement.grantedValue)}</td>
                  <td>Aumenta el ingreso diferido</td>
                </tr>
                <tr>
                  <td>Beneficios canjeados</td>
                  <td>{report.movement.redeemedCount}</td>
                  <td>{L(report.movement.redeemedValue)}</td>
                  <td>Se reconoce como ingreso</td>
                </tr>
                <tr>
                  <td>Beneficios vencidos (breakage)</td>
                  <td>{report.movement.expiredCount}</td>
                  <td>{L(report.movement.expiredValue)}</td>
                  <td>Se libera / reconoce como ingreso</td>
                </tr>
              </tbody>
            </table>
          </section>

          <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h2>Detalle por beneficio</h2>
            <table>
              <thead>
                <tr>
                  <th>Beneficio</th>
                  <th>Precio público</th>
                  <th>Vigentes</th>
                  <th>Valor vigente</th>
                  <th>Canjeados / vencidos</th>
                  <th>Tasa de canje</th>
                  <th>Pasivo esperado</th>
                  <th>En formación</th>
                </tr>
              </thead>
              <tbody>
                {report.rewards.map((r) => (
                  <tr key={r.rewardId}>
                    <td>{r.name}</td>
                    <td>
                      {L(r.unitStandaloneValue)}
                      {r.missingStandaloneValue && ' ⚠'}
                    </td>
                    <td>{r.outstandingCount}</td>
                    <td>{L(r.outstandingValue)}</td>
                    <td>
                      {r.historicalRedeemed} / {r.historicalExpired}
                    </td>
                    <td>{r.redemptionRate == null ? `— (usa ${r.redemptionRateUsed}%)` : `${r.redemptionRate}%`}</td>
                    <td>{L(r.expectedLiability)}</td>
                    <td>{L(r.inProgressValue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </div>
  );
}
