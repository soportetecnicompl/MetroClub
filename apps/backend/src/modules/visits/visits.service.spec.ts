import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { VisitsService } from './visits.service';

describe('VisitsService', () => {
  let service: VisitsService;
  let tx: Record<string, Record<string, jest.Mock>>;
  let prisma: Record<string, unknown>;
  let loyaltyService: { getSettings: jest.Mock; grantBenefitsForVisit: jest.Mock; getStampProgress: jest.Mock };
  let walletService: { pushUpdate: jest.Mock; notifyBenefitsUnlocked: jest.Mock };
  let whatsappService: { schedulePostVisitMessage: jest.Mock };

  const validCode = {
    id: 'pc-1',
    code: 'MV-ABCD-EFGH-JK',
    complexId: 'complex-1',
    amount: 150,
    claimedAt: null,
    expiresAt: new Date(Date.now() + 86_400_000),
  };

  beforeEach(() => {
    tx = {
      purchaseCode: {
        findUnique: jest.fn().mockResolvedValue(validCode),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn(),
        create: jest.fn(),
      },
      client: {
        findUnique: jest.fn().mockResolvedValue({ id: 'client-1', isDeleted: false }),
        update: jest.fn().mockResolvedValue({ id: 'client-1', stamps: 5 }),
      },
      visit: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'visit-1' }),
      },
    };
    prisma = { ...tx, $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(tx)), complex: { findUnique: jest.fn() } };
    loyaltyService = {
      getSettings: jest.fn().mockResolvedValue({ purchaseCodeValidityDays: 7 }),
      grantBenefitsForVisit: jest.fn().mockResolvedValue([{ reward: { name: 'Upgrade' }, expiresAt: new Date() }]),
      getStampProgress: jest.fn().mockResolvedValue({}),
    };
    walletService = { pushUpdate: jest.fn(), notifyBenefitsUnlocked: jest.fn() };
    whatsappService = { schedulePostVisitMessage: jest.fn() };
    service = new VisitsService(
      prisma as never,
      loyaltyService as never,
      walletService as never,
      whatsappService as never,
      { get: jest.fn((_: string, d: string) => d) } as never,
    );
  });

  it('quema el código, suma 1 visita con el día de Honduras y otorga beneficios', async () => {
    const result = await service.claimCode('mv-abcd-efgh-jk', 'client-1', 'CLIENTE_QR');

    expect(tx.purchaseCode.findUnique).toHaveBeenCalledWith({ where: { code: 'MV-ABCD-EFGH-JK' } });
    expect(tx.purchaseCode.updateMany).toHaveBeenCalledWith({
      where: { id: 'pc-1', claimedAt: null },
      data: { claimedAt: expect.any(Date), clientId: 'client-1' },
    });
    expect(tx.visit.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ clientId: 'client-1', complexId: 'complex-1', visitDay: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), pointsEarned: 0 }),
    });
    expect(tx.client.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ stamps: { increment: 1 } }) }),
    );
    expect(loyaltyService.grantBenefitsForVisit).toHaveBeenCalledWith(tx, 'client-1', 5, 'visit-1', expect.any(Date));
    expect(walletService.notifyBenefitsUnlocked).toHaveBeenCalled();
    expect(result.benefits).toHaveLength(1);
  });

  it('un código ya usado no suma otra visita', async () => {
    tx.purchaseCode.findUnique.mockResolvedValue({ ...validCode, claimedAt: new Date() });
    await expect(service.claimCode(validCode.code, 'client-1', 'QR')).rejects.toBeInstanceOf(ConflictException);
    expect(tx.visit.create).not.toHaveBeenCalled();
  });

  it('si dos personas escanean a la vez, solo una gana (quemado atómico)', async () => {
    tx.purchaseCode.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.claimCode(validCode.code, 'client-1', 'QR')).rejects.toBeInstanceOf(ConflictException);
    expect(tx.visit.create).not.toHaveBeenCalled();
  });

  it('tope de 1 visita al día: la segunda compra del día no suma (y el código no se quema)', async () => {
    tx.visit.findUnique.mockResolvedValue({ id: 'visit-hoy' });
    await expect(service.claimCode(validCode.code, 'client-1', 'QR')).rejects.toThrow(/máximo 1 visita al día/);
    expect(tx.purchaseCode.updateMany).not.toHaveBeenCalled();
  });

  it('un código vencido no suma', async () => {
    tx.purchaseCode.findUnique.mockResolvedValue({ ...validCode, expiresAt: new Date(Date.now() - 1000) });
    await expect(service.claimCode(validCode.code, 'client-1', 'QR')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('un código inexistente da un mensaje claro', async () => {
    tx.purchaseCode.findUnique.mockResolvedValue(null);
    await expect(service.claimCode('MV-NOPE', 'client-1', 'QR')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('un fallo de Wallet no revierte la visita ya registrada', async () => {
    walletService.pushUpdate.mockRejectedValue(new Error('Google caído'));
    await expect(service.claimCode(validCode.code, 'client-1', 'QR')).resolves.toBeDefined();
  });
});
