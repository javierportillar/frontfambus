/**
 * Capa de API para POS y Gestión de Caja con tolerancia a fallos y resiliencia offline.
 * Utiliza idb-keyval para la cola offline cuando no hay conectividad.
 */

import { get, set } from "idb-keyval";
import { apiFetch, apiFetchJson } from "./client";
import type {
  CashMovement,
  CashSession,
  POSProduct,
  SalePayload,
  ServerSaleTotals,
} from "@/lib/pos/types";

const OFFLINE_SALES_STORE = "pending-pos-sales";
const RECENT_SALES_STORE = "recent-pos-sales";
const ACTIVE_SESSION_STORE = "active-pos-session";

// Aislamiento multi-tenant: cada tenant tiene su propia cola offline y su propio
// historial de ventas recientes. Nunca se comparte una clave global porque una
// venta de otro tenant filtraría identidad/datos entre negocios.
function offlineStoreKey(tenant: string): string {
  return `${OFFLINE_SALES_STORE}-${tenant}`;
}

function recentStoreKey(tenant: string): string {
  return `${RECENT_SALES_STORE}-${tenant}`;
}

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

async function safeIdbSet<T>(key: string, value: T): Promise<void> {
  try {
    if (typeof window !== "undefined" && "indexedDB" in window) {
      await set(key, value);
    }
  } catch {
    // Fallback a memoria
  }
  memoryStores[key] = value;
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

  const products = await searchPOSProducts("", tenant);
  const matched = products.find(
    (p) =>
      (p.barcode && p.barcode.trim() === code) ||
      p.sku.trim().toLowerCase() === code.toLowerCase(),
  );

  return matched ?? null;
}

/** Respuesta real de ``POST /api/pos/sales`` (ver erp/pos/router.py). */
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
  codcaj?: string | null;
  totals?: PosSaleTotalsResponse | null;
  createdAt?: string | null;
  fecfven?: string | null;
}

function toFiniteNumber(value: number | string | null | undefined): number | undefined {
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
 * Extrae el mensaje legible del ``detail`` que devuelve FastAPI.
 * Puede ser string, ``{message, fields}`` o cualquier objeto anidado.
 */
async function readErrorDetail(resp: Response): Promise<string> {
  let parsed: unknown = null;
  try {
    parsed = await resp.json();
  } catch {
    try {
      const text = await resp.text();
      if (text.trim()) return text.trim();
    } catch {
      // Sin body
    }
  }

  if (typeof parsed === "string" && parsed.trim()) return parsed.trim();
  if (parsed && typeof parsed === "object") {
    const detail = (parsed as { detail?: unknown }).detail;
    if (typeof detail === "string" && detail.trim()) return detail.trim();
    if (detail && typeof detail === "object") {
      const message = (detail as { message?: unknown }).message;
      if (typeof message === "string" && message.trim()) return message.trim();
    }
    const message = (parsed as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  return `No se pudo registrar la venta (HTTP ${resp.status}).`;
}

function saleRequestInit(sale: SalePayload): RequestInit {
  return {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": sale.id,
      "X-Tenant": sale.tenant,
    },
    body: JSON.stringify(sale),
  };
}

function enqueueOffline(finalSale: SalePayload): SalePayload {
  finalSale.status = "PENDING_SYNC";
  finalSale.offline = true;
  finalSale.provisional = true;
  finalSale.documentNumber = "";
  return finalSale;
}

/**
 * Guarda o actualiza una venta en el POS.
 * Online: usa el cliente same-origin autenticado (Bearer vía proxy).
 * - 2xx: guarda el número y totales REALES del ERP.
 * - 4xx: error de negocio; NO encola, NO se abre tirilla.
 * - 5xx o falla de red: se encola como PENDING_SYNC (tirilla PROVISIONAL).
 */
export async function submitSale(
  sale: SalePayload,
): Promise<{ success: boolean; offline: boolean; sale: SalePayload; error?: string }> {
  const finalSale: SalePayload = { ...sale };

  const isOnline = typeof window !== "undefined" ? navigator.onLine : false;

  if (isOnline) {
    let resp: Response;
    try {
      resp = await apiFetch("/api/pos/sales", saleRequestInit(finalSale));
    } catch {
      // Falla de red: encolar localmente
      enqueueOffline(finalSale);
      await enqueueOfflineSale(finalSale);
      await saveRecentSale(finalSale);
      return { success: true, offline: true, sale: finalSale };
    }

    if (resp.ok) {
      const body = (await resp.json().catch(() => null)) as PosSaleResponse | null;
      applyInvoiceIdentity(finalSale, body);
      finalSale.status = "COMPLETED";
      finalSale.offline = false;
      await saveRecentSale(finalSale);
      return { success: true, offline: false, sale: finalSale };
    }

    if (resp.status >= 400 && resp.status < 500) {
      // Error de negocio: no encolar, no marcar completada, no imprimir.
      const error = await readErrorDetail(resp);
      finalSale.status = "CANCELLED";
      finalSale.offline = false;
      finalSale.provisional = true;
      return { success: false, offline: false, sale: finalSale, error };
    }

    // 5xx: se trata como caída del backend y se encola.
  }

  // Modo offline: encolar venta para sincronización posterior.
  // No hay número oficial todavía: no inventar uno, marcar como PROVISIONAL.
  enqueueOffline(finalSale);
  await enqueueOfflineSale(finalSale);
  await saveRecentSale(finalSale);

  return { success: true, offline: true, sale: finalSale };
}

async function enqueueOfflineSale(sale: SalePayload): Promise<void> {
  const key = offlineStoreKey(sale.tenant);
  const queue = (await safeIdbGet<SalePayload[]>(key)) ?? [];
  const existingIdx = queue.findIndex((s) => s.id === sale.id);
  if (existingIdx >= 0) {
    queue[existingIdx] = sale;
  } else {
    queue.push(sale);
  }
  await safeIdbSet(key, queue);
}

async function saveRecentSale(sale: SalePayload): Promise<void> {
  const key = recentStoreKey(sale.tenant);
  const recents = (await safeIdbGet<SalePayload[]>(key)) ?? [];
  // Doble defensa: además de la clave por tenant, se filtra por identidad.
  const filtered = recents.filter((s) => s.id !== sale.id && s.tenant === sale.tenant);
  filtered.unshift(sale);
  await safeIdbSet(key, filtered.slice(0, 50));
}

export async function getPendingSales(tenant: string): Promise<SalePayload[]> {
  const queue = (await safeIdbGet<SalePayload[]>(offlineStoreKey(tenant))) ?? [];
  return queue.filter((s) => s.tenant === tenant);
}

export async function getRecentSales(tenant: string): Promise<SalePayload[]> {
  const recents = (await safeIdbGet<SalePayload[]>(recentStoreKey(tenant))) ?? [];
  return recents.filter((s) => s.tenant === tenant);
}

/**
 * Reintenta sincronizar SOLO las ventas pendientes del tenant indicado.
 * Cada venta se envía con su propio `X-Tenant` (ver `saleRequestInit`), de modo
 * que una cola de un tenant nunca se escribe en el libro de otro.
 */
export async function flushPendingSales(tenant: string): Promise<{
  synced: number;
  failed: number;
}> {
  const queue = await getPendingSales(tenant);
  if (queue.length === 0) return { synced: 0, failed: 0 };

  const remaining: SalePayload[] = [];
  let synced = 0;
  let failed = 0;

  for (const sale of queue) {
    let resp: Response;
    try {
      resp = await apiFetch("/api/pos/sales", saleRequestInit(sale));
    } catch (err) {
      failed++;
      sale.syncError = err instanceof Error ? err.message : String(err);
      remaining.push(sale);
      continue;
    }

    if (resp.ok) {
      const body = (await resp.json().catch(() => null)) as PosSaleResponse | null;
      applyInvoiceIdentity(sale, body);
      sale.status = "COMPLETED";
      sale.offline = false;
      sale.syncError = undefined;
      synced++;
      await saveRecentSale(sale);
      continue;
    }

    if (resp.status >= 400 && resp.status < 500) {
      // Error de negocio: se mantiene en cola con el motivo, sin marcar completada.
      failed++;
      sale.syncError = await readErrorDetail(resp);
      remaining.push(sale);
      continue;
    }

    // 5xx: se reintenta en un próximo flush.
    failed++;
    sale.syncError = `Servidor no disponible (HTTP ${resp.status}).`;
    remaining.push(sale);
  }

  await safeIdbSet(offlineStoreKey(tenant), remaining);
  return { synced, failed };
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
