"use client";

/**
 * Cajero de la venta (pedido del 2026-12-16).
 *
 * La caja puede elegir quién es el cajero de la venta en curso entre los
 * vendedores y empleados activos de SgHermes del negocio
 * (`GET /api/pos/cajeros`); el admin ve además, aparte, los usuarios de la
 * app con NIT de SgHermes. La factura queda con ese cajero como vendedor y
 * operador, y la tirilla lo imprime. Sin elegir a nadie, el cajero es el
 * usuario con sesión, como siempre.
 *
 * - La elección queda fija en esta caja (este navegador) y por negocio hasta
 *   que la cambien. Si entra otro usuario, vuelve a ser ese usuario.
 * - Una PC con el backend anterior responde 404: no se ofrece el cambio y la
 *   venta sale con el usuario con sesión, igual que antes.
 */

import useSWR from "swr";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { apiFetch } from "@/lib/api/client";

/** De dónde sale el cajero: un usuario de la app (sólo lo ve el admin) o SgHermes. */
export type OrigenCajero = "app" | "sghermes";

export interface CajeroPOS {
  /** NIT del tercero en SgHermes (`facventas.nitvend`). */
  nit: string;
  nombre: string;
  origen?: OrigenCajero;
  /** Login del usuario de la app (`origen = "app"`). */
  login?: string;
}

export interface ListaCajerosPOS {
  cajeros: CajeroPOS[];
  /** NIT vinculado al usuario con sesión en este negocio, o `null`. */
  propio: string | null;
}

export interface CajeroElegido extends CajeroPOS {
  /** Login que lo eligió: con otro usuario la elección no aplica. */
  usuario: string;
}

/** El cajero con el que sale la venta. */
export interface CajeroDeLaVenta {
  nombre: string;
  /** NIT a mandar en la venta (`cajero_nit`), sólo si se eligió otro cajero. */
  nitElegido: string | null;
}

function texto(valor: unknown): string {
  return typeof valor === "string" ? valor.trim() : "";
}

/**
 * Lista de cajeros de la PC del negocio. `null` si esa PC todavía no sabe
 * cambiar de cajero (backend anterior); cualquier otro error se lanza.
 */
export async function obtenerCajerosPOS(tenant: string): Promise<ListaCajerosPOS | null> {
  const resp = await apiFetch("/api/pos/cajeros", { headers: { "X-Tenant": tenant } });
  if (resp.status === 404 || resp.status === 405) return null;
  if (!resp.ok) throw new Error(`No se pudo leer la lista de cajeros (${resp.status}).`);
  const data: unknown = await resp.json();
  const obj = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  const cajeros = Array.isArray(obj.cajeros)
    ? obj.cajeros
        .map((fila): CajeroPOS => {
          const item = fila && typeof fila === "object" ? (fila as Record<string, unknown>) : {};
          const cajero: CajeroPOS = {
            nit: texto(item.nit),
            nombre: texto(item.nombre),
            origen: item.origen === "app" ? "app" : "sghermes",
          };
          const login = texto(item.usuario);
          return login ? { ...cajero, login } : cajero;
        })
        .filter((c) => c.nit !== "" && c.nombre !== "")
    : [];
  return { cajeros, propio: texto(obj.propio) || null };
}

/**
 * Regla de la caja: el cajero elegido vale si lo eligió este mismo usuario,
 * sigue en la lista del negocio y no es el propio usuario. Si no, el cajero
 * es el usuario con sesión.
 */
export function cajeroDeLaVenta(params: {
  lista: ListaCajerosPOS | null | undefined;
  elegido: CajeroElegido | undefined;
  usuario: string | null;
  nombreUsuario: string;
}): CajeroDeLaVenta {
  const { lista, elegido, usuario, nombreUsuario } = params;
  const delUsuario: CajeroDeLaVenta = { nombre: nombreUsuario, nitElegido: null };
  if (!lista || !elegido || !usuario || elegido.usuario !== usuario) return delUsuario;
  if (elegido.nit === lista.propio) return delUsuario;
  const vigente = lista.cajeros.find((c) => c.nit === elegido.nit);
  return vigente ? { nombre: vigente.nombre, nitElegido: vigente.nit } : delUsuario;
}

/** Minúsculas y sin tildes, para buscar como la búsqueda de clientes. */
export function textoPlano(valor: string): string {
  return valor
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

/** Cajeros que coinciden con lo buscado (cada palabra, en cualquier orden),
 * por nombre, documento o login. */
export function filtrarCajeros(cajeros: CajeroPOS[], busqueda: string): CajeroPOS[] {
  const palabras = textoPlano(busqueda).split(/\s+/).filter(Boolean);
  if (palabras.length === 0) return cajeros;
  return cajeros.filter((c) => {
    const pajar = textoPlano(`${c.nit} ${c.nombre} ${c.login ?? ""}`);
    return palabras.every((p) => pajar.includes(p));
  });
}

interface CajeroState {
  porNegocio: Record<string, CajeroElegido>;
  elegir: (tenant: string, cajero: CajeroPOS | null, usuario: string) => void;
}

/** Cajero elegido en esta caja, por negocio (localStorage `motoshop_pos_cajero`). */
export const useCajeroElegidoStore = create<CajeroState>()(
  persist(
    (set) => ({
      porNegocio: {},
      elegir: (tenant, cajero, usuario) =>
        set((s) => {
          const porNegocio = { ...s.porNegocio };
          if (cajero) {
            porNegocio[tenant] = { nit: cajero.nit, nombre: cajero.nombre, usuario };
          } else {
            delete porNegocio[tenant];
          }
          return { porNegocio };
        }),
    }),
    {
      name: "motoshop_pos_cajero",
      // Se resuelve en cada lectura: sin navegador (SSR, pruebas) no falla.
      storage: createJSONStorage(() => ({
        getItem: (k: string) => globalThis.localStorage?.getItem(k) ?? null,
        setItem: (k: string, v: string) => globalThis.localStorage?.setItem(k, v),
        removeItem: (k: string) => globalThis.localStorage?.removeItem(k),
      })),
      partialize: (s) => ({ porNegocio: s.porNegocio }),
    },
  ),
);

export interface CajeroVenta {
  cajero: CajeroDeLaVenta;
  /** `null`: en esta caja no se puede cambiar de cajero (aún o nunca). */
  lista: ListaCajerosPOS | null;
  elegir: (cajero: CajeroPOS | null) => void;
}

/** El cajero de la venta y la lista para cambiarlo, en el negocio activo. */
export function useCajeroVenta(
  tenant: string,
  usuario: string | null,
  nombreUsuario: string,
): CajeroVenta {
  const { data } = useSWR(
    usuario ? [tenant, "pos-cajeros"] : null,
    () => obtenerCajerosPOS(tenant),
    { revalidateOnFocus: false, dedupingInterval: 60_000, errorRetryInterval: 15_000 },
  );
  const elegido = useCajeroElegidoStore((s) => s.porNegocio[tenant]);
  const guardar = useCajeroElegidoStore((s) => s.elegir);
  const lista = data ?? null;
  return {
    cajero: cajeroDeLaVenta({ lista, elegido, usuario, nombreUsuario }),
    lista,
    elegir: (cajero) => {
      if (usuario) guardar(tenant, cajero, usuario);
    },
  };
}
