import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { OnlineOrdersService } from './online-orders.service';
import { N1coApiError, type PaymentIntent } from './n1co.client';
import { hashAccessToken } from './online-tokens';

const ORDER_ID = 'a'.repeat(32);

function order(overrides: Record<string, unknown> = {}) {
  return {
    id: ORDER_ID,
    code: 'MC-ABCDEF',
    showtimeId: 'show-1',
    complexId: 'cx-1',
    status: 'PENDING_PAYMENT',
    seatIds: ['seat-1', 'seat-2'],
    quantity: 2,
    unitPrice: new Prisma.Decimal(120),
    discountPerSeat: new Prisma.Decimal(0),
    total: new Prisma.Decimal(240),
    currency: 'HNL',
    customerName: 'Ana López',
    customerEmail: 'ana@example.com',
    customerPhone: '+50499999999',
    clientId: null,
    accessTokenHash: hashAccessToken('token-de-acceso-suficientemente-largo'),
    paymentIntentId: 'pi_123',
    intentToken: 'pi_123_token_x',
    acceptedRiskAt: null,
    expiresAt: new Date(Date.now() + 60_000),
    ...overrides,
  };
}

function intent(overrides: Partial<PaymentIntent> = {}): PaymentIntent {
  return {
    id: 'pi_123',
    object: 'payment_intent',
    status: 'succeeded',
    amount: 24000,
    currency: 'HNL',
    reference: ORDER_ID,
    metadata: {},
    last_error: null,
    attempts_remaining: 3,
    authorization_code: '123456',
    order_id: '999',
    cancellation_reason: null,
    refund: null,
    expires_at: new Date().toISOString(),
    ...overrides,
  };
}

describe('OnlineOrdersService', () => {
  let prisma: Record<string, any>;
  let n1co: Record<string, jest.Mock>;
  let visits: Record<string, jest.Mock>;
  let audit: { log: jest.Mock };
  let service: OnlineOrdersService;

  beforeEach(() => {
    prisma = {
      onlineOrder: {
        findUnique: jest.fn(),
        findUniqueOrThrow: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      showtime: { findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'show-1', complexId: 'cx-1' }) },
      seatHold: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
      ticket: { create: jest.fn().mockResolvedValue({}), count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
      paymentWebhookEvent: { create: jest.fn().mockResolvedValue({}), findUnique: jest.fn(), update: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn((cb: (tx: unknown) => unknown) => cb(prisma)),
    };
    n1co = {
      retrievePaymentIntent: jest.fn(),
      cancelPaymentIntent: jest.fn(),
      createRefund: jest.fn(),
      retrieveRefund: jest.fn(),
    };
    visits = {
      issueCode: jest.fn().mockImplementation(() => Promise.resolve({ code: `MV-${Math.random()}` })),
      claimCode: jest.fn().mockResolvedValue({}),
      claimUrl: jest.fn(),
    };
    audit = { log: jest.fn().mockResolvedValue({}) };
    const ticketQr = { sign: jest.fn().mockReturnValue('qr') };
    service = new OnlineOrdersService(prisma as never, n1co as never, {} as never, ticketQr as never, visits as never, audit as never, {} as never);
  });

  describe('fulfill (entregar boletos de un pago aprobado)', () => {
    it('convierte las butacas apartadas y emite un boleto con QR por butaca', async () => {
      prisma.onlineOrder.findUnique.mockResolvedValue(order());
      await service.fulfill(ORDER_ID, intent());

      expect(prisma.onlineOrder.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: ORDER_ID, status: 'PENDING_PAYMENT' }, data: expect.objectContaining({ status: 'PAID' }) }),
      );
      expect(prisma.seatHold.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ heldBy: `online:${ORDER_ID}`, status: 'HELD' }) }),
      );
      expect(prisma.ticket.create).toHaveBeenCalledTimes(2);
      expect(prisma.ticket.create.mock.calls[0][0].data).toMatchObject({ channel: 'ONLINE', onlineOrderId: ORDER_ID, price: 120 });
    });

    it('es idempotente: si otro proceso ya la marcó pagada no crea boletos otra vez', async () => {
      prisma.onlineOrder.findUnique.mockResolvedValue(order());
      prisma.onlineOrder.updateMany.mockResolvedValue({ count: 0 });
      await service.fulfill(ORDER_ID, intent());
      expect(prisma.ticket.create).not.toHaveBeenCalled();
    });

    it('no entrega boletos si el monto cobrado no coincide: queda en revisión', async () => {
      prisma.onlineOrder.findUnique.mockResolvedValue(order());
      await service.fulfill(ORDER_ID, intent({ amount: 100 }));
      expect(prisma.ticket.create).not.toHaveBeenCalled();
      expect(prisma.onlineOrder.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'NEEDS_REVIEW' }) }));
    });

    it('no entrega boletos si la referencia es de otra orden', async () => {
      prisma.onlineOrder.findUnique.mockResolvedValue(order());
      await service.fulfill(ORDER_ID, intent({ reference: 'b'.repeat(32) }));
      expect(prisma.ticket.create).not.toHaveBeenCalled();
    });

    it('si se cobró pero las butacas ya no estaban, reembolsa automáticamente', async () => {
      prisma.onlineOrder.findUnique.mockResolvedValue(order());
      prisma.seatHold.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 });
      n1co.createRefund.mockResolvedValue({ id: 're_1', status: 'succeeded' });

      await service.fulfill(ORDER_ID, intent());

      expect(n1co.createRefund).toHaveBeenCalledWith('pi_123', expect.any(String), expect.any(Object));
      expect(prisma.onlineOrder.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'NEEDS_REVIEW' }) }));
    });
  });

  describe('barrido de órdenes vencidas', () => {
    it('cancela el pago en n1co y solo entonces libera las butacas', async () => {
      prisma.onlineOrder.findMany.mockResolvedValueOnce([order({ expiresAt: new Date(Date.now() - 1000) })]).mockResolvedValue([]);
      n1co.cancelPaymentIntent.mockResolvedValue(intent({ status: 'canceled' }));
      prisma.onlineOrder.findUniqueOrThrow.mockResolvedValue(order());

      const result = await service.sweepExpired();

      expect(result.closed).toBe(1);
      expect(prisma.seatHold.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'RELEASED' } }));
    });

    it('si el pago se aprobó justo antes de vencer, entrega los boletos en vez de liberar', async () => {
      const expired = order({ expiresAt: new Date(Date.now() - 1000) });
      prisma.onlineOrder.findMany.mockResolvedValueOnce([expired]).mockResolvedValue([]);
      prisma.onlineOrder.findUnique.mockResolvedValue(expired);
      n1co.cancelPaymentIntent.mockRejectedValue(new N1coApiError(409, 'payment_intent_unexpected_state', 'succeeded'));
      n1co.retrievePaymentIntent.mockResolvedValue(intent());

      const result = await service.sweepExpired();

      expect(result.paid).toBe(1);
      expect(prisma.ticket.create).toHaveBeenCalledTimes(2);
      expect(prisma.seatHold.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'RELEASED' } }));
    });

    it('si el pago se está procesando, mantiene las butacas apartadas', async () => {
      prisma.onlineOrder.findMany.mockResolvedValueOnce([order({ expiresAt: new Date(Date.now() - 1000) })]).mockResolvedValue([]);
      n1co.cancelPaymentIntent.mockRejectedValue(new N1coApiError(409, 'payment_intent_unexpected_state', 'processing'));
      n1co.retrievePaymentIntent.mockResolvedValue(intent({ status: 'processing' }));

      const result = await service.sweepExpired();

      expect(result.processing).toBe(1);
      expect(prisma.seatHold.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { expiresAt: expect.any(Date) } }));
      expect(prisma.onlineOrder.updateMany).not.toHaveBeenCalled();
    });

    it('si n1co no responde, no libera nada (reintenta en el próximo barrido)', async () => {
      prisma.onlineOrder.findMany.mockResolvedValueOnce([order({ expiresAt: new Date(Date.now() - 1000) })]).mockResolvedValue([]);
      n1co.cancelPaymentIntent.mockRejectedValue(new N1coApiError(0, 'network_error', 'down'));

      const result = await service.sweepExpired();

      expect(result.unknown).toBe(1);
      expect(prisma.seatHold.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('webhook', () => {
    const event = { id: 'evt_1', type: 'payment_intent.succeeded', created_at: '', data: { object: { id: 'pi_123', object: 'payment_intent' } } };

    it('un evento ya procesado no se vuelve a procesar', async () => {
      prisma.paymentWebhookEvent.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '5' }),
      );
      prisma.paymentWebhookEvent.findUnique.mockResolvedValue({ processedAt: new Date() });

      const result = await service.handleWebhook(event);

      expect(result).toEqual({ duplicate: true });
      expect(n1co.retrievePaymentIntent).not.toHaveBeenCalled();
    });

    it('no confía en el cuerpo: vuelve a consultar el pago a n1co antes de entregar', async () => {
      prisma.onlineOrder.findUnique.mockResolvedValue(order());
      n1co.retrievePaymentIntent.mockResolvedValue(intent());

      await service.handleWebhook(event);

      expect(n1co.retrievePaymentIntent).toHaveBeenCalledWith('pi_123');
      expect(prisma.paymentWebhookEvent.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ processedAt: expect.any(Date) }) }));
    });
  });

  describe('acceso del comprador y reembolsos', () => {
    it('sin el token correcto la orden "no existe"', async () => {
      prisma.onlineOrder.findUnique.mockResolvedValue(order());
      await expect(service.getForBuyer(ORDER_ID, 'otro-token-cualquiera-de-prueba', false)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('no reembolsa si algún boleto ya se usó en sala', async () => {
      prisma.onlineOrder.findUnique.mockResolvedValue(order({ status: 'PAID' }));
      prisma.ticket.count.mockResolvedValue(1);
      await expect(service.refund(ORDER_ID, 'cliente pidió', 'admin-1')).rejects.toBeInstanceOf(ConflictException);
      expect(n1co.createRefund).not.toHaveBeenCalled();
    });

    it('reembolso exitoso: cancela boletos y libera butacas', async () => {
      prisma.onlineOrder.findUnique.mockResolvedValue(order({ status: 'PAID' }));
      prisma.onlineOrder.findUniqueOrThrow.mockResolvedValue(order({ status: 'REFUNDED' }));
      prisma.ticket.findMany.mockResolvedValue([{ seatId: 'seat-1' }, { seatId: 'seat-2' }]);
      n1co.createRefund.mockResolvedValue({ id: 're_1', status: 'succeeded' });

      const result = await service.refund(ORDER_ID, 'cliente pidió', 'admin-1');

      expect(result.status).toBe('REFUNDED');
      expect(prisma.ticket.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'CANCELLED' } }));
      expect(audit.log).toHaveBeenCalledWith('ONLINE_ORDER_REFUND_REQUESTED', undefined, 'admin-1', expect.any(Object));
    });
  });
});
