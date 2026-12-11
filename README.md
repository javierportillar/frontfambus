# frontfambus — Frontend multi-tenant MotoShop + MasVital

PWA Next.js 14 (App Router) que sirve los tenants MotoShop y MasVital sobre el mismo backend FastAPI (`api.fragloesja.uk`).

> **Historia.** Este repo se separó de [`motoshopData/motoshop-app/web/`](https://github.com/javierportillar/motoshopData) preservando el historial completo (autores, fechas, blames). El último commit del monorepo en `main` fue `a3b5e90`. Desde ahí, el frontend evoluciona acá; el backend y los pipelines siguen en `motoshopData` y `masvitalData`.

## Cómo encaja este repo en la plataforma

```mermaid
flowchart LR
    USER["Personal y gerente"] --> WEB["frontfambus<br/>Next.js PWA · Vercel"]
    WEB -->|"dashboards · X-Tenant"| API["FastAPI analítica<br/>Render · motoshopData"]
    API -->|"lee por tenant"| R2[("Cloudflare R2<br/>gold · metrics · pipeline runs")]

    WEB -->|"POS · vía API proxy"| NODE["FastAPI ERP local<br/>nodo del tenant · motoshopData"]
    NODE --> MYSQL[("sgHermes MySQL<br/>base local del negocio")]
    WEB -->|"foto opcional"| STORAGE[("Supabase Storage<br/>privado")]

    MYSQL -->|"lectura programada"| ETL["ETL MotoShop<br/>motoshopData"]
    MYSQL -->|"lectura programada"| ETLV["ETL MasVital<br/>masvitalData"]
    ETL -->|"publica artefactos"| R2
    ETLV -->|"publica artefactos"| R2
```

| Repositorio | Qué mantiene | Dónde corre |
|---|---|---|
| `frontfambus` | UI multi-tenant: dashboards, POS, facturas, movimientos, administración y proxy web. | Vercel; el equipo también puede ejecutarlo en local. |
| `motoshopData` | API analítica, API ERP compartida, pipeline MotoShop y operación Windows MotoShop. | Render y nodo Windows MotoShop. |
| `masvitalData` | Pipeline ETL y automatización del nodo Windows MasVital. | Nodo Windows MasVital. |

Los dashboards leen DuckDB desde la API de Render. Las operaciones del POS llegan al nodo local correcto y escriben en el MySQL que comparte con `sgHermes`. Los pipelines usan otra conexión de solo lectura para publicar los artefactos analíticos en R2.

---

## 1 · Requisitos

- Node 18.18+ (recomendado: Node 22, igual que CI)
- npm

---

## 2 · Setup local

```bash
git clone https://github.com/javierportillar/frontfambus.git
cd frontfambus
npm install
cp .env.local.example .env.local
npm run dev
```

Abrir http://localhost:3000.

Variables clave de `.env.local` (ver `.env.local.example` para el listado completo):

| Variable | Valor típico |
|---|---|
| `NEXT_PUBLIC_API_BASE_URL` | `https://api.fragloesja.uk` (prod) o `http://localhost:8000` (dev) |
| `JWT_SECRET` | Mismo que el backend para verificar cookie HttpOnly |

---

## 3 · Scripts

- `npm run dev` — servidor de desarrollo (puerto 3000)
- `npm run build` — build de producción
- `npm run start` — servir el build
- `npm run lint` — ESLint
- `npm run test` — Playwright E2E (incluye `tests/multi-tenant.spec.ts`)

---

## 4 · Deploy

**Vercel auto-deploy desde `main`** vía la integración nativa de Vercel con GitHub.

- Project: `motoshop-web` (heredado del monorepo, nombre se mantiene)
- Root directory: **raíz del repo** (ya no es `motoshop-app/web/`)
- Custom domain: `app.fragloesja.uk` (aplicación compartida; MotoShop y MasVital se eligen dentro del tenant picker)
- Preview: cada PR genera URL temporal

Para deploy manual desde local:

```bash
npx vercel deploy --prod
```

---

## 5 · Multi-tenant en el frontend

El backend define el contrato; el frontend lo consume. Resumen:

1. `POST /api/auth/login` → response `TokenPair` (`access_token`, `refresh_token`, …). El JWT lleva el claim `tenants_allowed` adentro.
2. `GET /api/auth/me` con `Authorization: Bearer <access_token>` → devuelve `{ username, role, tenants_allowed, current_tenant, enabled_features }`. El frontend popula el store de Zustand con esto.
3. Si `tenants_allowed.length > 1` → redirige a `/select-tenant`. Si solo hay uno, auto-selecciona y va a `/`.
4. A partir de ahí, **cada request al API lleva header `X-Tenant: <slug>`**. El backend valida que el tenant pedido esté en `tenants_allowed` del JWT y abre `/tmp/<tenant>_gold.duckdb`.
5. `FeatureGuard` envuelve dashboards opcionales; si la feature no está en `enabled_features` del tenant activo, muestra "No disponible aún".

Componentes clave:
- `lib/auth/store.ts` — Zustand: `user`, `role`, `accessToken`
- `lib/tenant/store.ts` — Zustand: `currentTenant`, `availableTenants`, `enabledFeatures`
- `lib/tenant/config.ts` — Mapping de slug → display name + logo path
- `lib/api/client.ts` — Inyecta `X-Tenant` en cada request si hay `currentTenant`
- `lib/api/hooks.ts` — `useMe()` llama `/api/auth/me` con el tenant activo
- `app/select-tenant/page.tsx` — Tenant picker
- `components/ui/FeatureGuard.tsx` — Gate por feature
- `middleware.ts` — Redirige a `/select-tenant` si no hay cookie `motoshop_tenant`

---

## 6 · Branches activas

- `main` — producción. Todo lo que está en `app.fragloesja.uk` viene de acá.

> Branch del M2 (`feat/m2-tenant-picker`) fue mergeada a `main` el 2026-06-14.

---

## 6.5 · Estado funcional (qué hay vivo en prod)

### Multi-tenant

- Selector de tenant al login (`/select-tenant`). Si tenés un solo tenant en `tenants_allowed`, auto-seleccionás. Admin con ambos ve el picker.
- Cookie `motoshop_tenant` (HttpOnly) persiste el tenant elegido.
- `<TenantTheme>` aplica CSS variables del tenant activo al `:root` — sidebar, KPIs, charts. Cambio de tenant en vivo, sin reload.
- `<Logo>` y `<LogoMark>` leen el logo del tenant del store (`lib/tenant/config.ts`).
- Cada request al backend lleva header `X-Tenant`. El proxy `app/api/[...path]/route.ts` lo reenvía al FastAPI.
- SWR cachea por `[tenant, url]` → al cambiar de negocio refetch inmediato, sin lag.
- `<FeatureGuard>` bloquea dashboards opcionales si la feature no está en `enabled_features` del tenant.
- **Mobile**: switcher de negocio + salir disponibles en el modal "Más" del bottom nav.

**Navegación actual (sidebar y navbar móvil):**

| Parte | Archivo | Comportamiento |
|---|---|---|
| Configuración del menú | `app/(authenticated)/layout.tsx` | Construye el menú según rol y features del tenant activo. |
| Sidebar de escritorio y navbar móvil | `components/ui/Navigation.tsx` | En escritorio muestra el sidebar completo; en móvil muestra accesos rápidos y el menú «Más». |
| Selector de tenant | `app/select-tenant/page.tsx` | Cambia entre negocios autorizados; el tema, logo y navegación se actualizan con el tenant. |
| Enrutamiento a nodos locales | `lib/api/backendFailover.ts` y `app/api/[...path]/route.ts` | Envía las operaciones ERP al nodo del tenant correcto; una caída de MasVital no deriva una operación a MotoShop. |

La barra inferior antigua de `lib/ui/NavBar.tsx` es un componente legado. La navegación actual autenticada usa `components/ui/Navigation.tsx`.

### Sección Ventas (v1.9.x)

- **Mensual**: KPIs, top 10 productos del mes con barras, margen bruto, mejor/peor día, vendedores top, forma de pago, aceleradores/frenadores vs mes anterior.
- **Diaria**: calendario interactivo del mes. Cada celda muestra `$ventas + facturas + ticket + mini-bar`. **Click en un día → página dedicada** `/dashboards/ventas/dia/[date]`.
- **Página del día**: KPIs, insight hora pico, distribución horaria, todos los productos vendidos (colapsable + buscador), todas las facturas con sus items (colapsables, filtros por forma de pago), vendedores, donut forma de pago, comparativas vs semana/mes/año pasado.
- **Caja**: cierre del día tipo Z-report (desglose por forma de pago + lista de facturas + top tickets), tendencia histórica stacked bar 12 meses, variación del mix vs hace 6 meses.
- **Histórica + Forecast**: gráficos heredados del repo original (siguen funcionando).

### POS transaccional y verificación bancaria (actualizado 10 dic 2026)

| Flujo | Qué hace | Permiso o destino |
|---|---|---|
| Transferencia | Usa la forma de pago activa del catálogo de `sgHermes` etiquetada `CONSIGNACION BANCO`; falla de forma segura si no hay una coincidencia única. | Se registra en el MySQL local del tenant. |
| Verificación | Inicia y consulta un job en el nodo del negocio; la UI muestra el error HTTP real y conserva el diagnóstico de los intentos. El resultado final queda asociado a la factura. | Admin, gerente o vendedor con `erp-cash`; cada solicitud va al nodo de su tenant. |
| Comprobante | Permite tomar o subir una foto opcional, comprimida en el navegador, y verla desde otros dispositivos. | Bucket privado de Supabase Storage: `pos-comprobantes`. |
| Historial y anulación | Permite consultar y reimprimir facturas; Admin o gerente con `erp-anulaciones` puede anular indicando el motivo. Movimientos distingue anulaciones del POS y anulaciones manuales de `sgHermes`. | La API local revierte pagos, contabilidad e inventario en MySQL; exige motivo e idempotency key. |
| Caja en pantallas pequeñas | El modal mantiene visibles las acciones y evita cambios accidentales en importes al usar la rueda del mouse. | `PaymentModal` y estilos compartidos. |

```mermaid
flowchart TD
    CASHIER["Cajero en frontfambus"] --> PAYMENT["Modal de pago"]
    PAYMENT --> METHOD{"¿Cómo paga?"}
    METHOD -->|"Efectivo / tarjeta / crédito"| SALE["Enviar venta al nodo local"]
    METHOD -->|"Transferencia"| JOB["Crear job de verificación"]
    JOB --> WORKER["Worker Bancolombia<br/>del tenant correcto"]
    WORKER --> STATUS["Mostrar progreso, resultado<br/>o causa del error"]
    STATUS --> SALE
    SALE --> ERP[("FastAPI local → sgHermes MySQL")]
    SALE --> LINK["Asociar verificación<br/>a la factura"]
    PAYMENT -->|"foto opcional"| STORAGE[("Supabase Storage<br/>privado")]
    ERP --> HISTORY["Facturas, reimpresión<br/>y Movimientos"]
    MANUAL["Anulación manual en sgHermes"] --> HISTORY
    HISTORY --> VOID{"Admin / gerente<br/>con erp-anulaciones"}
    VOID -->|"motivo + idempotency key"| REVERSE["API local revierte<br/>pago, contabilidad y stock"]
    REVERSE --> ERP
```

El código está publicado en `main`. La memoria del proyecto registra que todavía falta validar una factura y una anulación reales en cada tenant después de aplicar el grant MySQL F8-005.

### Formato monetario

- `formatMoneyFull` (default en KPIs, celdas, tablas): `$1.300.000` exacto.
- `formatMoney` (solo ejes Y de charts): `$1.3M` / `$24.7K` abreviado por espacio.

### Otros dashboards heredados (siguen vivos)

- Productos, Stock por bodega, Alertas de quiebre, Forecast, Chat IA (LLM), ABC segmentación, Dormidos, Vendedores, Plan de compras, Cohortes, Drift, Acciones recomendadas.

---

## 7 · Repos hermanos

| Repo | Qué vive ahí |
|---|---|
| [`motoshopData`](https://github.com/javierportillar/motoshopData) | Backend FastAPI (`motoshop-app/api/`), pipeline ETL MotoShop, infra Windows |
| [`masvitalData`](https://github.com/javierportillar/masvitalData) | Pipeline ETL MasVital + infra Windows del PC MasVital |
| `frontfambus` (este repo) | Frontend único multi-tenant |

> **Importante para Dev W:** este repo NO necesita ser clonado en los PCs Windows. El frontend vive en Vercel (cloud); los Windows solo corren el backend y el pipeline (`motoshopData` y `masvitalData`).
