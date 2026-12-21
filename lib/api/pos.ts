/**
 * Capa de API para POS y Gestión de Caja con tolerancia a fallos y resiliencia offline.
 * Utiliza idb-keyval para la cola offline cuando no hay conectividad.
 */

import { get, set, update } from "idb-keyval";
import { apiFetch, apiFetchJson } from "./client";
import { generateIdempotencyKey, generateRequestId } from "@/lib/erp/idempotency";
import type {
  CartItem,
  CashMovement,
  CashSession,
  PaymentEntry,
  PaymentMethod,
  POSProduct,
  SalePayload,
  ServerSaleTotals,
} from "@/lib/pos/types";

const OFFLINE_SALES_STORE = "pending-pos-sales";
const RECENT_SALES_STORE = "recent-pos-sales";
/** Se dispara en `window` cada vez que cambia la cola de ventas pendientes. */
export const EVENTO_PENDIENTES = "motoshop:ventas-pendientes";
const ACTIVE_SESSION_STORE = "active-pos-session";

// Catálogo base de repuestos de moto (MotoShop) y abarrotes (MasVital)
export const MOTO_SHOP_SAMPLE_PRODUCTS: readonly POSProduct[] = [
  {
    sku: "CAS-ACT-20W50",
    name: "Aceite Castrol Actevo 20W-50 4T x 1L",
    barcode: "7701234567890",
    price: 28000,
    cost: 21000,
    vatPct: 19,
    ipoPct: 0,
    stock: 24,
    category: "Aceites y Lubricantes",
    unit: "FRASCO",
    brand: "Castrol",
  },
  {
    sku: "MOT-7100-10W40",
    name: "Aceite Motul 7100 10W-40 100% Sintético x 1L",
    barcode: "7702345678901",
    price: 68000,
    cost: 52000,
    vatPct: 19,
    ipoPct: 0,
    stock: 12,
    category: "Aceites y Lubricantes",
    unit: "FRASCO",
    brand: "Motul",
  },
  {
    sku: "PAS-DEL-200NS",
    name: "Pastillas de Freno Delanteras Pulsar 200 NS / Dominar",
    barcode: "7703456789012",
    price: 35000,
    cost: 24000,
    vatPct: 0,
    ipoPct: 0,
    stock: 18,
    category: "Frenos",
    unit: "JUEGO",
    brand: "Revo",
  },
  {
    sku: "ARR-CAS-P200",
    name: "Kit Arrastre Pulsar 200 NS Cassarella Paso 520 Reforzado",
    barcode: "7704567890123",
    price: 145000,
    cost: 110000,
    vatPct: 19,
    ipoPct: 0,
    stock: 6,
    category: "Transmisión",
    unit: "KIT",
    brand: "Cassarella",
  },
  {
    sku: "BUJ-NGK-CR9E",
    name: "Bujía NGK CR9E Cobre Convencional",
    barcode: "7705678901234",
    price: 18000,
    cost: 12000,
    vatPct: 19,
    ipoPct: 0,
    stock: 35,
    category: "Encendido",
    unit: "UNIDAD",
    brand: "NGK",
  },
  {
    sku: "LLA-MICH-10080",
    name: "Llanta Delantera Michelin Pilot Street 100/80-17 Sellomática",
    barcode: "7706789012345",
    price: 185000,
    cost: 148000,
    vatPct: 19,
    ipoPct: 0,
    stock: 4,
    category: "Llantas",
    unit: "UNIDAD",
    brand: "Michelin",
  },
  {
    sku: "FIL-KN-138",
    name: "Filtro de Aceite K&N KN-138 Alto Flujo Suzuki/Kawasaki",
    barcode: "7707890123456",
    price: 42000,
    cost: 31000,
    vatPct: 19,
    ipoPct: 0,
    stock: 9,
    category: "Filtros",
    unit: "UNIDAD",
    brand: "K&N",
  },
  {
    sku: "LIQ-MOT-DOT4",
    name: "Líquido de Frenos Motul DOT 4 500ml",
    barcode: "7708901234567",
    price: 26000,
    cost: 18500,
    vatPct: 19,
    ipoPct: 0,
    stock: 14,
    category: "Líquidos",
    unit: "FRASCO",
    brand: "Motul",
  },
  {
    sku: "CAD-DID-520VX3",
    name: "Cadena DID 520VX3 O-Ring Reforzada Gold 120L",
    barcode: "7709012345678",
    price: 230000,
    cost: 180000,
    vatPct: 19,
    ipoPct: 0,
    stock: 5,
    category: "Transmisión",
    unit: "UNIDAD",
    brand: "DID",
  },
  {
    sku: "CAS-SHAFT-582",
    name: "Casco Integral Shaft Pro Series 582 Matt Black Talla L",
    barcode: "7700123456789",
    price: 320000,
    cost: 250000,
    vatPct: 19,
    ipoPct: 0,
    stock: 3,
    category: "Accesorios y Seguridad",
    unit: "UNIDAD",
    brand: "Shaft",
  },
];

// In-memory fallback para Node.js / pruebas unitarias donde indexedDB no esté disponible
const memoryStores: Record<string, unknown> = {};

async function safeIdbGet<T>(key: string): Promise<T | null> {
  try {
    if (typeof window !== "undefined" && "indexedDB" in window) {
      return (await get<T>(key)) ?? null;
    }
  } catch {
    // Fallback a memoria
  }
  return (memoryStores[key] as T) ?? null;
}

/**
 * Persiste en IndexedDB y **dice si lo logró**.
 *
 * Antes devolvía `void` y se tragaba el error: con IndexedDB bloqueado (modo
 * privado, cuota llena, política del equipo) la venta quedaba sólo en memoria y
 * el POS imprimía la tirilla igual. Ahora el que llama puede negarse a cobrar.
 */
async function safeIdbSet<T>(key: string, value: T): Promise<boolean> {
  if (typeof window !== "undefined" && "indexedDB" in window) {
    try {
      await set(key, value);
      return true;
    } catch {
      return false;
    }
  }
  memoryStores[key] = value;
  return true;
}

/**
 * Busca productos en el catálogo disponible.
 * Soporta búsqueda en vivo contra backend con failover automático al catálogo local.
 */
export async function searchPOSProducts(
  query: string,
  tenant?: string,
): Promise<POSProduct[]> {
  const clean = query.trim().toLowerCase();

  // Intentar backend si hay red
  if (typeof window !== "undefined" && navigator.onLine) {
    try {
      const remote = await apiFetchJson<POSProduct[]>(
        `/api/pos/products?q=${encodeURIComponent(clean)}&limit=200`,
      );
      if (Array.isArray(remote) && remote.length > 0) {
        return remote;
      }
    } catch {
      // Intentar ruta alternativa de catálogo erp
      try {
        const remoteAlt = await apiFetchJson<POSProduct[]>(
          `/api/erp/catalog/products/search?q=${encodeURIComponent(clean)}&limit=200`,
        );
        if (Array.isArray(remoteAlt) && remoteAlt.length > 0) {
          return remoteAlt;
        }
      } catch {
        // Continuar con fallback local si el endpoint no está disponible
      }
    }
  }

  // Si el tenant es masvital, intentar cargar su catálogo completo
  if (tenant === "masvital") {
    try {
      const masvitalData = await import("@/data/catalog/masvital.json");
      if (masvitalData?.products) {
        const mvProducts: POSProduct[] = masvitalData.products.map((p) => ({
          sku: p.sku,
          name: p.name,
          barcode: p.barcode || p.sku,
          price: p.price ?? 0,
          vatPct: 0, // Varios productos de canasta/abarrotes son exentos
          ipoPct: 0,
          stock: p.stock ?? 10,
          category: p.category,
          unit: p.presentation || "UNIDAD",
          brand: p.brand,
          image: p.image,
        }));

        if (!clean) return mvProducts;

        return mvProducts.filter(
          (p) =>
            p.name.toLowerCase().includes(clean) ||
            p.sku.toLowerCase().includes(clean) ||
            (p.barcode && p.barcode.toLowerCase().includes(clean)),
        );
      }
    } catch {
      // Ignorar error y usar fallback
    }
  }

  // Si el tenant es motoshop, cargar catálogo completo local
  if (tenant === "motoshop" || !tenant) {
    try {
      const motoshopData = await import("@/data/catalog/motoshop.json");
      if (motoshopData?.products) {
        const msProducts: POSProduct[] = motoshopData.products.map((p) => ({
          sku: p.sku,
          name: p.name,
          barcode: p.barcode || p.sku,
          price: p.price ?? 0,
          vatPct: 19,
          ipoPct: 0,
          stock: p.stock ?? 0,
          category: p.category,
          unit: p.presentation || "UNIDAD",
          brand: p.brand,
        }));

        if (!clean) return msProducts.slice(0, 500);

        return msProducts.filter(
          (p) =>
            p.name.toLowerCase().includes(clean) ||
            p.sku.toLowerCase().includes(clean) ||
            (p.barcode && p.barcode.toLowerCase().includes(clean)) ||
            (p.category && p.category.toLowerCase().includes(clean)),
        );
      }
    } catch {
      // Ignorar error y usar MOTO_SHOP_SAMPLE_PRODUCTS
    }
  }

  if (!clean) return [...MOTO_SHOP_SAMPLE_PRODUCTS];

  return MOTO_SHOP_SAMPLE_PRODUCTS.filter(
    (p) =>
      p.name.toLowerCase().includes(clean) ||
      p.sku.toLowerCase().includes(clean) ||
      (p.barcode && p.barcode.toLowerCase().includes(clean)) ||
      (p.category && p.category.toLowerCase().includes(clean)) ||
      (p.brand && p.brand.toLowerCase().includes(clean)),
  );
}

/**
 * Busca un producto por código de barras exacto o por SKU.
 */
export async function findPOSProductByBarcode(
  barcodeOrSku: string,
  tenant?: string,
): Promise<POSProduct | null> {
  const code = barcodeOrSku.trim();
  if (!code) return null;

  const clean = code.toLowerCase();
  const products = await searchPOSProducts(code, tenant);
  const matched = products.find(
    (p) =>
      (p.barcode && p.barcode.trim().toLowerCase() === clean) ||
      p.sku.trim().toLowerCase() === clean,
  );

  return matched ?? null;
}

/**
 * Guarda o actualiza una venta en el POS.
 * Si no hay conexión, se encola en IndexedDB (idb-keyval) con status PENDING_SYNC.
 */
/**
 * Mensaje legible del rechazo del backend.
 *
 * El backend responde `{detail: {message, fields}}` en los 422 y
 * `{detail: {message, code, retryable}}` en los 503. Antes esto se descartaba y
 * el POS encolaba la venta como si fuera un corte de red: la venta se cobraba y
 * el ERP nunca la veía. (MasVital, 2026-10-27.)
 */
/** POST de la venta por el proxy same-origin (única definición de headers). */
async function postVenta(sale: SalePayload): Promise<Response> {
  return apiFetch("/api/pos/sales", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": sale.id,
      "X-Tenant": sale.tenant,
    },
    body: JSON.stringify(sale),
  });
}

interface PosSaleTotalsResponse {
  subfven?: number | string | null;
  totdct?: number | string | null;
  totiva?: number | string | null;
  totipo?: number | string | null;
  totfven?: number | string | null;
}

interface PosSaleResponse {
  success?: boolean;
  numfven?: number | string | null;
  prefven?: string | null;
  documentNumber?: string | null;
  codclase?: string | null;
  codcaj?: string | null;
  totals?: PosSaleTotalsResponse | null;
  createdAt?: string | null;
  fecfven?: string | null;
  /** Cajero que quedó en la factura (backend desde 2026-12-16). */
  cajero?: { nit?: string | null; nombre?: string | null; elegido?: boolean } | null;
}

function toFiniteNumber(
  value: number | string | null | undefined,
): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseServerTotals(
  totals: PosSaleTotalsResponse | null | undefined,
): ServerSaleTotals | undefined {
  if (!totals) return undefined;
  const totfven = toFiniteNumber(totals.totfven);
  if (totfven === undefined) return undefined;
  return {
    subfven: toFiniteNumber(totals.subfven),
    totdct: toFiniteNumber(totals.totdct),
    totiva: toFiniteNumber(totals.totiva),
    totipo: toFiniteNumber(totals.totipo),
    totfven,
  };
}

/**
 * Copia la identidad de factura real que devolvió el ERP a la venta local.
 * Si el backend no entrega número (o venimos de un flujo sin red), la venta
 * queda marcada como PROVISIONAL para no imprimir un número fabricado.
 */
function applyInvoiceIdentity(sale: SalePayload, body: PosSaleResponse | null): void {
  const prefven = body?.prefven != null ? String(body.prefven).trim() : "";
  const numfven = body?.numfven != null ? String(body.numfven).trim() : "";

  if (prefven && numfven) {
    sale.prefven = prefven;
    sale.numfven = numfven;
    sale.documentNumber = `${prefven} ${numfven.padStart(4, "0")}`;
    sale.provisional = false;
  } else if (typeof body?.documentNumber === "string" && body.documentNumber.trim()) {
    // Respaldo legacy: el backend sólo entrega el documento ya formateado.
    sale.documentNumber = body.documentNumber.trim();
    if (numfven) sale.numfven = numfven;
    if (prefven) sale.prefven = prefven;
    sale.provisional = false;
  } else {
    sale.provisional = true;
  }

  const serverTotals = parseServerTotals(body?.totals);
  if (serverTotals) {
    sale.serverTotals = serverTotals;
  }

  const codcaj = body?.codcaj != null ? String(body.codcaj).trim() : "";
  if (codcaj) {
    sale.codcaj = codcaj;
  }

  // La tirilla imprime el cajero que quedó en la factura. Una PC que todavía
  // no sabe de cajeros elegidos factura con el usuario con sesión.
  const cajeroFactura =
    typeof body?.cajero?.nombre === "string" ? body.cajero.nombre.trim() : "";
  if (cajeroFactura) {
    sale.cashier = cajeroFactura;
  } else if (sale.cajero_nit && sale.cajeroSesion) {
    sale.cashier = sale.cajeroSesion;
  }

  const serverCreatedAt =
    body?.createdAt != null
      ? String(body.createdAt).trim()
      : body?.fecfven != null
        ? String(body.fecfven).trim()
        : "";
  if (serverCreatedAt) {
    sale.serverCreatedAt = serverCreatedAt;
  }
}

/**
 * Reintenta UNA venta de la cola. Devuelve `ok` y el motivo si el servidor la
 * rechaza; la deja o la quita de la cola según el resultado.
 */
export async function syncPendingSale(
  id: string,
): Promise<{ ok: boolean; error?: string }> {
  const queue = (await safeIdbGet<SalePayload[]>(OFFLINE_SALES_STORE)) ?? [];
  const sale = queue.find((item) => item.id === id);
  if (!sale) return { ok: false, error: "La venta ya no está en la cola." };
  try {
    const resp = await postVenta(sale);
    if (resp.ok) {
      await saveRecentSale({ ...sale, status: "COMPLETED", offline: false });
      await quitarPendiente(id);
      return { ok: true };
    }
    const motivo = await mensajeDelRechazo(resp);
    await marcarErrorPendiente(id, motivo);
    return { ok: false, error: motivo };
  } catch (err) {
    const motivo = err instanceof Error ? err.message : String(err);
    await marcarErrorPendiente(id, motivo);
    return { ok: false, error: motivo };
  }
}

/** Descarta una venta de la cola local (decisión explícita del cajero). */
export async function discardPendingSale(id: string): Promise<void> {
  await quitarPendiente(id);
}

async function mensajeDelRechazo(resp: Response): Promise<string> {
  const crudo = await resp.text().catch(() => "");
  const generico = `El servidor rechazó la venta (${resp.status})`;
  if (!crudo.trim()) return generico;
  try {
    const data: unknown = JSON.parse(crudo);
    const cuerpo = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
    const detail = (cuerpo.detail ?? cuerpo) as Record<string, unknown> | string;
    if (typeof detail === "string") return detail;
    const mensaje = typeof detail.message === "string" ? detail.message : "";
    const fields =
      detail.fields && typeof detail.fields === "object"
        ? (detail.fields as Record<string, unknown>)
        : {};
    const detalle = Object.entries(fields)
      .slice(0, 3)
      .map(([campo, valor]) => `${campo}: ${String(valor)}`)
      .join(" · ");
    const armado = [mensaje, detalle].filter(Boolean).join(" — ");
    return armado || generico;
  } catch {
    // Respuesta no-JSON (por ejemplo el 503 en texto del primario caído).
    return `${generico}: ${crudo.trim().slice(0, 160)}`;
  }
}

/** ¿Vale la pena reintentar? Red caída o 5xx: sí. 4xx: no, se arregla a mano. */
function esReintentable(resp: Response): boolean {
  return resp.status >= 500;
}

export interface SubmitSaleResult {
  success: boolean;
  offline: boolean;
  sale: SalePayload;
  numfven?: string;
  codclase?: string;
  error?: string;
}

export async function submitSale(
  sale: SalePayload,
): Promise<SubmitSaleResult> {
  // Asegurar numeración de recibo si no viene
  const documentNumber =
    sale.documentNumber ||
    `POS-${new Date().getFullYear()}-${Date.now().toString().slice(-6)}`;

  const finalSale: SalePayload = {
    ...sale,
    documentNumber,
  };

  const isOnline = typeof window !== "undefined" ? navigator.onLine : false;

  if (isOnline) {
    try {
      // Same-origin, SIEMPRE: el token vive en una cookie httpOnly y sólo el
      // proxy de Next la convierte en `Authorization: Bearer`. Yendo directo al
      // backend (fetchWithFailover) el POST viaja sin token y vuelve 401: eso
      // dejó dos ventas de MasVital cobradas y sin registrar (2026-10-27).
      const resp = await postVenta(finalSale);

      if (resp.ok) {
        const cuerpo =
          typeof resp.json === "function"
            ? ((await resp.json().catch(() => null)) as PosSaleResponse | null)
            : null;
        // Adjunta la identidad de factura REAL del ERP (prefijo, número, caja,
        // totales autoritativos) para que la tirilla no improvise datos.
        applyInvoiceIdentity(finalSale, cuerpo);
        finalSale.status = "COMPLETED";
        finalSale.offline = false;
        await saveRecentSale(finalSale);
        return {
          success: true,
          offline: false,
          sale: finalSale,
          numfven:
            finalSale.numfven ??
            (cuerpo?.numfven != null ? String(cuerpo.numfven) : undefined),
          codclase:
            typeof cuerpo?.codclase === "string" && cuerpo.codclase.trim()
              ? cuerpo.codclase.trim()
              : undefined,
        };
      }
      if (!esReintentable(resp)) {
        // El servidor entendió la venta y la rechazó: encolarla sería mentirle
        // al cajero (cobra, imprime recibo y el ERP no tiene nada).
        const error = await mensajeDelRechazo(resp);
        finalSale.status = "PENDING_SYNC";
        finalSale.syncError = error;
        return { success: false, offline: false, sale: finalSale, error };
      }
      // 5xx: el ERP no pudo guardar. Se encola como antes.
    } catch {
      // Falla de red: encolar localmente
    }
  }

  // Modo offline: encolar venta para sincronización posterior.
  // No hay número oficial todavía: no inventar uno, marcar como PROVISIONAL.
  finalSale.status = "PENDING_SYNC";
  finalSale.offline = true;
  finalSale.provisional = true;
  finalSale.documentNumber = "";

  const persistida = await enqueueOfflineSale(finalSale);
  if (!persistida) {
    // Sin cola persistida la venta no existe en ningún lado: mejor decirle la
    // verdad al cajero que imprimir una tirilla de algo que se va a perder.
    return {
      success: false,
      offline: false,
      sale: finalSale,
      error:
        "No se pudo guardar la venta en este equipo (almacenamiento del navegador). No se registró.",
    };
  }
  await saveRecentSale(finalSale);

  return { success: true, offline: true, sale: finalSale };
}

/**
 * Cambia la cola en una sola transacción y dice si quedó guardada. Leer y
 * escribir por separado perdía la venta que se encolara en el medio, y ahora
 * la cola también cambia sola (`lib/pos/ventasPendientes.ts`).
 */
async function cambiarPendientes(
  cambio: (cola: SalePayload[]) => SalePayload[],
): Promise<boolean> {
  if (typeof window !== "undefined" && "indexedDB" in window) {
    try {
      await update<SalePayload[]>(OFFLINE_SALES_STORE, (cola) => cambio(cola ?? []));
    } catch {
      return false;
    }
  } else {
    memoryStores[OFFLINE_SALES_STORE] = cambio(
      (memoryStores[OFFLINE_SALES_STORE] as SalePayload[] | undefined) ?? [],
    );
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENTO_PENDIENTES));
  return true;
}

/** Quita una venta de la cola por id, sin tocar las demás. */
async function quitarPendiente(id: string): Promise<void> {
  await cambiarPendientes((cola) => cola.filter((sale) => sale.id !== id));
}

/** La venta sí había entrado a SgHermes: sale de la cola y queda como completada. */
export async function quitarPendienteRegistrada(id: string, documento: string): Promise<void> {
  const sale = (await getPendingSales()).find((item) => item.id === id);
  if (sale) {
    await saveRecentSale({
      ...sale,
      status: "COMPLETED",
      offline: false,
      provisional: false,
      documentNumber: documento || sale.documentNumber,
    });
  }
  await quitarPendiente(id);
}

/** Deja el motivo del último rechazo en esa venta, sin tocar las demás. */
async function marcarErrorPendiente(id: string, motivo: string): Promise<void> {
  await cambiarPendientes((cola) =>
    cola.map((sale) => (sale.id === id ? { ...sale, syncError: motivo } : sale)),
  );
}

async function enqueueOfflineSale(sale: SalePayload): Promise<boolean> {
  return cambiarPendientes((cola) =>
    cola.some((s) => s.id === sale.id)
      ? cola.map((s) => (s.id === sale.id ? sale : s))
      : [...cola, sale],
  );
}

async function saveRecentSale(sale: SalePayload): Promise<void> {
  const recents = (await safeIdbGet<SalePayload[]>(RECENT_SALES_STORE)) ?? [];
  const filtered = recents.filter((s) => s.id !== sale.id);
  filtered.unshift(sale);
  await safeIdbSet(RECENT_SALES_STORE, filtered.slice(0, 50));
}

export interface VentaPOSDetalle {
  numite: number;
  codprod: string;
  nomdet: string;
  candet: string;
  valuni: string;
  totdet: string;
  codbod: string;
  codmed: string;
}

export interface VentaPOSPago {
  codpag: string;
  forpag?: string | null;
  valpag: string;
  estado: string;
}

export interface VentaPOS {
  numfven: string;
  codclase: string;
  prefijo: string;
  documento: string;
  fecha: string;
  hora: string;
  cliente: string;
  nitter: string;
  vendedor: string;
  caja: string;
  formapago: string;
  total: string;
  estado: string;
  cajero: string;
  /**
   * Usuario con sesión que registró la venta, sólo cuando la caja eligió
   * otro cajero (backend desde 2026-12-16; antes no viene).
   */
  registro?: string | null;
  anulada: boolean;
  fecha_anulacion?: string | null;
  /** `null` en el respaldo de la nube: ahí no se sabe si vino del POS web. */
  origen?: "POS web" | "SgHermes" | null;
  lineas: VentaPOSDetalle[];
  pagos: VentaPOSPago[];
}

/** De dónde salió el listado cuando la PC del negocio no respondió. */
export interface RespaldoVentasPOS {
  /** `sin_pc` (respondió la nube) o `mysql_caida` (la PC sin su base). */
  motivo: string;
  /** Hora de la última factura que la PC alcanzó a subir (ISO, hora local). */
  ultima_factura: string | null;
  /** Facturas del día en el respaldo (puede ser más que las listadas). */
  total_facturas: number;
}

export interface ListadoVentasPOS {
  ventas: VentaPOS[];
  /** `respaldo`: copia de la nube; `en_vivo`: la MySQL de la PC. */
  fuente: "en_vivo" | "respaldo";
  respaldo: RespaldoVentasPOS | null;
}

/** Mensaje legible de un error del backend (JSON `detail` o texto). */
function mensajeDelBackend(cuerpo: string): string {
  try {
    const data: unknown = JSON.parse(cuerpo);
    const detail = data && typeof data === "object" ? (data as { detail?: unknown }).detail : null;
    if (typeof detail === "string" && detail.trim()) return detail;
    if (detail && typeof detail === "object") {
      const message = (detail as { message?: unknown }).message;
      if (typeof message === "string" && message.trim()) return message;
    }
  } catch {
    // No era JSON: se muestra el texto tal cual.
  }
  return cuerpo.slice(0, 160);
}

/**
 * Todas las facturas del día (POS web y SgHermes) y las anuladas: leídas en
 * vivo de la PC o, si la PC está apagada, del respaldo de la nube.
 *
 * No manda `limit`: el backend trae hasta 300 por día. Mandar un tope mayor
 * que el de un backend viejo (200) haría fallar la consulta en una PC que aún
 * no bajó la última versión.
 */
export async function consultarVentasPOS(fecha: string): Promise<ListadoVentasPOS> {
  const resp = await apiFetch(
    `/api/pos/sales?fecha=${encodeURIComponent(fecha)}`,
    { method: "GET", headers: { "X-Request-Id": generateRequestId() } },
  );
  if (!resp.ok) {
    const cuerpo = await resp.text().catch(() => "");
    throw new Error(
      cuerpo.trim()
        ? `No se pudieron leer las ventas: ${mensajeDelBackend(cuerpo)}`
        : "No se pudieron leer las ventas.",
    );
  }
  const data: unknown = await resp.json();
  const obj = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  const ventas = Array.isArray(obj.ventas) ? (obj.ventas as VentaPOS[]) : [];
  const respaldo =
    obj.fuente === "respaldo" && obj.respaldo && typeof obj.respaldo === "object"
      ? (obj.respaldo as RespaldoVentasPOS)
      : null;
  return { ventas, fuente: respaldo ? "respaldo" : "en_vivo", respaldo };
}

/** Ventas creadas por el POS web en ese día (con líneas y pagos). */
export async function listarVentasPOS(fecha: string): Promise<VentaPOS[]> {
  return (await consultarVentasPOS(fecha)).ventas;
}

/** Anula la factura en el ERP del negocio activo, con una clave reintentable. */
export async function anularVentaPOS(input: {
  codClase: string;
  numDocumento: string;
  motivo: string;
  idempotencyKey?: string;
}): Promise<{ seguimientoPendiente: boolean }> {
  const resp = await apiFetch(
    `/api/erp/documents/${encodeURIComponent(input.codClase)}/${encodeURIComponent(input.numDocumento)}/annulment`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": input.idempotencyKey ?? generateIdempotencyKey(),
        "X-Request-Id": generateRequestId(),
      },
      body: JSON.stringify({ motivo: input.motivo.trim() }),
    },
  );
  if (resp.ok) {
    const body = await resp.json().catch(() => null) as {
      seguimiento_pendiente?: unknown;
    } | null;
    return { seguimientoPendiente: body?.seguimiento_pendiente === true };
  }

  const body = await resp.json().catch(() => null) as {
    detail?: string | { message?: string };
  } | null;
  const detail = body?.detail;
  const message = typeof detail === "string"
    ? detail
    : detail?.message;
  throw new Error(message || "No se pudo anular la factura en SgHermes.");
}

const CODPAG_TO_METHOD: Record<string, PaymentMethod> = {
  F01: "EFECTIVO",
  "01": "EFECTIVO",
  F03: "DATAFONO",
  "03": "DATAFONO",
  F05: "TRANSFERENCIA",
  "05": "TRANSFERENCIA",
  F07: "TRANSFERENCIA",
  "07": "TRANSFERENCIA",
  F10: "CREDITO",
  "10": "CREDITO",
};

/**
 * Reconstruye un `SalePayload` desde una venta persistida (`VentaPOS`) para
 * poder reabrir e imprimir la tirilla en cualquier momento desde /pos/facturas.
 */
export function ventaPosToSalePayload(venta: VentaPOS, tenant: string): SalePayload {
  const totalNum = Number(venta.total) || 0;
  const items: CartItem[] = venta.lineas.map((l) => {
    const qty = Number(l.candet) || 0;
    const unit = Number(l.valuni) || 0;
    const lineTotal = Number(l.totdet) || 0;
    return {
      id: `${venta.numfven}-${l.numite}`,
      product: {
        sku: l.codprod,
        name: l.nomdet,
        price: unit,
        unit: l.codmed || "UNIDAD",
      },
      candet: qty,
      valuni: unit,
      discountPct: 0,
      dctpes: 0,
      vatPct: 0,
      ivapes: 0,
      ipoPct: 0,
      ipopes: 0,
      totdet: lineTotal,
    };
  });

  const itemCount = items.reduce((acc, it) => acc + it.candet, 0);
  const payments: PaymentEntry[] =
    venta.pagos.length > 0
      ? venta.pagos.map((p, idx) => {
          const code = (p.codpag || "").trim().toUpperCase();
          return {
            id: `${venta.numfven}-pago-${idx}`,
            method:
              CODPAG_TO_METHOD[code] ??
              (p.forpag?.toUpperCase().includes("CONSIGNACION") || p.forpag?.toUpperCase().includes("TRANSFERENCIA")
                ? "TRANSFERENCIA"
                : ((code || "EFECTIVO") as PaymentMethod)),
            amount: Number(p.valpag) || 0,
          };
        })
      : [
          {
            id: `${venta.numfven}-pago-0`,
            method:
              CODPAG_TO_METHOD[(venta.formapago || "").trim().toUpperCase()] ??
              "EFECTIVO",
            amount: totalNum,
          },
        ];

  const horaNorm =
    venta.hora && /^\d{2}:\d{2}$/.test(venta.hora.trim())
      ? `${venta.hora.trim()}:00`
      : venta.hora?.trim() ?? "";
  const candidateIso =
    venta.fecha && horaNorm
      ? `${venta.fecha}T${horaNorm}-05:00`
      : venta.fecha
        ? `${venta.fecha}T12:00:00-05:00`
        : new Date().toISOString();
  const safeIso = Number.isNaN(new Date(candidateIso).getTime())
    ? new Date().toISOString()
    : candidateIso;

  const prefven = (venta.prefijo || "").trim() || "FVP";

  return {
    id: `${venta.codclase}-${venta.numfven}`,
    documentType: "POS_TICKET",
    documentNumber: venta.documento || `${prefven} ${venta.numfven.padStart(4, "0")}`,
    numfven: venta.numfven,
    prefven,
    provisional: false,
    codcaj: venta.caja?.trim() || undefined,
    serverCreatedAt: safeIso,
    customer: {
      id: venta.nitter || "222222222",
      name: venta.cliente || "Consumidor Final",
      nit: venta.nitter || "222222222",
    },
    items,
    totals: {
      subtotal: totalNum,
      totalDiscount: 0,
      netSubtotal: totalNum,
      totalVat: 0,
      totalIpo: 0,
      total: totalNum,
      itemCount,
      lineCount: items.length,
    },
    serverTotals: {
      subfven: totalNum,
      totdct: 0,
      totiva: 0,
      totipo: 0,
      totfven: totalNum,
    },
    payments,
    cashReceived: totalNum,
    changeGiven: 0,
    cashier: venta.cajero || "Cajero",
    tenant,
    createdAt: safeIso,
    status: "COMPLETED",
  };
}

export interface ComprobanteFotoRef {
  cod_clase: string;
  num_documento: string;
  fecha: string;
}

/** Ruta same-origin para visualizar la foto de un comprobante de transferencia. */
export function urlComprobanteFoto(
  codClase: string,
  numDocumento: string,
  fecha: string,
): string {
  return (
    `/api/pos/sales/${encodeURIComponent(codClase)}` +
    `/${encodeURIComponent(numDocumento)}/comprobante-foto?fecha=${encodeURIComponent(fecha)}`
  );
}

/** Sube la foto opcional del comprobante después de registrar la venta POS. */
export async function subirComprobanteFoto(params: {
  codClase: string;
  numDocumento: string;
  fecha: string;
  blob: Blob;
  contentType: string;
  tenant?: string;
}): Promise<boolean> {
  const url = urlComprobanteFoto(params.codClase, params.numDocumento, params.fecha);
  const headers: Record<string, string> = {
    "Content-Type": params.contentType || "image/jpeg",
    "X-Request-Id": generateRequestId(),
  };
  if (params.tenant) {
    headers["X-Tenant"] = params.tenant;
  }
  try {
    const resp = await apiFetch(url, {
      method: "POST",
      headers,
      body: params.blob,
    });
    return resp.ok;
  } catch {
    return false;
  }
}

/** Lista en una sola llamada las facturas del día con foto de comprobante guardada. */
export async function listarComprobantesFoto(
  fecha: string,
): Promise<ComprobanteFotoRef[]> {
  try {
    const resp = await apiFetch(
      `/api/pos/comprobantes-foto?fecha=${encodeURIComponent(fecha)}`,
      { method: "GET", headers: { "X-Request-Id": generateRequestId() } },
    );
    if (!resp.ok) return [];
    const data: unknown = await resp.json();
    return data && typeof data === "object" && Array.isArray((data as { fotos?: unknown }).fotos)
      ? (data as { fotos: ComprobanteFotoRef[] }).fotos
      : [];
  } catch {
    return [];
  }
}

export async function getPendingSales(): Promise<SalePayload[]> {
  return (await safeIdbGet<SalePayload[]>(OFFLINE_SALES_STORE)) ?? [];
}

export async function getRecentSales(): Promise<SalePayload[]> {
  return (await safeIdbGet<SalePayload[]>(RECENT_SALES_STORE)) ?? [];
}

/**
 * Reintenta sincronizar ventas pendientes con el backend.
 */
export async function flushPendingSales(): Promise<{
  synced: number;
  failed: number;
  error?: string;
}> {
  const queue = await getPendingSales();
  if (queue.length === 0) return { synced: 0, failed: 0 };

  let synced = 0;
  let failed = 0;
  const errores: string[] = [];

  for (const sale of queue) {
    try {
      const resp = await postVenta(sale);

      if (resp.ok) {
        sale.status = "COMPLETED";
        sale.offline = false;
        synced++;
        await saveRecentSale(sale);
        // Se quita SÓLO esta venta: reescribir el array completo borraba las
        // que se encolaran mientras el flush corría (pérdida real de ventas).
        await quitarPendiente(sale.id);
      } else {
        failed++;
        const motivo = await mensajeDelRechazo(resp);
        errores.push(motivo);
        await marcarErrorPendiente(sale.id, motivo);
      }
    } catch (err) {
      failed++;
      const motivo = err instanceof Error ? err.message : String(err);
      errores.push(motivo);
      await marcarErrorPendiente(sale.id, motivo);
    }
  }

  return { synced, failed, ...(errores[0] ? { error: errores[0] } : {}) };
}

/**
 * Obtiene o inicializa la sesión de caja activa desde almacenamiento local o backend.
 */
export async function getActiveCashSession(
  tenant: string,
): Promise<CashSession | null> {
  return await safeIdbGet<CashSession>(`${ACTIVE_SESSION_STORE}-${tenant}`);
}

/**
 * Guarda el estado actual de la sesión de caja en almacenamiento local.
 */
export async function saveCashSession(session: CashSession): Promise<void> {
  await safeIdbSet(`${ACTIVE_SESSION_STORE}-${session.tenant}`, session);
}

/**
 * Registra un movimiento de efectivo (Ingreso/Egreso).
 */
export async function recordCashMovement(
  sessionId: string,
  type: CashMovement["type"],
  amount: number,
  reason: string,
  cashier: string,
): Promise<CashMovement> {
  return {
    id: `mov-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
    sessionId,
    type,
    amount,
    reason,
    cashier,
    createdAt: new Date().toISOString(),
  };
}
