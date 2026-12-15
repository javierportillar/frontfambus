/**
 * Cliente de los comprobantes de egreso de SgHermes (S02 / CE).
 *
 * - `GET /api/erp/cash/egresos?desde=&hasta=` → lista del rango con su
 *   causación contable y un `resumen` del rango completo.
 * - `GET /api/erp/cash/egresos/resumen?desde=&hasta=` → sólo el resumen
 *   (por defecto los últimos 12 meses).
 *
 * Los dos piden el módulo `erp-cash` y rol admin/gerente. Los importes llegan
 * como texto con dos decimales (convención de la API del ERP).
 *
 * Vive aparte de `hooks.ts` a propósito: así la vista de egresos no depende
 * del resto de métricas.
 */

import useSWR from "swr";
import { apiFetchJson } from "./client";
import { useAuthStore } from "@/lib/auth/store";

export type FuenteEgresos = "en_vivo" | "respaldo" | "mixto";
export type OrigenTipo = "caja" | "banco" | "otro" | "sin_detalle";

export interface EgresoLinea {
  item: number;
  cuenta: string;
  nombre_cuenta: string;
  detalle: string;
  debito: string;
  credito: string;
  nit: string;
}

export interface Egreso {
  numero: string;
  prefijo: string;
  documento: string;
  fecha: string;
  hora: string;
  nit: string;
  tercero: string;
  concepto: string;
  total: string;
  estado: string;
  anulado: boolean;
  forma_pago: string;
  caja: string;
  cuenta: string;
  nombre_cuenta: string;
  grupo: string;
  grupo_nombre: string;
  origen_cuenta: string;
  origen_nombre: string;
  origen_tipo: OrigenTipo;
  fuente: "en_vivo" | "respaldo";
  lineas: EgresoLinea[];
}

export interface EgresosTotales {
  documentos: number;
  anulados: number;
  total: string;
  promedio: string;
}

export interface EgresosMes {
  mes: string;
  documentos: number;
  anulados: number;
  total: string;
}

export interface EgresosGrupo {
  grupo: string;
  nombre: string;
  documentos: number;
  total: string;
}

export interface EgresosCuenta {
  cuenta: string;
  nombre: string;
  grupo: string;
  documentos: number;
  total: string;
}

export interface EgresosOrigen {
  tipo: OrigenTipo;
  cuenta: string;
  nombre: string;
  documentos: number;
  total: string;
}

export interface EgresosTercero {
  nit: string;
  nombre: string;
  documentos: number;
  total: string;
}

export interface EgresosResumen {
  totales: EgresosTotales;
  por_mes: EgresosMes[];
  por_grupo: EgresosGrupo[];
  por_cuenta: EgresosCuenta[];
  por_origen: EgresosOrigen[];
  por_tercero: EgresosTercero[];
}

export interface EgresosListResponse {
  desde: string;
  hasta: string;
  fuente: FuenteEgresos;
  aviso: string | null;
  total_documentos: number;
  truncado: boolean;
  egresos: Egreso[];
  resumen: EgresosResumen;
}

export interface EgresosResumenResponse extends EgresosResumen {
  desde: string;
  hasta: string;
  fuente: FuenteEgresos;
  aviso: string | null;
}

const BASE = "/api/erp/cash/egresos";
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;

function rangoValido(desde: string, hasta: string): boolean {
  return FECHA_RE.test(desde) && FECHA_RE.test(hasta) && desde <= hasta;
}

export function egresosUrl(desde: string, hasta: string, limit = 1000): string | null {
  if (!rangoValido(desde, hasta)) return null;
  const params = new URLSearchParams({ desde, hasta, limit: String(limit) });
  return `${BASE}?${params.toString()}`;
}

export function egresosResumenUrl(desde: string, hasta: string): string | null {
  if (!rangoValido(desde, hasta)) return null;
  const params = new URLSearchParams({ desde, hasta });
  return `${BASE}/resumen?${params.toString()}`;
}

function useEgresosSWR<T>(url: string | null) {
  const tenant = useAuthStore((s) => s.currentTenant);
  // La clave incluye el negocio: al cambiar de tenant no se reusan datos ajenos.
  const key = url ? ([tenant ?? "_no_tenant", url] as const) : null;
  const { data, error, isLoading, isValidating, mutate } = useSWR<T>(
    key,
    (k: readonly [string, string]) => apiFetchJson<T>(k[1]),
    {
      revalidateOnFocus: true,
      keepPreviousData: false,
      dedupingInterval: 30_000,
      shouldRetryOnError: true,
      errorRetryCount: 3,
      errorRetryInterval: 4000,
    },
  );
  return {
    data,
    error: error as Error | undefined,
    isLoading: isLoading || (isValidating && data === undefined),
    mutate,
  };
}

/** Comprobantes de egreso del rango (con detalle contable y resumen). */
export function useEgresos(desde: string, hasta: string) {
  return useEgresosSWR<EgresosListResponse>(egresosUrl(desde, hasta));
}

/** Resumen mes a mes y por tipo, cuenta, origen y tercero. */
export function useEgresosResumen(desde: string, hasta: string) {
  return useEgresosSWR<EgresosResumenResponse>(egresosResumenUrl(desde, hasta));
}
