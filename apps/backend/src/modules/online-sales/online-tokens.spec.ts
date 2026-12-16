import { hashAccessToken, newAccessToken, newOrderCode, signQueueToken, verifyQueueToken } from './online-tokens';
import { normalizePhone, toMinorUnits } from './online-orders.service';

const SECRET = 'x'.repeat(40);

describe('tokens de la venta en línea', () => {
  it('el turno firmado se verifica y conserva sus datos', () => {
    const token = signQueueToken(SECRET, { entryId: 'e1', showtimeId: 's1', number: 42 });
    expect(verifyQueueToken(SECRET, token)).toEqual({ entryId: 'e1', showtimeId: 's1', number: 42 });
  });

  it('no se puede cambiar el número de turno ni la función', () => {
    const token = signQueueToken(SECRET, { entryId: 'e1', showtimeId: 's1', number: 42 });
    expect(verifyQueueToken(SECRET, token.replace('.42.', '.1.'))).toBeNull();
    expect(verifyQueueToken(SECRET, token.replace('.s1.', '.s2.'))).toBeNull();
    expect(verifyQueueToken('y'.repeat(40), token)).toBeNull();
    expect(verifyQueueToken(SECRET, 'basura')).toBeNull();
    expect(verifyQueueToken(SECRET, 123)).toBeNull();
  });

  it('el token de acceso solo se guarda como hash', () => {
    const { token, hash } = newAccessToken();
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(hash).toBe(hashAccessToken(token));
    expect(hash).not.toContain(token);
  });

  it('códigos de orden legibles por teléfono', () => {
    expect(newOrderCode()).toMatch(/^MC-[A-HJ-NP-Z2-9]{6}$/);
  });

  it('normaliza teléfonos de Honduras a E.164', () => {
    expect(normalizePhone('9988-7766')).toBe('+50499887766');
    expect(normalizePhone('504 9988 7766')).toBe('+50499887766');
    expect(normalizePhone('+1 (305) 555-0100')).toBe('+13055550100');
    expect(normalizePhone('12')).toBeNull();
  });

  it('convierte montos a centavos sin errores de redondeo', () => {
    expect(toMinorUnits(120)).toBe(12000);
    expect(toMinorUnits(0.1 + 0.2)).toBe(30);
    expect(toMinorUnits(359.97)).toBe(35997);
  });
});
