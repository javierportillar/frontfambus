/**
 * Ventas en espera compartidas con la PC del negocio.
 *
 * Cada caja ya guarda sus ventas en el navegador (`ventasGuardadas.ts`). Esto
 * además manda una copia a la PC del negocio para que un admin vea las ventas
 * en espera de todas las cajeras y pueda traer una a su caja.
 *
 * - La caja manda la foto de sus ventas con productos o cliente: al cambiar
 *   algo (con una pausa corta) y cada `INTERVALO_MS`.
 * - Con la foto van las ventas con el cobro abierto: ésas no se pueden traer
 *   (el cliente quizá ya pagó en esta caja).
 * - En la respuesta vienen las ventas que el admin se llevó: salen de las
 *   pestañas y se avisa a la cajera.
 * - Sin la PC (nube, corte de red) no pasa nada: la caja sigue con lo suyo.
 */

import { useEffect, useRef } from "react";
import { apiFetch } from "@/lib/api/client";
import { usePOSStore, ventasConActiva, ventaVacia, type VentaAbierta } from "./store";

/** Cada cuánto la caja se reporta aunque no cambie nada (para enterarse de lo tomado). */
export const INTERVALO_MS = 20_000;
/** Pausa después de un cambio: escanear 10 productos manda una sola foto. */
export const PAUSA_MS = 1_500;

const RUTA = "/api/pos/ventas-abiertas";
const LLAVE_DISPOSITIVO = "motoshop:pos-dispositivo";

let dispositivoEnMemoria: string | null = null;

/**
 * Id de este navegador. El mismo usuario abierto en dos equipos (la PC de la
 * caja y el celular) manda dos fotos distintas y una no borra la otra.
 */
export function idDeDispositivo(): string {
  if (dispositivoEnMemoria) return dispositivoEnMemoria;
  try {
    const guardado = window.localStorage.getItem(LLAVE_DISPOSITIVO);
    if (guardado && /^[A-Za-z0-9_-]{1,64}$/.test(guardado)) {
      dispositivoEnMemoria = guardado;
      return guardado;
    }
  } catch {
    // Sin localStorage (modo privado estricto): queda el id de esta pestaña.
  }
  const nuevo = `disp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  dispositivoEnMemoria = nuevo;
  try {
    window.localStorage.setItem(LLAVE_DISPOSITIVO, nuevo);
  } catch {
    // Igual sirve mientras la pestaña siga abierta.
  }
  return nuevo;
}

export interface VentaTomada {
  venta_id: string;
  numero: number | null;
  por_nombre: string;
  tomada_en: string;
}

export interface VentaDeOtraCaja {
  venta_id: string;
  usuario: string;
  nombre_usuario: string;
  /** La cajera la tiene en pantalla (la está armando ahora). */
  activa: boolean;
  /** La cajera tiene su cobro abierto: no se puede traer. */
  en_cobro: boolean;
  actualizada_en: string;
  venta: VentaAbierta;
}

export interface VentaTraida {
  venta: VentaAbierta;
  de_usuario: string;
  de_nombre: string;
}

/** Error con el mensaje del servidor, para mostrarlo tal cual. */
export class ErrorVentasCompartidas extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
  }
}

async function errorDe(resp: Response, porDefecto: string): Promise<ErrorVentasCompartidas> {
  const cuerpo = (await resp.json().catch(() => null)) as {
    detail?: string | { message?: string; code?: string };
  } | null;
  const detalle = cuerpo?.detail;
  const mensaje =
    typeof detalle === "string" ? detalle : detalle?.message ?? porDefecto;
  const codigo = typeof detalle === "object" && detalle ? detalle.code ?? null : null;
  return new ErrorVentasCompartidas(mensaje, resp.status, codigo);
}

export interface FotoDeMisVentas {
  ventas: VentaAbierta[];
  activa_id: string;
  /** Ventas con el cobro abierto (aunque esté minimizado): nadie se las lleva. */
  en_cobro: string[];
  dispositivo: string;
}

/** Foto de las ventas de esta caja que vale la pena compartir. */
export function fotoDeMisVentas(): FotoDeMisVentas {
  const state = usePOSStore.getState();
  const ventas = ventasConActiva(state).filter((v) => !ventaVacia(v));
  const ids = new Set(ventas.map((v) => v.id));
  return {
    ventas,
    activa_id: state.ventaActivaId,
    en_cobro: state.cobros.filter((id) => ids.has(id)),
    dispositivo: idDeDispositivo(),
  };
}

export async function guardarMisVentas(foto: FotoDeMisVentas): Promise<VentaTomada[]> {
  const resp = await apiFetch(`${RUTA}/mias`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(foto),
  });
  if (!resp.ok) throw await errorDe(resp, "No se pudieron compartir las ventas en espera.");
  const cuerpo = (await resp.json().catch(() => null)) as { tomadas?: VentaTomada[] } | null;
  return Array.isArray(cuerpo?.tomadas) ? cuerpo.tomadas : [];
}

export async function listarVentasDeOtrasCajas(): Promise<VentaDeOtraCaja[]> {
  const resp = await apiFetch(RUTA, { headers: { Accept: "application/json" } });
  if (!resp.ok) throw await errorDe(resp, "No se pudieron leer las ventas en espera.");
  const cuerpo = (await resp.json().catch(() => null)) as { ventas?: VentaDeOtraCaja[] } | null;
  return Array.isArray(cuerpo?.ventas) ? cuerpo.ventas : [];
}

export async function traerVenta(ventaId: string): Promise<VentaTraida> {
  const resp = await apiFetch(`${RUTA}/${encodeURIComponent(ventaId)}/traer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dispositivo: idDeDispositivo() }),
  });
  if (!resp.ok) throw await errorDe(resp, "No se pudo traer la venta.");
  return (await resp.json()) as VentaTraida;
}

/** "Javier se llevó la Venta 2 a su caja." */
export function avisoDeTomada(quitada: VentaAbierta, tomada: VentaTomada | undefined): string {
  const quien = tomada?.por_nombre || "Un administrador";
  return `${quien} se llevó la Venta ${quitada.numero} a su caja para cobrarla.`;
}

/**
 * Comparte las ventas de esta caja con la PC del negocio y quita las que el
 * admin se llevó. Montar en la caja después de `setTenant`.
 */
export function useVentasCompartidas(
  tenant: string,
  onAviso: (mensaje: string) => void,
): void {
  // El aviso puede cambiar en cada render: no debe reiniciar la sincronización.
  const avisar = useRef(onAviso);
  avisar.current = onAviso;

  useEffect(() => {
    let vivo = true;
    let pausa: ReturnType<typeof setTimeout> | null = null;
    let enVuelo = false;
    let pendiente = false;

    async function enviar(): Promise<void> {
      if (!vivo) return;
      if (enVuelo) {
        pendiente = true;
        return;
      }
      if (usePOSStore.getState().currentTenant !== tenant) return;
      enVuelo = true;
      try {
        const tomadas = await guardarMisVentas(fotoDeMisVentas());
        if (vivo && tomadas.length > 0) {
          const porId = new Map(tomadas.map((t) => [t.venta_id, t]));
          const quitadas = usePOSStore.getState().quitarVentas([...porId.keys()]);
          for (const venta of quitadas) avisar.current(avisoDeTomada(venta, porId.get(venta.id)));
        }
      } catch {
        // Sin PC (o en la nube) la caja sigue con lo que tiene en el navegador.
      } finally {
        enVuelo = false;
        if (pendiente && vivo) {
          pendiente = false;
          void enviar();
        }
      }
    }

    function programar(): void {
      if (pausa) clearTimeout(pausa);
      pausa = setTimeout(() => void enviar(), PAUSA_MS);
    }

    const desuscribir = usePOSStore.subscribe((actual, previo) => {
      if (
        actual.cart !== previo.cart ||
        actual.customer !== previo.customer ||
        actual.documentType !== previo.documentType ||
        actual.ventas !== previo.ventas ||
        actual.ventaActivaId !== previo.ventaActivaId ||
        actual.cobros !== previo.cobros
      ) {
        programar();
      }
    });
    // También con la pestaña en segundo plano: un cobro abierto (esperando el
    // banco) sigue bloqueado para los demás mientras la caja se reporte.
    const intervalo = setInterval(() => void enviar(), INTERVALO_MS);
    programar();

    return () => {
      vivo = false;
      if (pausa) clearTimeout(pausa);
      clearInterval(intervalo);
      desuscribir();
    };
  }, [tenant]);
}
