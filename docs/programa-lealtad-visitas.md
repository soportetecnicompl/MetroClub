# Programa MetroClub por visitas

**Idea:** el cliente junta **visitas**, no dinero. Las visitas lo suben de nivel y le desbloquean beneficios en
especie que **vencen** y se canjean en **funciones de baja demanda**. Así el pasivo con los clientes queda acotado,
a diferencia de un esquema de puntos que valen dinero y no vencen.

## Cómo funciona

| Paso | Qué pasa | Dónde |
|---|---|---|
| 1. Inscripción | QR fijo en caja → `/join` (o el cajero lo inscribe en **Staff**). Recibe su tarjeta Wallet. | `/join`, Staff |
| 2. Compra | Cada **boleto** trae un QR único "Suma tu visita". Cada **factura** de confitería también (vía POS o generado por el cajero). | Taquilla, `POST /api/pos/purchase-codes` |
| 3. Suma | El cliente escanea el QR con su teléfono (`/sumar?c=…`), o el cajero lo escanea / digita la factura. El código **se quema** al usarse. **Máximo 1 visita por día** (lo garantiza la base de datos). | `/sumar`, Staff |
| 4. Beneficio | Al llegar a N visitas se otorga el beneficio (p. ej. upgrade de combo cada 5, 2x1 en martes desde Plata, preventas al llegar a Oro). Vence a los 30 días. | Automático |
| 5. Canje | El cajero pide los **últimos 4 dígitos del teléfono o de la identidad**. Si el beneficio es "solo baja demanda", elige una función de hoy con ocupación ≤ 40 %. | Staff |

Si el cliente se identifica en taquilla al comprar, la visita se suma sola con el primer boleto; los demás boletos
quedan para sus acompañantes.

## Cliente sin teléfono

- Tarjeta PVC con QR único (o chip NTAG213). Se generan por lotes en **Tarjetas físicas** y se exporta el CSV para la imprenta.
- La tarjeta **solo identifica** (no guarda saldo). Se asigna en Staff; el lector NFC USB escribe el UID en el campo de búsqueda.
- Si se pierde: **Bloquear** → deja de identificar; visitas y beneficios siguen en la cuenta. Se le entrega otra.
- Para canjear se pide el dato extra (teléfono o identidad), así una foto de la tarjeta no sirve para robar beneficios.
  5 intentos fallidos en una hora bloquean el canje de ese cliente por una hora.

## Configuración (pantalla Lealtad)

- **Reglas:** vigencia de beneficios (30 días), umbral de baja demanda (40 %), días para escanear el QR de la compra (7).
- **Niveles:** nombre + visitas mínimas (Bronce 0 · Plata 5 · Oro 12 por defecto).
- **Beneficios:** "cada N visitas" (opcionalmente desde un nivel) o "una vez al llegar a un nivel"; vigencia propia;
  solo baja demanda; días permitidos; **costo** para Metro (ROI) y **precio normal al público** (NIIF 15).

## NIIF 15 (pantalla NIIF 15)

Insumos para que el contador calcule el ingreso diferido: pasivo vigente a precio público, tasa de canje histórica
(canjeados ÷ canjeados + vencidos), pasivo esperado, derechos en formación (progreso parcial) y el movimiento del
periodo (otorgado / canjeado / vencido = breakage). Exportable a CSV. La política contable la define el contador.

## Variables de entorno nuevas (backend)

| Variable | Uso |
|---|---|
| `PUBLIC_WEB_URL` | URL pública del admin-web; va dentro del QR impreso (`<url>/sumar?c=CODIGO`). |
| `POS_API_KEY` | Llave del punto de venta para pedir el QR de cada factura (`x-pos-key`). Vacía = deshabilitado. |

Nuevo cron diario: `/api/internal/cron/expire-benefits` (vence beneficios no usados).

## Migración desde el modelo anterior

La migración `20261216120000_loyalty_visits_tiers_benefits`:
- recalcula los "sellos" de cada cliente como **visitas reales registradas** (ya no se descuentan al canjear);
- pone en 0 los puntos por gasto de las reglas;
- convierte los premios "N sellos" en "cada N visitas" y desactiva los premios por puntos.

Revisar después de desplegar: los premios viejos convertidos conviven con los nuevos del seed; desactivar en
**Lealtad** los que no apliquen.
