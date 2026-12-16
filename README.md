# MetroClub — Sistema de Fidelización Digital para Metrocinemas

Reemplazo digital del programa "Club Cineando": tarjeta de lealtad en Apple Wallet / Google Wallet,
enrolamiento por NFC, reglas de sellos/puntos configurables y automatizaciones por WhatsApp.

El PRD completo del proyecto está en [`docs/PRD-metroclub.md`](./docs/PRD-metroclub.md).
El modelo de lealtad vigente (visitas → nivel → beneficios que vencen, QR único por compra, tarjeta física y
reporte NIIF 15) está en [`docs/programa-lealtad-visitas.md`](./docs/programa-lealtad-visitas.md).

## Estructura del monorepo

```
apps/
  backend/     API NestJS (auth, clientes, visitas, tarjetas, complejos, lealtad, boletería, wallet, whatsapp, campañas, reportes)
  admin-web/   Panel de administración (Next.js)
docs/
  PRD-metroclub.md
```

## Stack

- **Backend:** Node.js + NestJS + PostgreSQL (Prisma) + Redis
- **Admin Frontend:** Next.js + React
- **Wallet:** Apple PassKit + Google Wallet API
- **WhatsApp:** Meta Cloud API (vía BSP)
- **Auth:** JWT + roles (super-admin, admin central, admin de complejo, personal)

## Desarrollo

Requisitos: Node.js 20+, PostgreSQL 15+, Redis 7+.

```bash
npm install

# Backend
cp apps/backend/.env.example apps/backend/.env
npm run dev:backend

# Admin web
npm run dev:admin
```

## Estado del proyecto

Fase 1 (MVP) en desarrollo. Ver alcance y criterios de aceptación en el PRD.

## Venta de boletos en línea (n1co)

Cartelera pública (`/cartelera`), sala de espera virtual, selección de butacas, pago con
tarjeta en el recuadro seguro de n1co y boletos con QR (`/boletos/<orden>`). En el panel:
**Ventas en línea**. Diseño completo, seguridad y prueba de carga de 3,000 compradores:
[`docs/venta-en-linea.md`](docs/venta-en-linea.md).

Probar localmente sin llaves de n1co (simulador):

```bash
cd apps/backend
N1CO_WEBHOOK_SECRET=whsec_$(openssl rand -base64 32) WEBHOOK_URL=http://localhost:3000/api/public/payments/n1co/webhook \
  npx ts-node --transpile-only scripts/n1co-mock.ts          # simulador en :4010
ONLINE_SALES_ENABLED=true N1CO_BASE_URL=http://localhost:4010 N1CO_SECRET_KEY=sk_test_mock \
  N1CO_PUBLISHABLE_KEY=pk_test_mock N1CO_WEBHOOK_SECRET=<el mismo> npm run start
# admin-web: NEXT_PUBLIC_N1CO_MOCK_URL=http://localhost:4010 npm run dev -- -p 3001
# prueba de carga: VERCEL=1 en el backend y luego
USERS=3000 npx ts-node --transpile-only scripts/load-test-online.ts
```
