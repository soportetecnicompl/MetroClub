import { apiFetch } from './api';

export interface ShowtimeInfo {
  id: string;
  movie: { title: string; durationMin: number; rating: string | null; posterUrl: string | null; synopsis: string | null };
  complex: { name: string; city: string };
  screen: string;
  startsAt: string;
  format: string;
  price: number | null;
  currency: string;
  atRisk: boolean;
  salesOpen: boolean;
  maxSeatsPerOrder: number;
  orderTtlMinutes: number;
  memberDiscountPercent: number;
}

export interface QueueStatus {
  showtimeId: string;
  issued: number;
  serving: number;
  availableSeats: number;
  soldOut: boolean;
  paused: boolean;
  salesOpen: boolean;
}

export interface SeatCell {
  id: string;
  row: string;
  number: number;
  type: string;
  status: 'AVAILABLE' | 'HELD' | 'SOLD';
}

export interface BuyerOrder {
  id: string;
  code: string;
  status: 'PENDING_PAYMENT' | 'PAID' | 'EXPIRED' | 'CANCELLED' | 'REFUND_PENDING' | 'REFUNDED' | 'NEEDS_REVIEW';
  quantity: number;
  unitPrice: number;
  discountPerSeat: number;
  total: number;
  currency: string;
  customerName: string;
  expiresAt: string;
  paidAt: string | null;
  paymentMessage: string | null;
  payment: { provider: 'n1co'; environment: 'sandbox' | 'production'; publishableKey: string; intentToken: string; amount: number; currency: string } | null;
  showtime: { movie: string; posterUrl: string | null; complex: string; screen: string; startsAt: string; format: string } | null;
  seats: string[];
  tickets: Array<{ id: string; seat: string; status: string; qrToken: string | null; visitCode: { code: string; url: string; claimed: boolean } | null }>;
}

export const FORMAT_LABEL: Record<string, string> = { D2: '2D', D3: '3D', VIP: 'VIP', SUPER_VIP: 'Super VIP' };

export const money = (amount: number, currency: string) =>
  new Intl.NumberFormat('es-HN', { style: 'currency', currency }).format(amount);

/** Las funciones siempre se muestran en hora de Honduras, sin importar la zona del dispositivo. */
export const HN_TZ = 'America/Tegucigalpa';

export const showtimeLabel = (iso: string) =>
  new Date(iso).toLocaleString('es-HN', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', timeZone: HN_TZ });

/** Turno en la fila por función: sobrevive a recargar la página (no a cerrar la pestaña). */
const queueKey = (showtimeId: string) => `metroclub_queue_${showtimeId}`;
export function saveQueueTicket(showtimeId: string, ticket: { token: string; number: number }) {
  sessionStorage.setItem(queueKey(showtimeId), JSON.stringify(ticket));
}
export function loadQueueTicket(showtimeId: string): { token: string; number: number } | null {
  try {
    const raw = sessionStorage.getItem(queueKey(showtimeId));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
export function clearQueueTicket(showtimeId: string) {
  sessionStorage.removeItem(queueKey(showtimeId));
}

/**
 * El token de acceso a la orden viaja en el fragmento (#t=…) del enlace: el navegador nunca
 * lo envía a ningún servidor ni queda en registros; la API lo recibe en el cuerpo de un POST.
 */
export function orderLink(orderId: string, token: string) {
  return `/boletos/${orderId}#t=${encodeURIComponent(token)}`;
}

export function viewOrder(orderId: string, token: string, refresh = false) {
  return apiFetch<BuyerOrder>(`/public/checkout/orders/${orderId}/view${refresh ? '?refresh=1' : ''}`, {
    method: 'POST',
    body: JSON.stringify({ t: token }),
  });
}
