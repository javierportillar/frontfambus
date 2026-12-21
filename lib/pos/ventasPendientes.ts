/**
 * Ventas cobradas que no llegaron a SgHermes ("pendientes de envío").
 *
 * La caja las guarda en su navegador (`lib/api/pos.ts`). Esto además:
 *
 * - deja una copia en la nube, para que el admin las vea y las envíe desde
 *   cualquier PC. En la nube y no en la PC del negocio, porque una venta queda
 *   pendiente justo cuando esa PC no responde;
 * - quita solas las que sí habían entrado: si la respuesta se perdió, la venta
 *   quedaba pendiente aunque ya fuera factura (MasVital, 2026-12-21).
 *
 * Ninguna se envía sola: la envía la caja o el admin, con el botón.
 */

import { useEffect, useRef } from "react";
import { apiFetch } from "@/lib/api/client";
import {
  EVENTO_PENDIENTES,
  getPendingSales,
  quitarPendienteRegistrada,
} from "@/lib/api/pos";
import type { SalePayload } from "@/lib/pos/types";

/** Cada cuánto se revisa mientras haya pendientes. Sin pendientes no hay red. */
export const REVISION_MS = 60_000;

const RUTA = "/api/pos/ventas-pendientes";
const LLAVE_COMPARTIDAS = "motoshop:pos-pendientes-compartidas";

export interface PendienteDeCaja {
  venta_id: string;
  /** Usuario que tenía abierta la caja al compartirla. */
  usuario: string;
  nombre_usuario: string;
  reportada_en: string;
  venta: SalePayload;
}

export interface ListaDePendientes {
  ventas: PendienteDeCaja[];
  /** `false`: la PC del negocio no dijo cuáles ya entraron. */
  confirmadas: boolean;
}

async function errorDe(resp: Response, porDefecto: string): Promise<Error> {
  const cuerpo = (await resp.json().catch(() => null)) as {
    detail?: string | { message?: string; fields?: Record<string, unknown> };
  } | null;
  const detalle = cuerpo?.detail;
  // La PC del negocio todavía no bajó la versión que conoce esta ruta.
  if (detalle === "Not Found") {
    return new Error("La PC del negocio aún no tiene esta función; envíala desde la caja.");
  }
  if (typeof detalle === "string") return new Error(detalle);
  const campos = Object.values(detalle?.fields ?? {}).slice(0, 3).map(String);
  return new Error([detalle?.message ?? porDefecto, ...campos].join(" — "));
}

function cabeceras(tenant: string): Record<string, string> {
  return { "Content-Type": "application/json", "X-Tenant": tenant };
}

/** De esos ids, los que ya son factura en SgHermes, con su número. */
export async function ventasYaRegistradas(
  tenant: string,
  ids: string[],
): Promise<Record<string, string>> {
  const resp = await apiFetch(`${RUTA}/estado`, {
    method: "POST",
    headers: cabeceras(tenant),
    body: JSON.stringify({ ids }),
  });
  if (!resp.ok) throw await errorDe(resp, "La PC del negocio no responde.");
  const cuerpo = (await resp.json()) as { registradas?: Record<string, string> };
  return cuerpo.registradas ?? {};
}

function esPendiente(valor: unknown): valor is PendienteDeCaja {
  const p = valor as PendienteDeCaja | null;
  return Boolean(p && typeof p.venta_id === "string" && p.venta && Array.isArray(p.venta.items));
}

/** Las pendientes de todas las cajas del negocio, sin las que ya entraron. */
export async function listarPendientes(tenant: string): Promise<ListaDePendientes> {
  const resp = await apiFetch(RUTA, { headers: cabeceras(tenant), cache: "no-store" });
  if (!resp.ok) throw await errorDe(resp, "No se pudieron leer las ventas pendientes.");
  const cuerpo = (await resp.json()) as { ventas?: unknown[] };
  const ventas = (cuerpo.ventas ?? []).filter(esPendiente);
  if (ventas.length === 0) return { ventas, confirmadas: true };
  try {
    const registradas = await ventasYaRegistradas(tenant, ventas.map((v) => v.venta_id));
    return { ventas: ventas.filter((v) => !(v.venta_id in registradas)), confirmadas: true };
  } catch {
    return { ventas, confirmadas: false };
  }
}

/** El admin factura una venta de otra caja. Repetirla no crea otra factura. */
export async function enviarPendiente(
  tenant: string,
  ventaId: string,
): Promise<{ documento: string; cajero: string }> {
  const resp = await apiFetch(`${RUTA}/${encodeURIComponent(ventaId)}/enviar`, {
    method: "POST",
    headers: cabeceras(tenant),
  });
  if (!resp.ok) throw await errorDe(resp, "La PC del negocio no responde; la venta sigue pendiente. Reintenta en unos minutos.");
  const cuerpo = (await resp.json()) as {
    documentNumber?: string;
    cajero?: { nombre?: string };
  };
  return { documento: cuerpo.documentNumber ?? "", cajero: cuerpo.cajero?.nombre ?? "" };
}

/** Lo que ya está en la nube desde este navegador: id de venta → último error. */
function leerCompartidas(tenant: string): Record<string, string> {
  try {
    const guardado = window.localStorage.getItem(`${LLAVE_COMPARTIDAS}:${tenant}`);
    const valor: unknown = guardado ? JSON.parse(guardado) : null;
    return valor && typeof valor === "object" ? (valor as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function guardarCompartidas(tenant: string, compartidas: Record<string, string>): void {
  try {
    window.localStorage.setItem(`${LLAVE_COMPARTIDAS}:${tenant}`, JSON.stringify(compartidas));
  } catch {
    // Sin localStorage se vuelven a mandar en la próxima revisión.
  }
}

/** Manda a la nube sólo lo que cambió. Si falla, se reintenta en la próxima. */
export async function compartirPendientes(tenant: string): Promise<void> {
  const propias = (await getPendingSales()).filter((v) => v.tenant === tenant);
  const ahora = Object.fromEntries(propias.map((v) => [v.id, v.syncError ?? ""]));
  const antes = leerCompartidas(tenant);
  const ventas = propias.filter((v) => antes[v.id] !== ahora[v.id]);
  const retiradas = Object.keys(antes).filter((id) => !(id in ahora));
  if (ventas.length === 0 && retiradas.length === 0) return;
  const resp = await apiFetch(`${RUTA}/mias`, {
    method: "PUT",
    headers: cabeceras(tenant),
    body: JSON.stringify({ ventas, retiradas }),
  });
  if (!resp.ok) throw await errorDe(resp, "No se pudieron compartir las ventas pendientes.");
  guardarCompartidas(tenant, ahora);
}

/** Quita de esta caja las que ya son factura. Devuelve sus números. */
export async function quitarYaRegistradas(tenant: string): Promise<string[]> {
  const ids = (await getPendingSales()).filter((v) => v.tenant === tenant).map((v) => v.id);
  if (ids.length === 0) return [];
  const registradas = await ventasYaRegistradas(tenant, ids);
  for (const [id, documento] of Object.entries(registradas)) {
    await quitarPendienteRegistrada(id, documento);
  }
  return Object.values(registradas);
}

/** "La venta ya estaba en SgHermes (FVP5034): se quitó de las pendientes." */
export function avisoDeRegistradas(documentos: readonly string[]): string {
  const lista = documentos.join(", ");
  return documentos.length === 1
    ? `Una venta pendiente ya estaba en SgHermes (${lista}): se quitó de la lista.`
    : `${documentos.length} ventas pendientes ya estaban en SgHermes (${lista}): se quitaron de la lista.`;
}

/**
 * Mantiene al día las pendientes de esta caja: quita las que ya entraron y
 * comparte el resto. Montar en la caja.
 */
export function usePendientesDeEstaCaja(
  tenant: string,
  onAviso: (mensaje: string) => void,
): void {
  // El aviso puede cambiar en cada render: no debe reiniciar la revisión.
  const avisar = useRef(onAviso);
  avisar.current = onAviso;

  useEffect(() => {
    let vivo = true;
    let enVuelo = false;
    let repetir = false;

    async function revisar(): Promise<void> {
      if (enVuelo) {
        repetir = true;
        return;
      }
      enVuelo = true;
      try {
        // Primero la copia: con la PC caída, preguntar el estado tarda.
        await compartirPendientes(tenant).catch(() => undefined);
        const documentos = await quitarYaRegistradas(tenant).catch(() => []);
        if (vivo && documentos.length > 0) avisar.current(avisoDeRegistradas(documentos));
      } finally {
        enVuelo = false;
        if (repetir && vivo) {
          repetir = false;
          void revisar();
        }
      }
    }

    const alCambiar = (): void => void revisar();
    void revisar();
    const intervalo = setInterval(alCambiar, REVISION_MS);
    window.addEventListener(EVENTO_PENDIENTES, alCambiar);
    window.addEventListener("online", alCambiar);
    return () => {
      vivo = false;
      clearInterval(intervalo);
      window.removeEventListener(EVENTO_PENDIENTES, alCambiar);
      window.removeEventListener("online", alCambiar);
    };
  }, [tenant]);
}
