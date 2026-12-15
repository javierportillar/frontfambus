/**
 * Tabla de ventas en $ por vendedor: una fila por día (o por mes) y una
 * columna por vendedor, más el total. Funciones puras para la vista de
 * `/vendedores`.
 */

import type { VendedoresVentasResponse, VentasCelda } from "@/lib/api/hooks";

export const SIN_ASIGNAR = "(sin asignar)";

const MESES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];
const DIAS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

/** `YYYY-MM[-DD]` → números (0 si falta una parte). */
function dateParts(value: string): [number, number, number] {
  const [year = 0, month = 0, day = 0] = value.split("-").map(Number);
  return [year, month, day];
}

/** `YYYY-MM` desplazado `n` meses. */
export function shiftMonth(mes: string, n: number): string {
  const [year, month] = dateParts(mes);
  const index = year * 12 + (month - 1) + n;
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  return `${y}-${String(m).padStart(2, "0")}`;
}

/** `2026-12` → `diciembre 2026`. */
export function monthLabel(mes: string): string {
  const [year, month] = dateParts(mes);
  return `${MESES[month - 1] ?? mes} ${year}`;
}

/** `2026-12` → `dic 2026` (encabezado corto de la vista por mes). */
export function shortMonthLabel(mes: string): string {
  const [year, month] = dateParts(mes);
  return `${(MESES[month - 1] ?? mes).slice(0, 3)} ${year}`;
}

/** `2026-12-12` → `sáb 12`. */
export function dayLabel(fecha: string): string {
  const [year, month, day] = dateParts(fecha);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return `${DIAS[weekday]} ${day}`;
}

export interface VentasFila {
  periodo: string;
  /** Una celda por vendedor, en el orden de `vendedores`; null = sin ventas. */
  celdas: (VentasCelda | null)[];
  total: VentasCelda;
}

/** Filas por período (día o mes), columnas en el orden de los vendedores. */
export function ventasPorPeriodo(data: VendedoresVentasResponse): VentasFila[] {
  return data.periodos.map((periodo) => ({
    periodo,
    celdas: data.vendedores.map((v) => v.por_periodo[periodo] ?? null),
    total: data.totales.por_periodo[periodo] ?? { total_ventas: 0, num_facturas: 0 },
  }));
}

/** Texto del tooltip de una celda: cuántas facturas suman ese valor. */
export function facturasLabel(celda: VentasCelda | null): string {
  if (!celda || celda.num_facturas === 0) return "Sin ventas";
  return celda.num_facturas === 1 ? "1 factura" : `${celda.num_facturas} facturas`;
}

/** Share of the range that has no seller, for the note under the table. */
export function sinAsignarPorcentaje(data: VendedoresVentasResponse): number | null {
  const fila = data.vendedores.find((v) => v.nombre_vendedor === SIN_ASIGNAR);
  return fila?.porcentaje ?? null;
}
