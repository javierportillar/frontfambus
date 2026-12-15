"use client";

import useSWR from "swr";
import { apiFetch, apiFetchJson } from "@/lib/api/client";

/** Roles que el admin ajusta (el admin siempre lo ve todo). */
export type RolAjustable = "gerente" | "vendedor";

export interface AjustesDeRol {
  /** Ve costo, ganancia y margen en Ventas. */
  ve_margen: boolean;
}

export type AjustesRoles = Record<RolAjustable, AjustesDeRol>;

const RUTA = "/api/admin/ajustes-roles";

export function useAjustesRoles() {
  return useSWR<AjustesRoles>(RUTA, (url: string) => apiFetchJson<AjustesRoles>(url), {
    revalidateOnFocus: false,
  });
}

export async function guardarAjustesRoles(ajustes: AjustesRoles): Promise<AjustesRoles> {
  const resp = await apiFetch(RUTA, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(ajustes),
  });
  if (!resp.ok) {
    const cuerpo = (await resp.json().catch(() => null)) as { detail?: unknown } | null;
    throw new Error(
      typeof cuerpo?.detail === "string"
        ? cuerpo.detail
        : "No se pudo guardar el ajuste. Reintenta en unos segundos.",
    );
  }
  return (await resp.json()) as AjustesRoles;
}

/** Copia con un ajuste cambiado (no toca el original). */
export function conAjuste(
  ajustes: AjustesRoles,
  rol: RolAjustable,
  cambio: Partial<AjustesDeRol>,
): AjustesRoles {
  return { ...ajustes, [rol]: { ...ajustes[rol], ...cambio } };
}
