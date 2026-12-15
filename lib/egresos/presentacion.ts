/**
 * Ayudas de presentación de Movimientos → Egresos (puras, sin React).
 */

import { canAccessModule } from "@/lib/auth/access";
import type { OrigenTipo } from "@/lib/api/egresos";

const MESES = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
const MESES_LARGOS = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];

function dos(n: number): string {
  return String(n).padStart(2, "0");
}

export function fechaISO(d: Date): string {
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
}

export function mesActual(hoy: Date = new Date()): string {
  return fechaISO(hoy).slice(0, 7);
}

/** Primer y último día del mes; si es el mes en curso, hasta hoy. */
export function rangoDelMes(mes: string, hoy: Date = new Date()): { desde: string; hasta: string } {
  const y = Number(mes.slice(0, 4));
  const m = Number(mes.slice(5, 7));
  const ultimo = new Date(y, m, 0).getDate();
  const desde = `${y}-${dos(m)}-01`;
  const finDeMes = `${y}-${dos(m)}-${dos(ultimo)}`;
  const hoyISO = fechaISO(hoy);
  return { desde, hasta: finDeMes > hoyISO ? hoyISO : finDeMes };
}

/** Los últimos 12 meses calendario, el mes en curso incluido. */
export function rangoDoceMeses(hoy: Date = new Date()): { desde: string; hasta: string } {
  const inicio = new Date(hoy.getFullYear(), hoy.getMonth() - 11, 1);
  return { desde: fechaISO(inicio), hasta: fechaISO(hoy) };
}

export function mesCorto(mes: string): string {
  const [y, m] = mes.split("-");
  return `${MESES[Number(m) - 1] ?? m} ${String(y).slice(2)}`;
}

export function mesLargo(mes: string): string {
  const [y, m] = mes.split("-");
  return `${MESES_LARGOS[Number(m) - 1] ?? m} de ${y}`;
}

/** Importe en texto de la API ("52400.00") → número. */
export function importe(texto: string | null | undefined): number {
  const n = Number(texto);
  return Number.isFinite(n) ? n : 0;
}

export const ORIGEN_LABEL: Record<OrigenTipo, string> = {
  caja: "Caja (efectivo)",
  banco: "Banco",
  otro: "Otra cuenta",
  sin_detalle: "Sin detalle contable",
};

export const FUENTE_LABEL: Record<string, string> = {
  en_vivo: "en vivo desde la PC",
  respaldo: "del respaldo de la nube",
  mixto: "en vivo (últimos días) y del respaldo de la nube",
};

/**
 * Quién ve Egresos: el módulo `erp-cash` y rol admin o gerente (los cajeros
 * también tienen `erp-cash` para verificar transferencias). El servidor
 * aplica la misma regla.
 */
export function puedeVerEgresos(role: string | null, allowedModules: readonly string[] | null): boolean {
  if (role !== "admin" && role !== "gerente") return false;
  return canAccessModule("erp-cash", { role, enabledFeatures: [], allowedModules });
}
