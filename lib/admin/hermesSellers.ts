/**
 * Terceros de SgHermes con los que se vincula un usuario del portal como
 * vendedor del POS (`GET /api/erp/vendedores`, solo admin).
 *
 * Cada negocio tiene sus terceros en su propia PC, así que la consulta manda
 * el `X-Tenant` de la empresa que se está vinculando, no el negocio activo.
 */

import { apiFetch } from "@/lib/api/client";

export interface HermesSeller {
  nitter: string;
  /** Nombre tal como queda en `facventas.venfven` (copia de `nomcom`). */
  nombre: string;
  activo: boolean;
  vendedor: boolean;
  empleado: boolean;
  empresa: boolean;
}

export const HERMES_SELLERS_LIMIT = 20;

export class HermesSellersError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HermesSellersError";
  }
}

export function hermesSellersErrorMessage(status: number, tenantLabel: string): string {
  if (status === 401 || status === 403) {
    return "Tu sesión no tiene permiso para consultar los terceros.";
  }
  if (status === 404) {
    return `La PC de ${tenantLabel} todavía no tiene esta búsqueda. Escribe el NIT a mano.`;
  }
  if (status === 502 || status === 503 || status === 504) {
    return `La PC de ${tenantLabel} no está respondiendo. Escribe el NIT a mano o vuelve a intentar.`;
  }
  return `No se pudieron consultar los terceros de ${tenantLabel}.`;
}

export function hermesSellersUrl(search: string): string {
  const query = new URLSearchParams({ limit: String(HERMES_SELLERS_LIMIT) });
  const term = search.trim();
  if (term) query.set("search", term);
  return `/api/erp/vendedores?${query.toString()}`;
}

export async function fetchHermesSellers(
  tenant: string,
  search: string,
  tenantLabel: string,
): Promise<HermesSeller[]> {
  let resp: Response;
  try {
    resp = await apiFetch(hermesSellersUrl(search), { headers: { "X-Tenant": tenant } });
  } catch {
    throw new HermesSellersError(hermesSellersErrorMessage(503, tenantLabel));
  }
  if (!resp.ok) {
    throw new HermesSellersError(hermesSellersErrorMessage(resp.status, tenantLabel));
  }
  return (await resp.json()) as HermesSeller[];
}

/** Etiquetas cortas para reconocer al tercero en la lista. */
export function hermesSellerTags(seller: HermesSeller): string[] {
  const tags: string[] = [];
  if (seller.vendedor) tags.push("Vendedor");
  if (seller.empleado) tags.push("Empleado");
  if (seller.empresa) tags.push("Empresa");
  if (!seller.activo) tags.push("Inactivo");
  return tags;
}

/** The tercero whose NIT is exactly `nit`, ignoring surrounding spaces. */
export function findHermesSeller(
  sellers: readonly HermesSeller[] | undefined,
  nit: string,
): HermesSeller | null {
  const wanted = nit.trim();
  if (!wanted || !sellers) return null;
  return sellers.find((seller) => seller.nitter.trim() === wanted) ?? null;
}

/** Search to start from: the cashier name, else the login. */
export function suggestedSellerSearch(displayName: string, username: string): string {
  return displayName.trim() || username.trim();
}
