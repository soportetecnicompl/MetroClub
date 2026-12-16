import { Injectable, Logger } from '@nestjs/common';
import { onlineConfig } from './online-config';

/** Estados de un payment intent de n1co ePay v1. */
export type PaymentIntentStatus = 'requires_payment_method' | 'requires_action' | 'processing' | 'succeeded' | 'canceled';

export interface PaymentIntent {
  id: string;
  object: 'payment_intent';
  intent_token?: string | null;
  status: PaymentIntentStatus;
  amount: number;
  currency: string;
  reference: string | null;
  metadata: Record<string, string>;
  last_error: { code: string; decline_code: string | null; message: string } | null;
  attempts_remaining: number;
  authorization_code: string | null;
  order_id: string | null;
  cancellation_reason: string | null;
  refund: string | null;
  expires_at: string;
}

export interface Refund {
  id: string;
  object: 'refund';
  payment_intent: string;
  amount: number;
  currency: string;
  status: 'pending' | 'succeeded' | 'failed';
  last_error: { code: string; message: string } | null;
}

export class N1coApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export interface CreateIntentParams {
  amount: number;
  currency: string;
  customer: { id: string; name: string; email: string; phone: string };
  description: string;
  reference: string;
  metadata?: Record<string, string>;
  pageOrigins?: string[];
}

/**
 * Cliente mínimo de n1co ePay v1 (servidor). La llave secreta nunca sale del backend.
 * Reintenta solo lecturas (GET) ante 429/5xx/red; las escrituras nunca se reintentan a
 * ciegas — su idempotencia la garantiza `reference` (= id de la orden) del lado de n1co.
 */
@Injectable()
export class N1coClient {
  private readonly logger = new Logger(N1coClient.name);

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = 20_000): Promise<T> {
    const cfg = onlineConfig();
    if (!cfg.n1coSecretKey) throw new N1coApiError(0, 'not_configured', 'n1co no está configurado (N1CO_SECRET_KEY)');
    const maxAttempts = method === 'GET' ? 3 : 1;

    for (let attempt = 1; ; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(`${cfg.n1coBaseUrl}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${cfg.n1coSecretKey}`,
            Accept: 'application/json',
            ...(body ? { 'Content-Type': 'application/json' } : {}),
            'User-Agent': 'MetroClub/1.0 (+online-sales)',
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });
        const text = await res.text();
        const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
        if (res.ok) return json as T;

        const error = (json.error ?? {}) as { code?: string; message?: string; details?: Record<string, unknown> };
        const retryable = res.status === 429 || res.status >= 500;
        if (retryable && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, Math.min(2000, 250 * 2 ** attempt)));
          continue;
        }
        throw new N1coApiError(res.status, error.code ?? 'http_error', error.message ?? `n1co respondió ${res.status}`, error.details);
      } catch (error) {
        if (error instanceof N1coApiError) throw error;
        if (attempt < maxAttempts) continue;
        // Nunca se registran llaves ni cuerpos: solo método, ruta y tipo de error.
        this.logger.warn(`n1co ${method} ${path.replace(/pi_[A-Za-z0-9_-]+/, 'pi_…')} falló: ${(error as Error).name}`);
        throw new N1coApiError(0, 'network_error', 'No se pudo contactar a n1co');
      } finally {
        clearTimeout(timer);
      }
    }
  }

  createPaymentIntent(params: CreateIntentParams): Promise<PaymentIntent> {
    return this.request<PaymentIntent>('POST', '/v1/payment_intents', {
      amount: params.amount,
      currency: params.currency,
      customer: params.customer,
      description: params.description,
      reference: params.reference,
      metadata: params.metadata ?? null,
      page_origins: params.pageOrigins?.length ? params.pageOrigins : null,
      // Boletos: compra puntual, no guardamos tarjetas del comprador.
      save_card: false,
    });
  }

  retrievePaymentIntent(id: string): Promise<PaymentIntent> {
    return this.request<PaymentIntent>('GET', `/v1/payment_intents/${encodeURIComponent(id)}`);
  }

  cancelPaymentIntent(id: string): Promise<PaymentIntent> {
    return this.request<PaymentIntent>('POST', `/v1/payment_intents/${encodeURIComponent(id)}/cancel`);
  }

  createRefund(paymentIntentId: string, reason: string, metadata?: Record<string, string>): Promise<Refund> {
    // n1co espera hasta ~45 s la respuesta del procesador.
    return this.request<Refund>(
      'POST',
      '/v1/refunds',
      { payment_intent: paymentIntentId, reason: reason.slice(0, 150), metadata: metadata ?? null },
      60_000,
    );
  }

  retrieveRefund(id: string): Promise<Refund> {
    return this.request<Refund>('GET', `/v1/refunds/${encodeURIComponent(id)}`);
  }
}
