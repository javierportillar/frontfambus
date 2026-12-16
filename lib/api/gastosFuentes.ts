/**
 * De dónde salen los gastos operativos del balance (Análisis → Gastos).
 *
 * - `GET /api/gastos/fuentes?desde=YYYY-MM&hasta=YYYY-MM` → por mes y
 *   categoría: lo que vino de los egresos de SgHermes, lo cargado a mano y la
 *   fuente que usa el balance; además, las cuentas debitadas en los egresos
 *   con su clasificación (gasto, no es gasto, por clasificar), y los terceros
 *   a los que se les pagó.
 * - `PUT /api/gastos/reglas` → cambia la clasificación de una cuenta o de un
 *   tercero (gana sobre la cuenta para todos sus egresos), o la fuente de una
 *   categoría (admin/gerente). `valor: null` vuelve al defecto.
 *
 * Las claves de SWR empiezan con `/api/gastos`, así que la invalidación que
 * ya hace la pestaña de gastos al crear o borrar también refresca esto.
 */

import useSWR from "swr";
import { apiFetch, apiFetchJson } from "./client";
import { useAuthStore } from "@/lib/auth/store";
import type { GastoCategoria } from "./hooks";

export type FuenteCategoria = "auto" | "sghermes" | "manual";
export type TipoCuenta = "gasto" | "no_gasto" | "por_clasificar";

export interface GastoCategoriaMes {
  categoria: GastoCategoria;
  sghermes: number;
  manual: number;
  fuente: FuenteCategoria;
  usa: "sghermes" | "manual" | null;
  monto: number;
}

export interface GastosMes {
  mes: string;
  categorias: GastoCategoriaMes[];
  total: number;
  total_sghermes: number;
  total_manual: number;
  no_gasto: number;
  por_clasificar: number;
}

export interface CuentaEgresos {
  /** Clave única de la fila ("misma:<cuenta>" = sale y entra a esa cuenta). */
  clave?: string;
  /** Se le puede poner regla de cuenta. */
  editable?: boolean;
  cuenta: string;
  nombre: string;
  tipo: TipoCuenta;
  categoria: GastoCategoria | null;
  motivo: string;
  regla: "usuario" | "defecto";
  total: number;
  documentos: number;
  por_mes: Record<string, number>;
}

export interface TerceroEgresos {
  nit: string;
  nombre: string;
  /** Regla del tercero; null = cuenta según la cuenta de cada egreso. */
  valor: GastoCategoria | "no_gasto" | null;
  tipo: TipoCuenta | null;
  categoria: GastoCategoria | null;
  total: number;
  documentos: number;
  por_mes: Record<string, number>;
  por_clasificar_por_mes: Record<string, number>;
}

export interface GastosFuentesResponse {
  desde: string;
  hasta: string;
  fuente_egresos: "en_vivo" | "respaldo" | "mixto" | null;
  aviso: string | null;
  meses: GastosMes[];
  cuentas: CuentaEgresos[];
  terceros?: TerceroEgresos[];
  fuentes_categoria: Record<GastoCategoria, FuenteCategoria>;
}

export type ReglaGasto =
  | { tipo: "cuenta"; clave: string; valor: GastoCategoria | "no_gasto" | null }
  | { tipo: "tercero"; clave: string; valor: GastoCategoria | "no_gasto" | null }
  | { tipo: "categoria"; clave: GastoCategoria; valor: FuenteCategoria | null };

const MES_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function gastosFuentesUrl(desde: string, hasta: string): string | null {
  if (!MES_RE.test(desde) || !MES_RE.test(hasta) || desde > hasta) return null;
  const params = new URLSearchParams({ desde, hasta });
  return `/api/gastos/fuentes?${params.toString()}`;
}

export function useGastosFuentes(desde: string, hasta: string) {
  const tenant = useAuthStore((s) => s.currentTenant);
  const url = gastosFuentesUrl(desde, hasta);
  // La clave incluye el negocio: al cambiar de tenant no se reusan datos ajenos.
  const key = url ? ([tenant ?? "_no_tenant", url] as const) : null;
  const { data, error, isLoading, isValidating, mutate } = useSWR<GastosFuentesResponse>(
    key,
    (k: readonly [string, string]) => apiFetchJson<GastosFuentesResponse>(k[1]),
    { revalidateOnFocus: true, dedupingInterval: 30_000, errorRetryCount: 2 },
  );
  return {
    data,
    error: error as Error | undefined,
    isLoading: isLoading || (isValidating && data === undefined),
    mutate,
  };
}

export async function guardarReglaGasto(regla: ReglaGasto): Promise<void> {
  const resp = await apiFetch("/api/gastos/reglas", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(regla),
  });
  if (!resp.ok) {
    let detalle = `No se pudo guardar (${resp.status})`;
    try {
      const body = (await resp.json()) as { detail?: unknown };
      if (typeof body.detail === "string") detalle = body.detail;
    } catch {
      // sin cuerpo JSON: queda el mensaje con el código
    }
    throw new Error(detalle);
  }
}
