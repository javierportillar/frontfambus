/**
 * Catálogo de productos del POS guardado en el navegador.
 *
 * Antes, cada lectura de la pistola iba hasta la PC del negocio (Vercel →
 * túnel → FastAPI → MySQL con `LIKE '%código%'` sobre toda la tabla) y el
 * producto tardaba segundos en aparecer. Ahora:
 *
 * - Al abrir la caja se baja el catálogo completo una vez
 *   (`GET /api/pos/products/catalog`) y se guarda en IndexedDB: al recargar la
 *   página la pistola ya funciona antes de que responda la red.
 * - El código leído se busca aquí, sin red: el producto entra al instante.
 * - En segundo plano se confirma ese producto con la PC (búsqueda exacta con
 *   índice, `GET /api/pos/products/by-code`). Si el precio cambió en SgHermes,
 *   la línea se corrige sola (salvo que el cajero ya le haya puesto otro).
 * - Un código que no está en la copia (producto recién creado) se pregunta a
 *   la PC con la búsqueda exacta y dispara una recarga del catálogo.
 * - La copia se refresca cada pocos minutos con la caja visible, al volver a
 *   la pestaña y cuando Maestros avisa que creó o editó un producto. Si nada
 *   cambió el servidor responde 304 (ETag) y no viaja el catálogo.
 *
 * Si la PC todavía no tiene las rutas nuevas (los nodos se actualizan cada
 * 30 min), todo cae a la búsqueda de siempre con una sola consulta.
 */

import { useEffect, useSyncExternalStore } from "react";
import { get, set } from "idb-keyval";
import { apiFetch } from "@/lib/api/client";
import { searchPOSProducts } from "@/lib/api/pos";
import {
  escucharCambiosDeCatalogo,
  olvidarAvisosParaPruebas,
  ultimoCambioDeCatalogo,
} from "./catalogoAviso";
import { resolverProductoParaEnter } from "./quickScan";
import { usePOSStore } from "./store";
import type { POSProduct } from "./types";

/** Antigüedad a partir de la cual se vuelve a bajar el catálogo. */
export const REFRESCO_CATALOGO_MS = 3 * 60_000;
/** Cada cuánto se revisa si toca refrescar (sólo con la pestaña visible). */
const REVISION_MS = 60_000;
/** Un producto ya confirmado con la PC no se vuelve a preguntar en este lapso. */
const CONFIRMACION_MS = 60_000;
/** Si la PC aún no tiene una ruta nueva, no se insiste durante este lapso. */
const ESPERA_RUTA_FALTANTE_MS = 5 * 60_000;
/** Una copia guardada más vieja que esto no se usa al abrir la caja. */
const COPIA_MAXIMA_MS = 24 * 60 * 60_000;
/** Igual que el backend: el modal muestra hasta 200 filas. */
const LIMITE_BUSQUEDA = 200;

const RUTA_CATALOGO = "/api/pos/products/catalog";
const RUTA_POR_CODIGO = "/api/pos/products/by-code";

interface Catalogo {
  productos: POSProduct[];
  /** Código interno y código de barras (en minúsculas) → producto. */
  porCodigo: Map<string, POSProduct>;
  /** Texto normalizado de cada producto, en el mismo orden, para buscar. */
  textos: string[];
  sincronizadoEn: number;
  fuente: string;
  version: number;
}

interface CatalogoRespuesta {
  fuente?: string;
  columnas?: unknown;
  filas?: unknown;
}

interface CopiaGuardada {
  columnas: string[];
  filas: unknown[][];
  fuente: string;
  sincronizadoEn: number;
}

/** Producto tal como lo serializa el backend (`ProductSearchResult`). */
interface ProductoServidor {
  sku?: unknown;
  name?: unknown;
  barcode?: unknown;
  price?: unknown;
  stock?: unknown;
  category?: unknown;
}

export type Resolucion =
  | { tipo: "producto"; producto: POSProduct }
  | { tipo: "varios"; candidatos: POSProduct[] }
  | { tipo: "ninguno" };

const catalogos = new Map<string, Catalogo>();
const sincronizando = new Map<string, Promise<void>>();
const rutaFaltanteHasta = new Map<string, number>();
const confirmadoEn = new Map<string, number>();
const oyentes = new Set<() => void>();
let ultimaVersion = 0;

function claveCopia(tenant: string): string {
  return `pos-catalogo:${tenant}`;
}

function claveCodigo(codigo: string): string {
  return codigo.trim().toLowerCase();
}

/** Minúsculas y sin tildes: "Jabón" se encuentra escribiendo "jabon". */
function normalizar(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

function texto(valor: unknown): string {
  return valor === null || valor === undefined ? "" : String(valor).trim();
}

function aProducto(p: ProductoServidor): POSProduct {
  return {
    sku: texto(p.sku),
    name: texto(p.name),
    barcode: texto(p.barcode) || texto(p.sku),
    price: Math.max(0, Number(p.price) || 0),
    stock: Number(p.stock) || 0,
    category: texto(p.category) || undefined,
  };
}

function filasAProductos(columnas: string[], filas: unknown[][]): POSProduct[] {
  const productos: POSProduct[] = [];
  for (const fila of filas) {
    if (!Array.isArray(fila)) continue;
    const crudo: Record<string, unknown> = {};
    columnas.forEach((columna, i) => {
      crudo[columna] = fila[i];
    });
    const producto = aProducto(crudo);
    if (producto.sku) productos.push(producto);
  }
  return productos;
}

function avisar(): void {
  for (const oyente of oyentes) oyente();
}

function instalar(
  tenant: string,
  productos: POSProduct[],
  fuente: string,
  sincronizadoEn: number,
): void {
  const porCodigo = new Map<string, POSProduct>();
  // Primero los códigos internos: si un código de barras de un producto es el
  // código interno de otro, gana el código interno (igual que el backend).
  for (const p of productos) {
    const clave = claveCodigo(p.sku);
    if (clave && !porCodigo.has(clave)) porCodigo.set(clave, p);
  }
  for (const p of productos) {
    const clave = p.barcode ? claveCodigo(p.barcode) : "";
    if (clave && !porCodigo.has(clave)) porCodigo.set(clave, p);
  }
  catalogos.set(tenant, {
    productos,
    porCodigo,
    textos: productos.map((p) => normalizar(`${p.sku} ${p.barcode ?? ""} ${p.name}`)),
    sincronizadoEn,
    fuente,
    version: ++ultimaVersion,
  });
  avisar();
}

function rutaDisponible(tenant: string, ruta: string): boolean {
  return (rutaFaltanteHasta.get(`${tenant} ${ruta}`) ?? 0) <= Date.now();
}

/** 404/405 = la PC aún corre el backend anterior (se actualiza cada 30 min). */
function anotarRutaFaltante(tenant: string, ruta: string, resp: Response): boolean {
  if (resp.status !== 404 && resp.status !== 405) return false;
  rutaFaltanteHasta.set(`${tenant} ${ruta}`, Date.now() + ESPERA_RUTA_FALTANTE_MS);
  return true;
}

async function hidratarDesdeCopia(tenant: string): Promise<void> {
  if (catalogos.has(tenant)) return;
  try {
    const copia = await get<CopiaGuardada>(claveCopia(tenant));
    if (
      !copia ||
      !Array.isArray(copia.columnas) ||
      !Array.isArray(copia.filas) ||
      Date.now() - copia.sincronizadoEn > COPIA_MAXIMA_MS ||
      catalogos.has(tenant)
    ) {
      return;
    }
    instalar(tenant, filasAProductos(copia.columnas, copia.filas), copia.fuente, copia.sincronizadoEn);
  } catch {
    // IndexedDB bloqueado (modo privado, política del equipo): sólo red.
  }
}

async function bajarCatalogo(tenant: string): Promise<void> {
  if (!rutaDisponible(tenant, RUTA_CATALOGO)) return;
  let cuerpo: CatalogoRespuesta;
  try {
    const resp = await apiFetch(RUTA_CATALOGO, { headers: { "X-Tenant": tenant } });
    if (anotarRutaFaltante(tenant, RUTA_CATALOGO, resp) || !resp.ok) return;
    cuerpo = (await resp.json()) as CatalogoRespuesta;
  } catch {
    return;
  }
  const { columnas, filas } = cuerpo;
  if (!Array.isArray(columnas) || !Array.isArray(filas) || filas.length === 0) return;

  const fuente = typeof cuerpo.fuente === "string" ? cuerpo.fuente : "desconocida";
  const ahora = Date.now();
  // Del respaldo en la nube (PC apagada): sirve, pero se reintenta pronto.
  const sincronizadoEn = fuente === "respaldo" ? ahora - REFRESCO_CATALOGO_MS + 30_000 : ahora;
  const nombres = columnas.map(String);
  instalar(tenant, filasAProductos(nombres, filas as unknown[][]), fuente, sincronizadoEn);
  try {
    const copia: CopiaGuardada = {
      columnas: nombres,
      filas: filas as unknown[][],
      fuente,
      sincronizadoEn,
    };
    await set(claveCopia(tenant), copia);
  } catch {
    // Sin IndexedDB sólo se pierde el arranque instantáneo tras recargar.
  }
}

/**
 * Baja el catálogo si la copia está vencida (o siempre, con `forzar`).
 * Llamadas simultáneas comparten la misma descarga.
 */
export function sincronizarCatalogo(
  tenant: string | undefined,
  { forzar = false }: { forzar?: boolean } = {},
): Promise<void> {
  if (!tenant || typeof window === "undefined") return Promise.resolve();
  const enCurso = sincronizando.get(tenant);
  if (enCurso) {
    return forzar ? enCurso.then(() => sincronizarCatalogo(tenant, { forzar })) : enCurso;
  }
  const tarea = (async () => {
    await hidratarDesdeCopia(tenant);
    const actual = catalogos.get(tenant);
    const vencido =
      !actual ||
      Date.now() - actual.sincronizadoEn >= REFRESCO_CATALOGO_MS ||
      actual.sincronizadoEn < ultimoCambioDeCatalogo();
    if (forzar || vencido) await bajarCatalogo(tenant);
  })().finally(() => {
    sincronizando.delete(tenant);
  });
  sincronizando.set(tenant, tarea);
  return tarea;
}

/** Producto con ese código interno o de barras en la copia local; sin red. */
export function productoEnCatalogo(tenant: string | undefined, codigo: string): POSProduct | null {
  if (!tenant) return null;
  return catalogos.get(tenant)?.porCodigo.get(claveCodigo(codigo)) ?? null;
}

/**
 * Búsqueda del modal en la copia local: todas las palabras, en cualquier
 * orden, en el código, el código de barras o el nombre; el código exacto
 * primero. `null` si todavía no hay copia (el modal usa la red).
 */
export function buscarEnCatalogo(
  tenant: string | undefined,
  consulta: string,
  limite = LIMITE_BUSQUEDA,
): POSProduct[] | null {
  const catalogo = tenant ? catalogos.get(tenant) : undefined;
  if (!catalogo) return null;
  const palabras = normalizar(consulta).split(/\s+/).filter(Boolean);
  if (palabras.length === 0) return catalogo.productos.slice(0, limite);

  const exacto = catalogo.porCodigo.get(claveCodigo(consulta));
  const resultado: POSProduct[] = exacto ? [exacto] : [];
  for (let i = 0; i < catalogo.productos.length && resultado.length < limite; i++) {
    const producto = catalogo.productos[i]!;
    if (producto === exacto) continue;
    const textoProducto = catalogo.textos[i]!;
    if (palabras.every((palabra) => textoProducto.includes(palabra))) resultado.push(producto);
  }
  return resultado;
}

/** Pone o reemplaza un producto en la copia local (p. ej. recién creado). */
function guardarEnCatalogo(tenant: string, producto: POSProduct): void {
  const catalogo = catalogos.get(tenant);
  if (!catalogo) return;
  const sinEl = catalogo.productos.filter((p) => p.sku !== producto.sku);
  instalar(tenant, [...sinEl, producto], catalogo.fuente, catalogo.sincronizadoEn);
}

function exactoEnLista(codigo: string, lista: readonly POSProduct[]): POSProduct | null {
  const clave = claveCodigo(codigo);
  return (
    lista.find((p) => claveCodigo(p.sku) === clave) ??
    lista.find((p) => Boolean(p.barcode) && claveCodigo(p.barcode ?? "") === clave) ??
    null
  );
}

async function pedirPorCodigo(
  tenant: string,
  codigo: string,
): Promise<{ producto: POSProduct | null } | null> {
  if (!rutaDisponible(tenant, RUTA_POR_CODIGO)) return null;
  try {
    const resp = await apiFetch(`${RUTA_POR_CODIGO}?code=${encodeURIComponent(codigo)}`, {
      headers: { "X-Tenant": tenant },
    });
    if (anotarRutaFaltante(tenant, RUTA_POR_CODIGO, resp) || !resp.ok) return null;
    const cuerpo = (await resp.json()) as { producto?: ProductoServidor | null };
    return { producto: cuerpo?.producto ? aProducto(cuerpo.producto) : null };
  } catch {
    return null;
  }
}

/**
 * Confirma con la PC, sin hacer esperar al cajero, el producto que acaba de
 * entrar desde la copia local. Si el precio cambió en SgHermes se corrige la
 * línea y se vuelve a bajar el catálogo.
 */
export function confirmarConServidor(tenant: string | undefined, producto: POSProduct): void {
  if (!tenant || typeof window === "undefined") return;
  const ahora = Date.now();
  const clave = `${tenant} ${producto.sku}`;
  const catalogo = catalogos.get(tenant);
  if ((confirmadoEn.get(clave) ?? 0) > ahora - CONFIRMACION_MS) return;
  // Recién bajado de MySQL: ya está confirmado.
  if (catalogo && catalogo.fuente !== "respaldo" && ahora - catalogo.sincronizadoEn < CONFIRMACION_MS) {
    return;
  }
  confirmadoEn.set(clave, ahora);

  void (async () => {
    const respuesta = await pedirPorCodigo(tenant, producto.sku);
    const fresco = respuesta?.producto;
    if (!fresco || fresco.sku !== producto.sku) return;
    guardarEnCatalogo(tenant, fresco);
    const precioAnterior = Number(producto.price) || 0;
    if (fresco.price === precioAnterior) return;
    const pos = usePOSStore.getState();
    if (pos.currentTenant === tenant) {
      pos.actualizarPrecioDeCatalogo(producto.sku, precioAnterior, fresco.price);
    }
    void sincronizarCatalogo(tenant, { forzar: true });
  })();
}

/**
 * Qué hacer con lo que llegó al buscador (pistola o teclado + Enter):
 * 1. Código en la copia local → al instante (y se confirma en segundo plano).
 * 2. Código exacto en la PC (búsqueda con índice) → producto nuevo para la
 *    copia: se agrega y se recarga el catálogo.
 * 3. Si no es un código (`soloCodigo` falso): coincidencia por nombre en la
 *    copia o, sin copia, la búsqueda de siempre.
 */
export async function resolverEntrada(
  tenant: string | undefined,
  consulta: string,
  { soloCodigo = false }: { soloCodigo?: boolean } = {},
): Promise<Resolucion> {
  const limpia = consulta.trim();
  if (!limpia) return { tipo: "ninguno" };

  const local = productoEnCatalogo(tenant, limpia);
  if (local) {
    confirmarConServidor(tenant, local);
    return { tipo: "producto", producto: local };
  }

  let candidatos: POSProduct[] | null = null;
  const exacto = tenant ? await pedirPorCodigo(tenant, limpia) : null;
  if (exacto?.producto) {
    if (tenant && catalogos.has(tenant)) {
      guardarEnCatalogo(tenant, exacto.producto);
      void sincronizarCatalogo(tenant, { forzar: true });
    }
    return { tipo: "producto", producto: exacto.producto };
  }
  if (!exacto) {
    // PC sin la ruta nueva o sin red: la búsqueda de siempre, una sola vez.
    candidatos = await searchPOSProducts(limpia, tenant);
    const porCodigo = exactoEnLista(limpia, candidatos);
    if (porCodigo) return { tipo: "producto", producto: porCodigo };
  }
  if (soloCodigo) return { tipo: "ninguno" };

  candidatos ??= buscarEnCatalogo(tenant, limpia) ?? (await searchPOSProducts(limpia, tenant));
  const unico = resolverProductoParaEnter(limpia, candidatos);
  if (unico) return { tipo: "producto", producto: unico };
  return candidatos.length > 0 ? { tipo: "varios", candidatos } : { tipo: "ninguno" };
}

function suscribir(oyente: () => void): () => void {
  oyentes.add(oyente);
  return () => {
    oyentes.delete(oyente);
  };
}

/** Cambia cada vez que llega una copia nueva del catálogo (para re-filtrar). */
export function useVersionCatalogo(tenant: string | undefined): number {
  return useSyncExternalStore(
    suscribir,
    () => (tenant ? (catalogos.get(tenant)?.version ?? 0) : 0),
    () => 0,
  );
}

/** Mantiene al día la copia del catálogo mientras la caja está abierta. */
export function useCatalogoPOS(tenant: string | undefined): void {
  useEffect(() => {
    if (!tenant) return;
    void sincronizarCatalogo(tenant);

    const siVisible = (): void => {
      if (document.visibilityState === "visible") void sincronizarCatalogo(tenant);
    };
    const revision = window.setInterval(siVisible, REVISION_MS);
    document.addEventListener("visibilitychange", siVisible);
    const dejarDeEscuchar = escucharCambiosDeCatalogo(() => {
      void sincronizarCatalogo(tenant, { forzar: true });
    });
    return () => {
      window.clearInterval(revision);
      document.removeEventListener("visibilitychange", siVisible);
      dejarDeEscuchar();
    };
  }, [tenant]);
}

/** Sólo pruebas: olvida copias, rutas faltantes y confirmaciones. */
export function reiniciarCatalogoParaPruebas(): void {
  catalogos.clear();
  sincronizando.clear();
  rutaFaltanteHasta.clear();
  confirmadoEn.clear();
  olvidarAvisosParaPruebas();
}
