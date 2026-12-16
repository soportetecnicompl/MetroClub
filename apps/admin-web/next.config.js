/** @type {import('next').NextConfig} */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000/api';
const apiOrigin = (() => {
  try {
    return new URL(API_URL).origin;
  } catch {
    return '';
  }
})();
const isDev = process.env.NODE_ENV !== 'production';
const mockOrigin = process.env.NEXT_PUBLIC_N1CO_MOCK_URL ?? '';

// n1co.js (recuadro de tarjeta y 3D Secure) y Cloudflare Turnstile (anti-bot) son los únicos
// terceros permitidos en las páginas de compra. Ver docs/venta-en-linea.md §4.
const N1CO = ['https://elements.n1co.com', 'https://elements.n1co.dev', 'https://*.n1co.shop', 'https://*.n1co.com'];
const TURNSTILE = 'https://challenges.cloudflare.com';

const checkoutCsp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''} ${N1CO.join(' ')} ${TURNSTILE}`,
  `frame-src ${N1CO.join(' ')} ${TURNSTILE}`,
  `connect-src 'self' ${apiOrigin} ${N1CO.join(' ')} ${TURNSTILE} ${mockOrigin}`.trim(),
  "img-src 'self' data: https:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "form-action 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
].join('; ');

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(), payment=(self)' },
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
];

const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [
      { source: '/:path*', headers: [...securityHeaders, { key: 'X-Frame-Options', value: 'DENY' }] },
      ...['/cartelera', '/comprar/:path*', '/boletos/:path*'].map((source) => ({
        source,
        headers: [{ key: 'Content-Security-Policy', value: checkoutCsp }],
      })),
    ];
  },
};

module.exports = nextConfig;
