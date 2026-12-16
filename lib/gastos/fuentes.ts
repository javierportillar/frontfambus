/**
 * Ayudas de presentación de las fuentes de gastos (puras, sin React).
 */

import type { BalanceGastosFuentes, GastoCategoria } from "@/lib/api/hooks";
import type {
  CuentaEgresos,
  FuenteCategoria,
  GastosMes,
  TerceroEgresos,
  TipoCuenta,
} from "@/lib/api/gastosFuentes";

export const FUENTE_LABELS: Record<FuenteCategoria, string> = {
  auto: "Automático",
  sghermes: "SgHermes",
  manual: "Manual",
};

export const FUENTE_AYUDA: Record<FuenteCategoria, string> = {
  auto: "SgHermes si ese mes hay egresos de la categoría; si no, lo cargado a mano",
  sghermes: "Sólo los egresos de SgHermes, aunque haya gastos cargados a mano",
  manual: "Sólo lo cargado a mano (p. ej. pagos que no pasan por SgHermes)",
};

export const TIPO_LABELS: Record<TipoCuenta, string> = {
  gasto: "Gasto",
  no_gasto: "No es gasto",
  por_clasificar: "Por clasificar",
};

/** Valor del selector de una cuenta: "" = regla por defecto. */
export type ValorCuenta = "" | GastoCategoria | "no_gasto";

export function valorCuenta(cuenta: CuentaEgresos): ValorCuenta {
  if (cuenta.regla !== "usuario") return "";
  return cuenta.tipo === "no_gasto" ? "no_gasto" : (cuenta.categoria ?? "");
}

/** Clave única de una fila de cuenta (las respuestas viejas no la traen). */
export function claveCuenta(cuenta: CuentaEgresos): string {
  return cuenta.clave ?? cuenta.cuenta;
}

/** Si se le puede poner regla de cuenta. */
export function cuentaEditable(cuenta: CuentaEgresos): boolean {
  return cuenta.editable ?? cuenta.cuenta !== "";
}

/** Valor del selector de un tercero: "" = según la cuenta de cada egreso. */
export function valorTercero(tercero: TerceroEgresos): ValorCuenta {
  return tercero.valor ?? "";
}

/**
 * Terceros con egresos en el mes: primero los que tienen algo por
 * clasificar, luego por monto.
 */
export function tercerosDelMes(
  terceros: TerceroEgresos[] | undefined,
  mes: string,
): Array<TerceroEgresos & { monto_mes: number; pendiente_mes: number }> {
  return (terceros ?? [])
    .map((t) => ({
      ...t,
      monto_mes: t.por_mes[mes] ?? 0,
      pendiente_mes: t.por_clasificar_por_mes[mes] ?? 0,
    }))
    .filter((t) => t.monto_mes > 0)
    .sort((a, b) => b.pendiente_mes - a.pendiente_mes || b.monto_mes - a.monto_mes);
}

/** Mes más reciente que tenga algún gasto, o el último del rango. */
export function mesInicial(meses: GastosMes[]): string | null {
  const conDatos = [...meses].reverse().find(
    (m) => m.total > 0 || m.por_clasificar > 0 || m.no_gasto > 0,
  );
  return conDatos?.mes ?? meses[meses.length - 1]?.mes ?? null;
}

/** Cuentas con movimiento en el mes, con el monto de ese mes. */
export function cuentasDelMes(
  cuentas: CuentaEgresos[],
  mes: string,
): Array<CuentaEgresos & { monto_mes: number }> {
  return cuentas
    .map((c) => ({ ...c, monto_mes: c.por_mes[mes] ?? 0 }))
    .filter((c) => c.monto_mes > 0);
}

export interface ResumenTipos {
  gasto: number;
  no_gasto: number;
  por_clasificar: number;
}

export function totalesPorTipo(cuentas: Array<{ tipo: TipoCuenta; monto_mes: number }>): ResumenTipos {
  const salida: ResumenTipos = { gasto: 0, no_gasto: 0, por_clasificar: 0 };
  for (const c of cuentas) salida[c.tipo] += c.monto_mes;
  return salida;
}

/**
 * Subtítulo de "Gastos operativos" en el balance. Sólo parte por fuente
 * cuando se ve el rango completo (el desglose viene del rango, no del drill).
 */
export function subtituloGastos(
  fuentes: BalanceGastosFuentes | null | undefined,
  rangoCompleto: boolean,
  formato: (n: number) => string,
): string {
  if (!fuentes || fuentes.sghermes <= 0) return "cargados a mano";
  if (!rangoCompleto) return "SgHermes + manual";
  if (fuentes.manual <= 0) return `de SgHermes ${formato(fuentes.sghermes)}`;
  return `SgHermes ${formato(fuentes.sghermes)} · manual ${formato(fuentes.manual)}`;
}
