"use client";

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import {
  filtrarCajeros,
  type CajeroDeLaVenta,
  type CajeroPOS,
  type ListaCajerosPOS,
} from "@/lib/pos/cajero";

interface SelectorCajeroProps {
  cajero: CajeroDeLaVenta;
  /** `null`: la PC del negocio no ofrece cambiar de cajero. */
  lista: ListaCajerosPOS | null;
  /** Nombre del usuario con sesión: la opción "volver a mí". */
  nombreUsuario: string;
  onElegir: (cajero: CajeroPOS | null) => void;
}

function enfocarBuscadorDeProductos(): void {
  // Tras elegir, la caja sigue escaneando en la venta visible.
  requestAnimationFrame(() => document.getElementById("cart-product-search")?.focus());
}

/**
 * "Cajero: …" en la cabecera de la venta. Con la lista de la PC es un botón
 * que abre la búsqueda de cajeros; la elección queda fija en esta caja hasta
 * que la cambien. Sin lista es texto, como antes. Si la lista trae usuarios
 * de la app (sólo al admin), salen aparte de los vendedores de SgHermes.
 */
export function SelectorCajero({
  cajero,
  lista,
  nombreUsuario,
  onElegir,
}: SelectorCajeroProps): JSX.Element {
  const [abierto, setAbierto] = useState(false);
  const [busqueda, setBusqueda] = useState("");
  const contenedorRef = useRef<HTMLDivElement>(null);
  const botonRef = useRef<HTMLButtonElement>(null);

  // Cerrar al hacer clic fuera.
  useEffect(() => {
    if (!abierto) return;
    function alClic(e: MouseEvent): void {
      if (!contenedorRef.current?.contains(e.target as Node)) setAbierto(false);
    }
    document.addEventListener("mousedown", alClic);
    return () => document.removeEventListener("mousedown", alClic);
  }, [abierto]);

  const otros = (lista?.cajeros ?? []).filter((c) => c.nit !== lista?.propio);

  if (!lista || otros.length === 0) {
    return (
      <p className="pb-2 text-xs text-text-muted">
        Cajero: <span className="font-semibold text-text-secondary">{cajero.nombre}</span>
      </p>
    );
  }

  const encontrados = filtrarCajeros(otros, busqueda);
  const agrupado = otros.some((c) => c.origen === "app");
  const deLaApp = encontrados.filter((c) => c.origen === "app");
  const deSgHermes = encontrados.filter((c) => c.origen !== "app");
  const enOrden = [...deLaApp, ...deSgHermes];
  const yoCoincide = filtrarCajeros([{ nit: lista.propio ?? "", nombre: nombreUsuario }], busqueda).length > 0;

  function cerrar(): void {
    setAbierto(false);
    setBusqueda("");
  }

  function elegir(elegido: CajeroPOS | null): void {
    onElegir(elegido);
    cerrar();
    enfocarBuscadorDeProductos();
  }

  function alTeclear(e: KeyboardEvent<HTMLInputElement>): void {
    if (e.key === "Escape") {
      e.preventDefault();
      cerrar();
      botonRef.current?.focus();
    } else if (e.key === "Enter") {
      e.preventDefault();
      // Enter elige el primero de la lista, como en el buscador de clientes.
      if (yoCoincide) elegir(null);
      else if (enOrden[0]) elegir(enOrden[0]);
    }
  }

  const elegido = cajero.nitElegido !== null;
  const opcion =
    "flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-surface-alt focus:bg-surface-alt focus:outline-none";

  function opciones(cajeros: CajeroPOS[]): JSX.Element[] {
    return cajeros.map((c) => (
      <li key={c.nit}>
        <button type="button" className={opcion} onClick={() => elegir(c)}>
          <span>
            <span className="font-semibold">{c.nombre}</span>{" "}
            <span className="font-mono text-xs text-text-muted">
              {c.login ? `${c.login} · ${c.nit}` : c.nit}
            </span>
          </span>
          {cajero.nitElegido === c.nit && <span aria-label="actual">✓</span>}
        </button>
      </li>
    ));
  }

  function grupo(titulo: string, cajeros: CajeroPOS[]): JSX.Element | null {
    if (cajeros.length === 0) return null;
    return (
      <li>
        <p className="px-3 pb-1 pt-2 text-[10px] font-bold uppercase tracking-wide text-text-muted">
          {titulo}
        </p>
        <ul aria-label={titulo}>{opciones(cajeros)}</ul>
      </li>
    );
  }

  return (
    <div ref={contenedorRef} className="relative pb-1">
      <button
        ref={botonRef}
        type="button"
        onClick={() => setAbierto((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={abierto}
        title={
          elegido
            ? `La venta sale a nombre de ${cajero.nombre}. Queda registrada por ${nombreUsuario}.`
            : "Cambiar el cajero de las ventas de esta caja"
        }
        className={`flex items-center gap-1 rounded-lg border px-2 py-1 text-xs transition-colors ${
          elegido
            ? "border-amber-400 bg-amber-50 text-amber-900 hover:bg-amber-100"
            : "border-transparent text-text-muted hover:border-border hover:text-text-secondary"
        }`}
      >
        Cajero: <span className="font-semibold">{cajero.nombre}</span>
        <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" className="h-3.5 w-3.5">
          <path d="M5.5 7.5 10 12l4.5-4.5" stroke="currentColor" strokeWidth={1.6} fill="none" />
        </svg>
      </button>

      {abierto && (
        <div
          role="dialog"
          aria-label="Elegir cajero"
          className="absolute right-0 z-40 mt-1 w-80 rounded-xl border border-border bg-surface p-2 shadow-xl"
        >
          <input
            type="search"
            autoFocus
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            onKeyDown={alTeclear}
            // La pistola no agrega productos mientras se busca el cajero.
            data-pos-search="true"
            aria-label="Buscar cajero por nombre o documento"
            placeholder="Buscar por nombre o documento"
            className="mb-2 h-9 w-full rounded-lg border border-border bg-surface-alt px-3 text-sm focus:border-primary focus:outline-none"
          />
          <ul className="max-h-72 overflow-y-auto" aria-label="Cajeros">
            {yoCoincide && (
              <li>
                <button type="button" className={opcion} onClick={() => elegir(null)}>
                  <span>
                    <span className="font-semibold">{nombreUsuario}</span>{" "}
                    <span className="text-xs text-text-muted">(usuario con sesión)</span>
                  </span>
                  {!elegido && <span aria-label="actual">✓</span>}
                </button>
              </li>
            )}
            {agrupado ? (
              <>
                {grupo("Usuarios de la app", deLaApp)}
                {grupo("Vendedores de SgHermes", deSgHermes)}
              </>
            ) : (
              opciones(encontrados)
            )}
            {!yoCoincide && encontrados.length === 0 && (
              <li className="px-3 py-2 text-sm text-text-muted">
                {agrupado
                  ? "Nadie con ese nombre o documento."
                  : "Nadie con ese nombre o documento entre los vendedores de SgHermes."}
              </li>
            )}
          </ul>
          <p className="mt-2 border-t border-border px-1 pt-2 text-[11px] leading-snug text-text-muted">
            Las facturas salen a nombre del cajero elegido (vendedor en SgHermes) hasta que lo
            cambies. Tu usuario queda como quien las registró.
          </p>
        </div>
      )}
    </div>
  );
}
