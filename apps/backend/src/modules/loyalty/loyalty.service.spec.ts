import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { LoyaltyService } from './loyalty.service';

describe('LoyaltyService', () => {
  let service: LoyaltyService;
  let prisma: Record<string, Record<string, jest.Mock>> & { $transaction: jest.Mock };
  let walletService: { pushRedemptionUpdate: jest.Mock };

  const baseBenefit = (over: Record<string, unknown> = {}, rewardOver: Record<string, unknown> = {}) => ({
    id: 'benefit-1',
    clientId: 'client-1',
    rewardId: 'reward-1',
    status: 'AVAILABLE',
    expiresAt: new Date(Date.now() + 86_400_000),
    costAtGrant: 40,
    client: { id: 'client-1', whatsapp: '+50499881234', dniLast4: null, isDeleted: false },
    reward: { id: 'reward-1', name: 'Upgrade de combo', monetaryValue: 40, lowDemandOnly: false, allowedWeekdays: [], ...rewardOver },
    ...over,
  });

  beforeEach(() => {
    prisma = {
      loyaltyRule: { findFirst: jest.fn().mockResolvedValue(null) },
      tier: { findMany: jest.fn().mockResolvedValue([]) },
      reward: { findMany: jest.fn().mockResolvedValue([]) },
      clientBenefit: {
        findUnique: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockImplementation((args) => Promise.resolve({ id: 'new', ...args.data, reward: { name: 'X' } })),
      },
      auditLog: { count: jest.fn().mockResolvedValue(0), create: jest.fn() },
      redemption: { create: jest.fn().mockResolvedValue({ id: 'redemption-1' }) },
      showtime: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn(),
    } as never;
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    walletService = { pushRedemptionUpdate: jest.fn().mockResolvedValue(undefined) };
    service = new LoyaltyService(prisma as never, walletService as never);
  });

  describe('grantBenefitsForVisit', () => {
    it('otorga el beneficio con vencimiento a 30 días y congela su valor (NIIF 15)', async () => {
      prisma.reward.findMany.mockResolvedValue([
        { id: 'upgrade', name: 'Upgrade', isActive: true, tierId: null, everyNVisits: 5, validityDays: null, standaloneValue: 60, monetaryValue: 25 },
      ]);
      const now = new Date('2026-12-01T18:00:00Z');

      const granted = await service.grantBenefitsForVisit(prisma as never, 'client-1', 5, 'visit-5', now);

      expect(granted).toHaveLength(1);
      expect(prisma.clientBenefit.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            clientId: 'client-1',
            rewardId: 'upgrade',
            grantVisitId: 'visit-5',
            expiresAt: new Date('2026-12-31T18:00:00Z'),
            standaloneValueAtGrant: 60,
            costAtGrant: 25,
          }),
        }),
      );
    });

    it('no otorga nada si la visita no desbloquea ningún beneficio', async () => {
      prisma.reward.findMany.mockResolvedValue([
        { id: 'upgrade', isActive: true, tierId: null, everyNVisits: 5, validityDays: null },
      ]);
      const granted = await service.grantBenefitsForVisit(prisma as never, 'client-1', 4, 'visit-4');
      expect(granted).toHaveLength(0);
    });
  });

  describe('redeemBenefit', () => {
    it('canjea con la verificación correcta y registra el costo real', async () => {
      prisma.clientBenefit.findUnique.mockResolvedValue(baseBenefit());

      const result = await service.redeemBenefit('benefit-1', { verification: '1234', complexId: 'complex-1' }, 'staff-1');

      expect(prisma.clientBenefit.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'benefit-1', status: 'AVAILABLE' } }),
      );
      expect(prisma.redemption.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ costAtRedemption: 40, status: 'REDEEMED' }) }),
      );
      expect(walletService.pushRedemptionUpdate).toHaveBeenCalled();
      expect(result.rewardName).toBe('Upgrade de combo');
    });

    it('rechaza y deja registro si el dato de verificación no coincide', async () => {
      prisma.clientBenefit.findUnique.mockResolvedValue(baseBenefit());

      await expect(service.redeemBenefit('benefit-1', { verification: '9999' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ action: 'REDEEM_VERIFICATION_FAILED' }) }),
      );
      expect(prisma.redemption.create).not.toHaveBeenCalled();
    });

    it('bloquea el canje tras 5 intentos fallidos en una hora', async () => {
      prisma.clientBenefit.findUnique.mockResolvedValue(baseBenefit());
      prisma.auditLog.count.mockResolvedValue(5);

      await expect(service.redeemBenefit('benefit-1', { verification: '1234' })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('rechaza un beneficio vencido y lo marca como EXPIRED', async () => {
      prisma.clientBenefit.findUnique.mockResolvedValue(baseBenefit({ expiresAt: new Date(Date.now() - 1000) }));

      await expect(service.redeemBenefit('benefit-1', { verification: '1234' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.clientBenefit.update).toHaveBeenCalledWith({ where: { id: 'benefit-1' }, data: { status: 'EXPIRED' } });
    });

    it('rechaza un beneficio ya canjeado', async () => {
      prisma.clientBenefit.findUnique.mockResolvedValue(baseBenefit({ status: 'REDEEMED' }));
      await expect(service.redeemBenefit('benefit-1', { verification: '1234' })).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('un beneficio "solo baja demanda" exige elegir función', async () => {
      prisma.clientBenefit.findUnique.mockResolvedValue(baseBenefit({}, { lowDemandOnly: true }));
      await expect(service.redeemBenefit('benefit-1', { verification: '1234' })).rejects.toThrow(/baja demanda/);
    });

    it('rechaza una función con alta ocupación', async () => {
      prisma.clientBenefit.findUnique.mockResolvedValue(baseBenefit({}, { lowDemandOnly: true }));
      const startsAt = new Date(Date.now() + 60 * 60_000);
      prisma.showtime.findUnique.mockResolvedValue({ id: 'show-1', complexId: 'complex-1' });
      prisma.showtime.findMany.mockResolvedValue([
        {
          id: 'show-1',
          startsAt,
          status: 'SCHEDULED',
          format: 'D2',
          movie: { title: 'Estreno' },
          screen: { name: 'Sala 1', _count: { seats: 100 } },
          _count: { tickets: 80 },
        },
      ]);

      await expect(
        service.redeemBenefit('benefit-1', { verification: '1234', showtimeId: 'show-1' }),
      ).rejects.toThrow(/no es de baja demanda/);
    });

    it('acepta una función de baja demanda', async () => {
      prisma.clientBenefit.findUnique.mockResolvedValue(baseBenefit({}, { lowDemandOnly: true }));
      const startsAt = new Date(Date.now() + 60 * 60_000);
      prisma.showtime.findUnique.mockResolvedValue({ id: 'show-1', complexId: 'complex-1' });
      prisma.showtime.findMany.mockResolvedValue([
        {
          id: 'show-1',
          startsAt,
          status: 'SCHEDULED',
          format: 'D2',
          movie: { title: 'Película de martes' },
          screen: { name: 'Sala 1', _count: { seats: 100 } },
          _count: { tickets: 10 },
        },
      ]);

      // Si la función de prueba cae "mañana" en hora de Honduras, no es de hoy: se omite la aserción.
      const { hondurasDay } = await import('./loyalty-rules');
      if (hondurasDay(startsAt) !== hondurasDay()) return;

      await service.redeemBenefit('benefit-1', { verification: '1234', showtimeId: 'show-1' });
      expect(prisma.redemption.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ complexId: 'complex-1' }) }),
      );
    });

    it('respeta el día de la semana permitido (p. ej. 2x1 solo martes)', async () => {
      const { hondurasWeekday } = await import('./loyalty-rules');
      const otherDay = (hondurasWeekday() + 1) % 7;
      prisma.clientBenefit.findUnique.mockResolvedValue(baseBenefit({}, { allowedWeekdays: [otherDay] }));

      await expect(service.redeemBenefit('benefit-1', { verification: '1234' })).rejects.toThrow(/solo se canjea los días/);
    });
  });
});
