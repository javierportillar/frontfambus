/**
 * Ventas abiertas guardadas en el navegador: una venta en espera no se pierde
 * si se recarga la página o se cierra el navegador por error.
 *
 * Se guardan por negocio en localStorage y se descartan pasadas
 * `EDAD_MAXIMA_MS`: los precios de una venta de ayer pueden haber cambiado.
 */

import { useEffect } from "react";
import { usePOSStore, ventasConActiva, ventaVacia, type VentaAbierta } from "./store";

/** Una venta en espera de más de esto ya no se recupera. */
export const EDAD_MAXIMA_MS = 12 * 60 * 60_000;

interface VentasGuardadas {
  guardadoEn: number;
  ventaActivaId: string;
  ventas: VentaAbierta[];
}

function clave(tenant: string): string {
  return `motoshop:pos-ventas:${tenant}`;
}

function leer(tenant: string): VentasGuardadas | null {
  try {
    const crudo = window.localStorage.getItem(clave(tenant));
    if (!crudo) return null;
    const datos = JSON.parse(crudo) as VentasGuardadas;
    if (!Array.isArray(datos?.ventas) || Date.now() - Number(datos.guardadoEn) > EDAD_MAXIMA_MS) {
      return null;
    }
    const ventas = datos.ventas.filter(
      (v) => v && typeof v.id === "string" && Array.isArray(v.cart) && v.customer,
    );
    return ventas.some((v) => !ventaVacia(v)) ? { ...datos, ventas } : null;
  } catch {
    return null;
  }
}

function guardar(tenant: string): void {
  const state = usePOSStore.getState();
  if (state.currentTenant !== tenant) return;
  const ventas = ventasConActiva(state);
  try {
    if (ventas.every((v) => ventaVacia(v))) {
      window.localStorage.removeItem(clave(tenant));
      return;
    }
    const datos: VentasGuardadas = {
      guardadoEn: Date.now(),
      ventaActivaId: state.ventaActivaId,
      ventas,
    };
    window.localStorage.setItem(clave(tenant), JSON.stringify(datos));
  } catch {
    // Sin localStorage (bloqueado o lleno) las ventas sólo viven en memoria.
  }
}

/**
 * Recupera las ventas abiertas del negocio al abrir la caja y las guarda en
 * cada cambio. Montar después de `setTenant` para que lea el negocio correcto.
 */
export function useVentasGuardadas(tenant: string): void {
  useEffect(() => {
    const state = usePOSStore.getState();
    if (state.currentTenant === tenant && ventasConActiva(state).every((v) => ventaVacia(v))) {
      const guardadas = leer(tenant);
      if (guardadas) state.restaurarVentas(guardadas.ventas, guardadas.ventaActivaId);
    }

    return usePOSStore.subscribe((actual, previo) => {
      if (
        actual.cart !== previo.cart ||
        actual.customer !== previo.customer ||
        actual.documentType !== previo.documentType ||
        actual.ventas !== previo.ventas ||
        actual.ventaActivaId !== previo.ventaActivaId
      ) {
        guardar(tenant);
      }
    });
  }, [tenant]);
}
