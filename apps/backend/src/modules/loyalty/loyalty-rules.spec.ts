import {
  generateCode,
  hondurasDay,
  hondurasWeekday,
  isLowDemand,
  nextUnlock,
  normalizeCode,
  resolveTier,
  rewardsUnlockedAtVisit,
  verifyRedeemer,
} from './loyalty-rules';

const tiers = [
  { id: 't-bronce', name: 'Bronce', minVisits: 0 },
  { id: 't-plata', name: 'Plata', minVisits: 5 },
  { id: 't-oro', name: 'Oro', minVisits: 12 },
];

const reward = (over: Record<string, unknown>) =>
  ({ id: 'r', name: 'R', isActive: true, tierId: null, everyNVisits: null, ...over }) as {
    id: string;
    name: string;
    isActive: boolean;
    tierId: string | null;
    everyNVisits: number | null;
  };

describe('loyalty-rules', () => {
  describe('hondurasDay / hondurasWeekday', () => {
    it('usa el día de Honduras (UTC-6), no el UTC del servidor', () => {
      // 2026-03-03 03:00 UTC = 2026-03-02 21:00 en Honduras (lunes)
      const date = new Date('2026-03-03T03:00:00Z');
      expect(hondurasDay(date)).toBe('2026-03-02');
      expect(hondurasWeekday(date)).toBe(1);
    });
  });

  describe('resolveTier', () => {
    it('devuelve el nivel actual y el siguiente según las visitas', () => {
      expect(resolveTier(tiers, 0)).toEqual({ current: tiers[0], next: tiers[1] });
      expect(resolveTier(tiers, 7)).toEqual({ current: tiers[1], next: tiers[2] });
      expect(resolveTier(tiers, 30)).toEqual({ current: tiers[2], next: null });
    });
  });

  describe('rewardsUnlockedAtVisit', () => {
    const upgrade = reward({ id: 'upgrade', everyNVisits: 5 });
    const preventa = reward({ id: 'preventa', tierId: 't-oro' });
    const dosXuno = reward({ id: '2x1', everyNVisits: 3, tierId: 't-plata' });
    const all = [upgrade, preventa, dosXuno];

    it('otorga el premio recurrente cada N visitas', () => {
      expect(rewardsUnlockedAtVisit(all, tiers, 5).map((r) => r.id)).toContain('upgrade');
      expect(rewardsUnlockedAtVisit(all, tiers, 10).map((r) => r.id)).toContain('upgrade');
      expect(rewardsUnlockedAtVisit(all, tiers, 7).map((r) => r.id)).not.toContain('upgrade');
    });

    it('otorga el premio de nivel solo una vez, al llegar exactamente al mínimo', () => {
      expect(rewardsUnlockedAtVisit(all, tiers, 12).map((r) => r.id)).toContain('preventa');
      expect(rewardsUnlockedAtVisit(all, tiers, 13).map((r) => r.id)).not.toContain('preventa');
    });

    it('el premio recurrente atado a un nivel solo aplica desde ese nivel', () => {
      expect(rewardsUnlockedAtVisit(all, tiers, 3).map((r) => r.id)).not.toContain('2x1'); // aún Bronce
      expect(rewardsUnlockedAtVisit(all, tiers, 6).map((r) => r.id)).toContain('2x1'); // Plata, múltiplo de 3
    });

    it('ignora premios inactivos', () => {
      expect(rewardsUnlockedAtVisit([reward({ everyNVisits: 1, isActive: false })], tiers, 1)).toEqual([]);
    });
  });

  describe('nextUnlock', () => {
    it('indica en qué visita se desbloquea el próximo beneficio', () => {
      const result = nextUnlock([reward({ id: 'upgrade', name: 'Upgrade', everyNVisits: 5 })], tiers, 7);
      expect(result).toEqual({ reward: expect.objectContaining({ id: 'upgrade' }), atVisit: 10 });
    });
  });

  describe('verifyRedeemer', () => {
    const client = { whatsapp: '+504 9988-1234', dniLast4: '5678' };

    it('acepta los últimos 4 del teléfono o de la identidad', () => {
      expect(verifyRedeemer(client, '1234')).toBe(true);
      expect(verifyRedeemer(client, '5678')).toBe(true);
      expect(verifyRedeemer(client, '0801-1990-05678')).toBe(true);
    });

    it('rechaza datos incorrectos o incompletos (una foto de la tarjeta no basta)', () => {
      expect(verifyRedeemer(client, '0000')).toBe(false);
      expect(verifyRedeemer(client, '123')).toBe(false);
      expect(verifyRedeemer(client, '')).toBe(false);
      expect(verifyRedeemer({ whatsapp: '+50499881234', dniLast4: null }, '0000')).toBe(false);
    });
  });

  describe('isLowDemand', () => {
    it('es baja demanda si la ocupación está en o bajo el umbral', () => {
      expect(isLowDemand({ status: 'SCHEDULED', sold: 20, capacity: 100, maxOccupancyPct: 40 })).toBe(true);
      expect(isLowDemand({ status: 'SCHEDULED', sold: 40, capacity: 100, maxOccupancyPct: 40 })).toBe(true);
      expect(isLowDemand({ status: 'SCHEDULED', sold: 41, capacity: 100, maxOccupancyPct: 40 })).toBe(false);
    });

    it('una función en riesgo (bajo el mínimo de ventas) siempre califica; cancelada nunca', () => {
      expect(isLowDemand({ status: 'AT_RISK', sold: 90, capacity: 100, maxOccupancyPct: 40 })).toBe(true);
      expect(isLowDemand({ status: 'CANCELLED', sold: 0, capacity: 100, maxOccupancyPct: 40 })).toBe(false);
    });

    it('sin butacas configuradas no se puede evaluar → no califica', () => {
      expect(isLowDemand({ status: 'SCHEDULED', sold: 0, capacity: 0, maxOccupancyPct: 40 })).toBe(false);
    });
  });

  describe('códigos', () => {
    it('genera códigos legibles y únicos', () => {
      const code = generateCode('MV');
      expect(code).toMatch(/^MV-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{2}$/);
      expect(new Set(Array.from({ length: 500 }, () => generateCode('MV'))).size).toBe(500);
    });

    it('normaliza lo escaneado: URL con ?c=, minúsculas y espacios', () => {
      expect(normalizeCode('https://club.metro.hn/sumar?c=mv-abcd-efgh-jk')).toBe('MV-ABCD-EFGH-JK');
      expect(normalizeCode('  mv-abcd efgh ')).toBe('MV-ABCDEFGH');
    });
  });
});
