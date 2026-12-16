# Venta de boletos en línea: diseño completo

Estado: implementado en modo pruebas con **n1co ePay** (sandbox). Este documento reúne el
análisis completo del módulo, las decisiones tomadas y lo que falta decidir antes de vender
dinero real.

---

## 1. Qué resuelve

El cliente compra desde el teléfono o la computadora, sin pasar por taquilla:

1. Entra a la **cartelera** (`/cartelera`), elige complejo, película y función.
2. Si mucha gente está comprando la misma función, entra a una **sala de espera virtual**
   con su número de turno.
3. Cuando le toca, elige **butacas** en el mapa de la sala (máximo 8).
4. Llena nombre, correo y WhatsApp y paga con **tarjeta dentro de la página**. Los datos
   de la tarjeta se escriben en un recuadro de n1co y nunca pasan por nuestros servidores.
5. Recibe sus **boletos con QR** (los mismos que valida el escáner de sala) y el QR
   "Suma tu visita" de MetroClub por cada boleto. Los ve en `/boletos/<orden>` con un enlace
   privado.

Desde el panel, el equipo ve las **ventas en línea**, el estado de cada pago, la cola de cada
función en vivo y puede **reembolsar**.

---

## 2. Decisión de pasarela: n1co ePay (Payment Intents + n1co.js)

n1co ofrece tres caminos. Se eligió **ePay v1**:

| Opción | Cómo funciona | Por qué sí o no |
|---|---|---|
| **ePay v1 (elegida)** | Nuestro servidor crea un *payment intent*; el navegador paga con el recuadro de tarjeta de n1co (n1co.js). 3D Secure incluido. | API documentada con contrato OpenAPI. Webhooks **firmados** (Standard Webhooks, HMAC-SHA256). **Un solo cobro por referencia**: n1co rechaza cobrar dos veces la misma orden. Cancelación y reembolso por API. |
| Checkout Link | Redirige a una página de n1co. | Más simple, pero sin documentación de firma de webhooks ni de consulta de estado. Más difícil de conciliar con seguridad. |
| API v3 (Charges) | Nosotros tokenizamos la tarjeta. | Pone más responsabilidad PCI sobre nosotros. Descartada. |

**PCI:** al usar el recuadro de n1co, el comercio queda en el nivel más liviano (SAQ-A),
porque ningún dato de tarjeta toca Metro Cinemas.

### Llaves que n1co entrega (una vez, al habilitar la tienda)

| Variable | Dónde va | Secreta |
|---|---|---|
| `N1CO_PUBLISHABLE_KEY` (`pk_…`) | Backend; se envía al navegador | No |
| `N1CO_SECRET_KEY` (`sk_…`) | Solo backend (Vercel) | **Sí** |
| `N1CO_WEBHOOK_SECRET` (`whsec_…`) | Solo backend | **Sí** |
| `N1CO_ENV` | `sandbox` o `production` | No |

URL del webhook que hay que registrar en n1co:
`https://<backend>/api/public/payments/n1co/webhook`

---

## 3. El reto de carga: 3,000 personas, una función, la misma hora

### Números reales

- Una sala tiene entre 150 y 300 butacas. Si 3,000 personas quieren entrar, **como máximo
  unas 300 van a lograr comprar**: más del 90 % se va a quedar sin boleto, hagamos lo que
  hagamos.
- El objetivo es que el sistema **no se caiga**, **no venda la misma butaca dos veces**, **no
  cobre a nadie sin darle boleto** y que el orden sea **justo** (primero en llegar, primero en
  comprar).

### Dónde se rompería un sistema ingenuo

| Punto débil | Qué pasaría con 3,000 a la vez |
|---|---|
| Conexiones a la base de datos | Vercel abre una función por petición. Postgres (Neon) acepta unos cientos de conexiones: se agotan y todo da error 500. |
| Mapa de butacas | 3,000 personas refrescando cada segundo = 3,000 consultas por segundo. |
| Carrera por la misma butaca | Dos personas pagan la misma butaca. |
| Bots o revendedores | Un script aparta toda la sala y no paga, o compra todo para revender. |

### Solución: sala de espera virtual + caché + candados atómicos

**a) Sala de espera (cola virtual) por función**

- Al entrar a comprar, cada persona recibe un **número de turno** (un contador atómico en la
  base de datos: una sola escritura muy barata por persona).
- Solo **N personas compran a la vez** (`QUEUE_MAX_ACTIVE`, por defecto 150). Las demás ven
  "Eres el número X, hay Y personas delante".
- El turno de cada quien viaja en un **token firmado** (HMAC). No se puede falsificar ni
  copiar a otra función.
- La pantalla de espera consulta "¿por qué número vamos?" cada 3 a 5 segundos.
  **Esa respuesta es igual para todos**, así que la guarda la caché de Vercel (CDN) durante
  2 segundos: 3,000 personas consultando llegan al servidor como **una consulta cada 2
  segundos por región**, no 1,500 por segundo.
- El avance de la cola ("dejar pasar a los siguientes") lo hace esa misma consulta. Como
  mucho ocurre una vez cada 2 segundos por función, gracias a una actualización
  condicionada; no hace falta un servidor aparte.
- Quien es admitido tiene **3 minutos** para elegir butacas (`QUEUE_ADMISSION_WINDOW_SECONDS`).
  Si no lo hace, pierde el turno y entra el siguiente.
- **Señal de presencia:** mientras elige, su página avisa cada 15 segundos que sigue ahí.
  Si cierra la pestaña, su cupo se libera en unos 45 segundos (no espera los 3 minutos) y
  entra el siguiente de la fila.
- Cuando **se agotan las butacas**, la cola lo anuncia de inmediato a todos los que esperan
  ("Función agotada"), en lugar de dejarlos esperando en vano.
- Con poca gente la cola es invisible: el número que recibes ya está admitido y pasas
  directo al mapa.

**b) Mapa de butacas con caché corta**

- Solo lo ven las personas admitidas (como máximo 150 a la vez), y la respuesta se guarda
  1 segundo en la CDN.
- La disponibilidad **real** nunca depende del mapa: se decide en el momento de apartar.

**c) Apartado atómico, todo o nada**

- Al confirmar butacas, todas se apartan **dentro de una transacción** con el índice único
  `(función, butaca)`. Si una sola ya la tomó otra persona, no se aparta ninguna y se le
  dice cuál cambiar. **Es imposible vender una butaca dos veces**: lo garantiza la base de
  datos, no el código.
- El apartado dura lo que dura la orden (**8 minutos** para pagar, `ONLINE_ORDER_TTL_MINUTES`).

**d) Nunca cobrar sin butaca**

- Las butacas de una orden en línea **solo se liberan cuando n1co confirma que el cobro quedó
  cancelado** (cancelamos el *payment intent* por API). Si el pago está "procesándose" en ese
  momento, las butacas se quedan apartadas hasta saber el resultado.
- Si aun así llegara un pago aprobado sin butacas (caso extremo), el sistema **reembolsa
  automáticamente** y deja la orden marcada para revisión.

**e) Conexiones a la base de datos**

- En Vercel, `DATABASE_URL` debe ser la cadena **pooled** de Neon (PgBouncer) con
  `?pgbouncer=true&connection_limit=1`. Cada función usa una conexión y PgBouncer las
  multiplexa. Ya está documentado en `.env.example`.

### Capacidad esperada (estimación)

| Momento | Peticiones al servidor |
|---|---|
| 3,000 entran en 1 minuto | ~50 por segundo (tomar turno), una escritura cada una |
| 2,850 esperando | ~1 cada 2 segundos por región (caché de la CDN) |
| 150 comprando | ~30 a 60 por segundo (mapa en caché, apartado, pago) |

Esto lo maneja Vercel con Neon sin cambios de plan. La prueba de carga incluida
(`apps/backend/scripts/load-test-online.ts`) simula a las 3,000 personas compitiendo por la
misma sala y verifica que no se vendan butacas de más.

### Resultado de la prueba de carga (simulador local, 16-dic-2026)

3,000 compradores llegando en 30 segundos por **una sala de 200 butacas** (1 servidor, 4
núcleos, Postgres local, n1co simulado con webhooks firmados). 10 % abandona sin pagar y
10 % tiene una tarjeta rechazada antes de pagar con otra:

| Resultado | Valor |
|---|---|
| Butacas vendidas | **200 / 200** en ~2 minutos |
| Butacas vendidas dos veces | **0** |
| Cobros sin boleto / boletos sin cobro | **0 / 0** (89 pagos aprobados = 89 órdenes pagadas) |
| Errores del servidor (5xx) | **0** |
| Personas a las que se avisó "agotado" en la fila | 2,831 |
| Tiempo de respuesta p95: tomar turno / apartar butacas / estado de la cola | 16 ms / 66 ms / 24 ms |

Las órdenes abandonadas vencieron, se cancelaron en n1co y sus butacas volvieron a la venta.
Gracias a la señal de presencia, esas butacas se reasignaron en segundos.

---

## 4. Ciberseguridad

Amenazas consideradas y cómo se mitigan:

| # | Amenaza | Mitigación |
|---|---|---|
| 1 | **Robo de datos de tarjeta** | Nunca tocan nuestros servidores: recuadro de n1co (iframe). La llave secreta solo vive en Vercel. |
| 2 | **Webhook falso** ("me pagaron" sin pagar) | Firma HMAC-SHA256 (Standard Webhooks) verificada sobre el cuerpo crudo, con tolerancia de 5 minutos contra repetición. Además **no se confía en el webhook**: se vuelve a consultar el pago a n1co con la llave secreta y se valida monto, moneda y referencia. |
| 3 | **Webhook repetido o desordenado** | Se guarda cada `event id`: un evento procesado dos veces no hace nada. La entrega de boletos es idempotente (cambio de estado condicionado). |
| 4 | **Manipular el precio** desde el navegador | El navegador solo manda qué butacas quiere. El precio sale del servidor (regla de precio de la función). |
| 5 | **Doble cobro** | La referencia del pago es el id de la orden: n1co rechaza cobrar dos veces la misma referencia. |
| 6 | **Bots que acaparan butacas** | Máximo 8 butacas por orden. 1 orden por turno de cola. Máximo 2 órdenes abiertas por correo o teléfono por función. Límite por IP (alto, porque en Honduras muchas personas salen a internet por la misma IP del operador móvil). Apartado de solo 8 minutos. Desafío anti-bot **Cloudflare Turnstile** (gratis) al tomar turno, opcional mientras no se configure. |
| 7 | **Saltarse la cola** | El turno es un token firmado (HMAC) atado a la función. Crear una orden exige un turno ya admitido y sin usar. |
| 8 | **Ver boletos ajenos** | Cada orden tiene un token de acceso aleatorio de 256 bits; en la base solo se guarda su hash (SHA-256). Sin token no se ve nada. |
| 9 | **Pago embebido en otro sitio** con un token filtrado | `page_origins` en n1co: el recuadro de pago solo funciona desde nuestro dominio. |
| 10 | **Inyección de scripts (XSS)** que robe datos | Content-Security-Policy estricta en las páginas de compra: solo se permite el script de n1co y el de Turnstile. Además `X-Frame-Options` y `Referrer-Policy`. |
| 11 | **Datos personales en registros** | Los registros llevan ids, no correos ni teléfonos. La IP se guarda como hash con sal. |
| 12 | **Abuso de reembolsos** | Solo SUPER_ADMIN y CENTRAL_ADMIN pueden reembolsar, y cada reembolso queda en la bitácora de auditoría. |
| 13 | **Boleto falsificado** | El QR ya va firmado (HMAC) y se marca como usado con un UPDATE atómico. |
| 14 | **CORS abierto** | Nueva variable `CORS_ORIGINS`: si se define, el backend solo acepta llamadas desde esos dominios. |
| 15 | **Errores que revelan información** | Los rechazos de tarjeta se muestran genéricos. "Tarjeta robada" nunca se le dice al comprador, como pide n1co. |

**Recomendado además en Vercel (configuración del proyecto, no código):**

- **Firewall de Vercel**: regla de *rate limit* sobre `/api/public/checkout/*`, por ejemplo
  60 peticiones por minuto por IP, y activar "Attack Challenge Mode" el día de un estreno
  grande.
- **Protección DDoS**: viene incluida en Vercel.
- Rotar las llaves de n1co si se sospecha una fuga. n1co lo permite volviendo a correr su
  configuración.

---

## 5. Ciclo de vida de una orden

```
              apartar butacas + crear pago
 (turno) ──► PENDIENTE_PAGO ──── pago aprobado (webhook o consulta) ──► PAGADA ──► (reembolso) ──► REEMBOLSADA
                  │
                  ├── vence a los 8 min → se cancela el pago en n1co → VENCIDA (butacas liberadas)
                  ├── comprador cancela → CANCELADA (butacas liberadas)
                  └── pago aprobado pero sin butacas (extremo) → reembolso automático → REQUIERE_REVISIÓN
```

- Un rechazo de tarjeta **no** cancela la orden: n1co permite hasta 3 intentos dentro de los
  8 minutos.
- La confirmación llega por **dos caminos** (lo que ocurra primero): el webhook de n1co, o la
  página del comprador, que consulta el estado del pago a n1co al terminar. Así, si el
  webhook tarda, el cliente igual recibe sus boletos.
- Un barrido (cron cada minuto más el avance de la cola) cancela las órdenes vencidas.

---

## 6. Qué se construyó

**Backend (`apps/backend/src/modules/online-sales/`)**

- `n1co.client.ts`: cliente de la API ePay (crear, consultar y cancelar pagos, reembolsos)
  con reintentos solo en lecturas.
- `n1co-webhook.ts`: verificación de firma Standard Webhooks.
- `queue.service.ts`: sala de espera virtual.
- `online-orders.service.ts`: órdenes, apartado atómico, conciliación, entrega de boletos,
  reembolsos y barrido.
- `online-tokens.ts`: tokens firmados de turno y tokens de acceso de órdenes.
- Endpoints públicos: cartelera, función, mapa de butacas, cola, órdenes y webhook.
- Endpoints del panel: listar órdenes, detalle, reembolsar y monitor de la cola.
- Cron `online-orders-sweep` cada minuto.

**Base de datos (migración `online_sales`)**: `OnlineOrder`, `QueueState`, `QueueEntry`,
`PaymentWebhookEvent`; el boleto se liga a su orden en línea.

**Web**

- Público: `/cartelera`, `/comprar/[función]` (cola, butacas, datos y pago) y
  `/boletos/[orden]`.
- Panel: **Ventas en línea** (órdenes, reembolsos, monitor de cola).

---

## 7. Configuración (variables nuevas)

| Variable | Por defecto | Para qué |
|---|---|---|
| `ONLINE_SALES_ENABLED` | `false` | Interruptor general de la venta en línea. |
| `N1CO_ENV` | `sandbox` | `sandbox` o `production`. |
| `N1CO_SECRET_KEY`, `N1CO_PUBLISHABLE_KEY`, `N1CO_WEBHOOK_SECRET` | — | Llaves de n1co. |
| `N1CO_CURRENCY` | `HNL` | Moneda de la tienda en n1co. |
| `N1CO_BASE_URL` | según `N1CO_ENV` | Solo para pruebas locales (simulador). |
| `ONLINE_TOKEN_SECRET` | — | Firma de turnos y órdenes (32 o más caracteres aleatorios). **Obligatoria en producción.** |
| `PUBLIC_WEB_ORIGIN` | — | Dominio de la web pública (`https://…`), para `page_origins` y CORS. |
| `CORS_ORIGINS` | vacío (abierto) | Dominios permitidos, separados por coma. |
| `ONLINE_ORDER_TTL_MINUTES` | `8` | Tiempo para pagar. |
| `ONLINE_MAX_SEATS_PER_ORDER` | `8` | Máximo de butacas por compra. |
| `ONLINE_SALES_CUTOFF_MINUTES` | `15` | La venta web cierra X minutos antes de la función. |
| `ONLINE_MEMBER_DISCOUNT_PERCENT` | `0` | Descuento MetroClub en línea (taquilla usa 10 %). |
| `QUEUE_MAX_ACTIVE` | `150` | Compradores simultáneos por función. |
| `QUEUE_ADMISSION_WINDOW_SECONDS` | `180` | Tiempo para elegir butacas al ser admitido. |
| `TURNSTILE_SECRET_KEY` / `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | — | Anti-bot de Cloudflare (opcional). |

---

## 8. Preguntas abiertas: decisiones del negocio antes de vender dinero real

1. **Factura electrónica (SAR):** cada venta en línea debe emitir factura con CAI. ¿Se
   integra con el sistema de facturación actual, o n1co emite el comprobante? *Bloqueante
   para producción.*
2. **Cargo por servicio en línea:** ¿se cobra (como hacen otras cadenas) o se absorbe la
   comisión de n1co?
3. **Política de devoluciones:** ¿hasta cuántas horas antes de la función se puede
   reembolsar? Hoy solo un administrador reembolsa, manualmente.
4. **Descuento MetroClub en línea:** ¿se aplica el mismo 10 % de taquilla? Hoy está en 0 %
   hasta definirlo.
5. **Envío de boletos por correo o WhatsApp:** hoy se muestran en pantalla con enlace
   privado. WhatsApp está en pausa; para correo hay que elegir proveedor.
6. **Moneda de la tienda n1co:** ¿HNL o USD? Se configura con `N1CO_CURRENCY`.
7. **Preventas de alta demanda** (estrenos grandes): ¿abrir la venta a una hora anunciada?
   La cola ya lo soporta; faltaría la hora de apertura por función.

---

## 9. Pasos para activarlo en pruebas (sandbox)

1. Pedir a n1co las credenciales **sandbox** de ePay (habilitar la tienda) y registrar el
   webhook (`/api/public/payments/n1co/webhook`).
2. En Vercel (backend): `ONLINE_SALES_ENABLED=true`, `N1CO_ENV=sandbox`, las tres llaves,
   `ONLINE_TOKEN_SECRET`, `PUBLIC_WEB_ORIGIN` y `CORS_ORIGINS`.
3. Opcional: crear un sitio en Cloudflare Turnstile y poner las dos llaves.
4. Probar una compra con las tarjetas de prueba de n1co.
5. Antes de producción: resolver las preguntas de la sección 8, cambiar a
   `N1CO_ENV=production` con las llaves de producción y configurar el firewall de Vercel.
