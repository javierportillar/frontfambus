export type AdminUsersAction = "load" | "save" | "status";

export const MANAGED_USER_TENANT_ERROR = "Seleccioná al menos una empresa para este usuario.";

export function managedUserTenantError(tenants: readonly string[]): string | null {
  return tenants.length > 0 ? null : MANAGED_USER_TENANT_ERROR;
}

export function canManageAdminUser(user: { manageable: boolean }): boolean {
  return user.manageable;
}

function errorStatus(error: unknown): number | null {
  if (!(error instanceof Error)) return null;
  const match = error.message.match(/API error\s+(\d{3})/i);
  return match?.[1] ? Number(match[1]) : null;
}

/** Converts internal/upstream failures into stable, non-sensitive UI copy. */
export function adminUsersErrorMessage(error: unknown, action: AdminUsersAction): string {
  const status = errorStatus(error);
  if (status === 401 || status === 403) {
    return "Tu sesión no tiene permiso para gestionar usuarios.";
  }
  if (status === 404 || status === 502 || status === 503) {
    return "La gestión de usuarios todavía no está disponible. Reintentá en unos minutos.";
  }
  if (action === "load") return "No se pudo cargar la lista de usuarios. Intentá nuevamente.";
  if (action === "status") return "No se pudo cambiar el estado del usuario. Intentá nuevamente.";
  return "No se pudo guardar el usuario. Revisá los datos e intentá de nuevo.";
}

/** Same rule as the API: terceros.nitter, letters/digits, without check digit. */
const HERMES_NIT_RE = /^[0-9A-Za-z]{3,15}$/;

export const HERMES_NIT_ERROR =
  "El NIT de SgHermes lleva solo números o letras (3 a 15), sin puntos ni dígito de verificación.";

export function hermesNitError(value: string): string | null {
  const nit = value.trim();
  if (!nit) return null;
  return HERMES_NIT_RE.test(nit) ? null : HERMES_NIT_ERROR;
}

/**
 * The per-business SgHermes seller NITs to send: only the businesses the user
 * can access, trimmed, without blanks (a blank removes the link).
 */
export function hermesNitsPayload(
  nits: Readonly<Record<string, string>>,
  tenants: readonly string[],
): Record<string, string> {
  const payload: Record<string, string> = {};
  for (const tenant of tenants) {
    const nit = (nits[tenant] ?? "").trim();
    if (nit) payload[tenant] = nit;
  }
  return payload;
}
