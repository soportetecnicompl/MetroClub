/** El teléfono del cliente recuerda su MetroClub para sumar visitas sin volver a identificarse. */
const KEY = 'metroclub_client_id';

export function rememberMember(clientId: string) {
  try {
    localStorage.setItem(KEY, clientId);
  } catch {
    /* modo privado: no pasa nada, se le pedirá su WhatsApp */
  }
}

export function getRememberedMember(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function forgetMember() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* noop */
  }
}
