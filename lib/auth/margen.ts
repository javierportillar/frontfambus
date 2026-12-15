"use client";

import { useAuthStore } from "./store";

/**
 * ¿Este usuario ve costo, ganancia y margen en Ventas?
 *
 * El admin siempre. Gerencia y vendedores según el ajuste por rol que el admin
 * pone en Usuarios (viene en /auth/me). El servidor además manda esas cifras
 * en null a quien no las ve: esto sólo evita mostrar tarjetas vacías.
 */
export function puedeVerMargen(role: string | null, veMargen: boolean): boolean {
  return role === "admin" || veMargen;
}

export function useVeMargen(): boolean {
  const role = useAuthStore((s) => s.role);
  const veMargen = useAuthStore((s) => s.veMargen);
  return puedeVerMargen(role, veMargen);
}
