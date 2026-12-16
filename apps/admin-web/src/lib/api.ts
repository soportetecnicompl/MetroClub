import { getToken } from './auth';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000/api';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new ApiError(res.status, body?.message ?? `Error ${res.status} al consultar ${path}`);
  }

  return res.json();
}

/** Igual que apiFetch, pero adjunta el token JWT de la sesión actual (RF-16). */
export async function authFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getToken();
  return apiFetch<T>(path, {
    ...init,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init?.headers },
  });
}

/** Da contexto real al error (status + mensaje del backend) en vez de un mensaje genérico. */
export function describeError(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    return `${fallback} — Error ${err.status}: ${err.message}`;
  }
  if (err instanceof Error) {
    return `${fallback} — ${err.message}`;
  }
  return fallback;
}

/** Descarga un archivo (p. ej. CSV) de un endpoint protegido con el token de la sesión. */
export async function downloadFile(path: string, filename: string): Promise<void> {
  const token = getToken();
  const res = await fetch(`${API_URL}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new ApiError(res.status, `Error ${res.status} al descargar ${filename}`);
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
