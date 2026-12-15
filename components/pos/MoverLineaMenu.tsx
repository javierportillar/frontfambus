"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  MAX_VENTAS_ABIERTAS,
  usePOSStore,
  ventasConActiva,
} from "@/lib/pos/store";
import type { CartItem } from "@/lib/pos/types";
import { nombreDeVenta, resumenDeVenta } from "./VentasAbiertas";

/**
 * "Mover" de una línea del carrito: la pasa a otra venta abierta o a una
 * venta nueva en espera (separar la cuenta). Si la línea tiene más de una
 * unidad, deja escoger cuántas pasar; el resto se queda en esta venta.
 */
export function MoverLineaMenu({ item }: { item: CartItem }): JSX.Element {
  const ventasGuardadas = usePOSStore((s) => s.ventas);
  const ventaActivaId = usePOSStore((s) => s.ventaActivaId);
  const cart = usePOSStore((s) => s.cart);
  const customer = usePOSStore((s) => s.customer);
  const documentType = usePOSStore((s) => s.documentType);
  const moverLinea = usePOSStore((s) => s.moverLinea);
  const cobros = usePOSStore((s) => s.cobros);

  const [abierto, setAbierto] = useState(false);
  const [cantidadTexto, setCantidadTexto] = useState(String(item.candet));
  // Posición fija junto al botón: la lista del carrito tiene scroll propio y
  // un panel absoluto quedaría recortado en las últimas líneas.
  const [posicion, setPosicion] = useState<CSSProperties>({});
  const contenedorRef = useRef<HTMLDivElement>(null);
  const botonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const cantidadId = useId();

  const todas = useMemo(
    () => ventasConActiva({ ventas: ventasGuardadas, ventaActivaId, cart, customer, documentType }),
    [ventasGuardadas, ventaActivaId, cart, customer, documentType],
  );
  // Una venta a medio cobrar no recibe líneas: cambiaría el total del cobro.
  const otras = useMemo(
    () => todas.filter((v) => v.id !== ventaActivaId && !cobros.includes(v.id)),
    [todas, ventaActivaId, cobros],
  );
  const lleno = todas.length >= MAX_VENTAS_ABIERTAS;
  const unidad = item.product.unit?.trim() || "UND";
  const cantidad = Number(cantidadTexto.replace(",", "."));
  const cantidadValida = Number.isFinite(cantidad) && cantidad > 0 && cantidad <= item.candet;

  // Cerrar con Esc o al hacer clic afuera.
  useEffect(() => {
    if (!abierto) return;
    const afuera = (e: MouseEvent): void => {
      if (!contenedorRef.current?.contains(e.target as Node)) setAbierto(false);
    };
    const tecla = (e: globalThis.KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setAbierto(false);
        botonRef.current?.focus();
      }
    };
    // Al desplazar la lista el botón se mueve: se cierra en vez de flotar suelto.
    const alDesplazar = (e: Event): void => {
      if (!contenedorRef.current?.contains(e.target as Node)) setAbierto(false);
    };
    document.addEventListener("mousedown", afuera);
    document.addEventListener("keydown", tecla, true);
    window.addEventListener("scroll", alDesplazar, true);
    window.addEventListener("resize", alDesplazar);
    return () => {
      document.removeEventListener("mousedown", afuera);
      document.removeEventListener("keydown", tecla, true);
      window.removeEventListener("scroll", alDesplazar, true);
      window.removeEventListener("resize", alDesplazar);
    };
  }, [abierto]);

  function alternar(): void {
    setCantidadTexto(String(item.candet));
    const caja = botonRef.current?.getBoundingClientRect();
    if (caja) {
      const derecha = Math.max(8, window.innerWidth - caja.right);
      // Abre hacia arriba si abajo no cabe (~ 4 ventas en la lista).
      const alto = 150 + 52 * (otras.length + 1);
      setPosicion(
        caja.bottom + alto > window.innerHeight && caja.top > alto
          ? { position: "fixed", right: derecha, bottom: window.innerHeight - caja.top + 4 }
          : { position: "fixed", right: derecha, top: caja.bottom + 4 },
      );
    }
    setAbierto((a) => !a);
  }

  function moverA(destinoId: string | null): void {
    if (!cantidadValida) return;
    const destino = moverLinea(item.id, destinoId, cantidad);
    if (destino) {
      setAbierto(false);
      document.getElementById("cart-product-search")?.focus();
    }
  }

  return (
    <div ref={contenedorRef} className="relative">
      <button
        ref={botonRef}
        type="button"
        onClick={alternar}
        aria-expanded={abierto}
        aria-controls={abierto ? panelId : undefined}
        aria-label={`Mover ${item.product.name} a otra venta`}
        title="Mover a otra venta"
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${
          abierto
            ? "bg-primary/10 text-primary"
            : "text-text-muted hover:bg-surface-alt hover:text-primary"
        }`}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-4 w-4" aria-hidden="true">
          <path d="M7 7h13m0 0-4-4m4 4-4 4M17 17H4m0 0 4 4m-4-4 4-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {abierto && (
        <div
          id={panelId}
          role="dialog"
          aria-label={`Mover ${item.product.name}`}
          style={posicion}
          className="z-40 w-72 rounded-xl border border-border bg-surface p-3 text-left shadow-xl"
        >
          <p className="text-xs font-bold text-text-primary">Mover a otra venta</p>
          <p className="truncate text-[11px] text-text-muted">{item.product.name}</p>

          {item.candet > 1 && (
            <div className="mt-2 flex items-center gap-2">
              <label htmlFor={cantidadId} className="text-[11px] font-semibold text-text-secondary">
                Cantidad
              </label>
              <input
                id={cantidadId}
                type="number"
                inputMode="decimal"
                step="any"
                min="0"
                max={item.candet}
                value={cantidadTexto}
                onChange={(e) => setCantidadTexto(e.target.value)}
                aria-invalid={!cantidadValida}
                className={`h-8 w-20 rounded-lg border bg-surface-alt px-2 text-xs font-bold tabular-nums focus:border-primary focus:outline-none ${
                  cantidadValida ? "border-border" : "border-rose-400"
                }`}
              />
              <span className="text-[11px] text-text-muted">
                de {item.candet} {unidad}
              </span>
            </div>
          )}

          <ul className="mt-2 space-y-1">
            {otras.map((venta) => (
              <li key={venta.id}>
                <button
                  type="button"
                  onClick={() => moverA(venta.id)}
                  disabled={!cantidadValida}
                  className="flex w-full flex-col rounded-lg border border-border px-2.5 py-1.5 text-left hover:border-primary/50 hover:bg-surface-alt disabled:opacity-50"
                >
                  <span className="truncate text-xs font-bold text-text-primary">{nombreDeVenta(venta)}</span>
                  <span className="truncate text-[11px] text-text-muted">{resumenDeVenta(venta)}</span>
                </button>
              </li>
            ))}
            <li>
              <button
                type="button"
                onClick={() => moverA(null)}
                disabled={!cantidadValida || lleno}
                title={lleno ? `Máximo ${MAX_VENTAS_ABIERTAS} ventas abiertas` : undefined}
                className="w-full rounded-lg border border-dashed border-primary/50 px-2.5 py-1.5 text-left text-xs font-bold text-primary hover:bg-primary/5 disabled:opacity-50"
              >
                + Venta nueva en espera
              </button>
            </li>
          </ul>
        </div>
      )}
    </div>
  );
}
