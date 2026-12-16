import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ClientsService } from './clients.service';

describe('ClientsService', () => {
  let service: ClientsService;
  let prisma: {
    client: { findUnique: jest.Mock; create: jest.Mock; update: jest.Mock };
    complex: { findUnique: jest.Mock };
    visit: { create: jest.Mock };
    redemption: { findMany: jest.Mock };
    whatsAppMessage: { findMany: jest.Mock };
    $transaction: jest.Mock;
  };
  let loyaltyService: { listClientBenefits: jest.Mock };
  let visitsService: { claimCode: jest.Mock; registerInvoiceVisit: jest.Mock };
  let cardsService: { resolveClient: jest.Mock };
  let walletService: { issuePasses: jest.Mock; pushUpdate: jest.Mock };
  let whatsappService: { schedulePostVisitMessage: jest.Mock };

  beforeEach(() => {
    prisma = {
      client: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
      complex: { findUnique: jest.fn().mockResolvedValue({ id: 'complex-1' }) },
      visit: { create: jest.fn() },
      redemption: { findMany: jest.fn() },
      whatsAppMessage: { findMany: jest.fn() },
      $transaction: jest.fn((ops: unknown[]) => Promise.all(ops)),
    };
    loyaltyService = { listClientBenefits: jest.fn().mockResolvedValue([]) };
    visitsService = { claimCode: jest.fn(), registerInvoiceVisit: jest.fn() };
    cardsService = { resolveClient: jest.fn() };
    walletService = { issuePasses: jest.fn(), pushUpdate: jest.fn() };
    whatsappService = { schedulePostVisitMessage: jest.fn() };

    service = new ClientsService(
      prisma as never,
      loyaltyService as never,
      walletService as never,
      whatsappService as never,
      visitsService as never,
      cardsService as never,
    );
  });

  describe('enroll', () => {
    it('crea un cliente nuevo y emite sus wallet passes (RF-02/RF-03)', async () => {
      prisma.client.findUnique.mockResolvedValue(null);
      const created = { id: 'client-1', name: 'Ana', whatsapp: '+50499999999' };
      prisma.client.create.mockResolvedValue(created);

      const result = await service.enroll({ name: 'Ana', whatsapp: '+50499999999' });

      expect(prisma.client.create).toHaveBeenCalled();
      expect(walletService.issuePasses).toHaveBeenCalledWith('client-1');
      expect(result).toEqual(created);
    });

    it('no vuelve a pedir datos si el cliente ya existe (RF-04)', async () => {
      const existing = { id: 'client-1', name: 'Ana', whatsapp: '+50499999999' };
      prisma.client.findUnique.mockResolvedValue(existing);

      const result = await service.enroll({ name: 'Ana', whatsapp: '+50499999999' });

      expect(prisma.client.create).not.toHaveBeenCalled();
      expect(walletService.issuePasses).not.toHaveBeenCalled();
      expect(result).toEqual(existing);
    });
  });

  describe('registerVisit', () => {
    beforeEach(() => {
      prisma.client.findUnique.mockResolvedValue({ id: 'client-1', isDeleted: false });
    });

    it('suma la visita quemando el QR único del boleto/factura', async () => {
      visitsService.claimCode.mockResolvedValue({ client: { stamps: 4 } });

      await service.registerVisit('client-1', { complexId: 'complex-1', purchaseCode: 'MV-ABCD-EFGH-JK' });

      expect(visitsService.claimCode).toHaveBeenCalledWith('MV-ABCD-EFGH-JK', 'client-1', 'CAJA_QR');
    });

    it('suma la visita con el número de factura que digita el cajero', async () => {
      visitsService.registerInvoiceVisit.mockResolvedValue({ client: { stamps: 4 } });

      await service.registerVisit('client-1', { complexId: 'complex-1', invoiceNumber: 'F-001', amountSpent: 120 }, 'staff-1');

      expect(visitsService.registerInvoiceVisit).toHaveBeenCalledWith(
        'client-1',
        { complexId: 'complex-1', invoiceNumber: 'F-001', amount: 120 },
        'staff-1',
      );
    });

    it('rechaza sumar una visita sin compra que la respalde (ya no hay sellos "a mano")', async () => {
      await expect(service.registerVisit('client-1', { complexId: 'complex-1' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(visitsService.claimCode).not.toHaveBeenCalled();
    });

    it('lanza NotFoundException si el cliente no existe o fue borrado', async () => {
      prisma.client.findUnique.mockResolvedValue(null);

      await expect(
        service.registerVisit('client-x', { complexId: 'complex-1', purchaseCode: 'MV-AAAA' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('lanza BadRequestException con mensaje claro si el complejo no es válido (en vez de un 500 genérico)', async () => {
      prisma.complex.findUnique.mockResolvedValue(null);

      await expect(
        service.registerVisit('client-1', { complexId: '', purchaseCode: 'MV-AAAA' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
