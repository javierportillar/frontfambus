"use client";

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useEsMovil } from "@/lib/hooks/useEsMovil";
import { usePOSStore } from "@/lib/pos/store";
import { confirmarConServidor, productoEnCatalogo, resolverEntrada } from "@/lib/pos/catalogo";
import { playErrorTone, playSuccessBeep } from "./BarcodeScannerListener";

interface CartProductSearchProps {
  tenant?: string;
}

/**
 * Pausa sin teclear tras la cual se abre la búsqueda (F7) con lo escrito.
 * La pistola de códigos envía cada carácter a menos de 45 ms y cierra con
 * Enter, así que nunca alcanza esta pausa: el código se agrega directo sin
 * que el modal parpadee.
 */
const PAUSA_PARA_ABRIR_MS = 180;

/**
 * Buscador del carrito. Es la puerta de entrada al modal de búsqueda:
 * - Escribir (a velocidad humana) abre el modal con el texto y el cajero
 *   sigue escribiendo allí sin perder caracteres.
 * - Enter con un código exacto (pistola o teclado) agrega sin abrir el modal.
 *   Si el código está en la copia local del catálogo entra al instante, sin
 *   esperar a la PC (ver `lib/pos/catalogo.ts`).
 * - Enter con el campo vacío cobra, igual que F9, si hay productos en el
 *   carrito (la pistola y lo tecleado siempre llegan con texto, así que no
 *   se confunden). Con el carrito vacío abre el catálogo.
 * - ↓ o el botón F7 abren el catálogo completo.
 */
export function CartProductSearch({ tenant }: CartProductSearchProps): JSX.Element {
  const openSearchModal = usePOSStore((s) => s.openSearchModal);
  const openPaymentModal = usePOSStore((s) => s.openPaymentModal);
  const addItem = usePOSStore((s) => s.addItem);
  const hayProductos = usePOSStore((s) => s.cart.length > 0);

  const esMovil = useEsMovil();

  const [value, setValue] = useState("");
  const [buscando, setBuscando] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const enviandoRef = useRef(false);

  function cancelarApertura(): void {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  useEffect(() => cancelarApertura, []);

  function abrirModal(consulta: string): void {
    cancelarApertura();
    // El modal devuelve el foco a quien lo abrió: que sea este campo (y no el
    // botón Catálogo) para que al cerrar se pueda seguir escaneando o escribiendo.
    inputRef.current?.focus();
    // flushSync: el modal se monta y toma el foco antes de la siguiente tecla.
    flushSync(() => {
      openSearchModal(consulta);
      setValue("");
    });
  }

  function agregar(producto: Parameters<typeof addItem>[0]): void {
    addItem(producto, 1);
    playSuccessBeep();
    setValue("");
  }

  async function handleEnter(repetido: boolean): Promise<void> {
    cancelarApertura();
    const consulta = value.trim();
    if (!consulta) {
      // Enter sostenido tras agregar un producto no debe cobrar por accidente.
      if (repetido) return;
      if (usePOSStore.getState().cart.length > 0) {
        openPaymentModal();
      } else {
        abrirModal("");
      }
      return;
    }

    // Copia local del catálogo: sin red, sin "Buscando…".
    const instantaneo = productoEnCatalogo(tenant, consulta);
    if (instantaneo) {
      agregar(instantaneo);
      confirmarConServidor(tenant, instantaneo);
      return;
    }

    if (enviandoRef.current) return;

    enviandoRef.current = true;
    setBuscando(true);
    try {
      const resultado = await resolverEntrada(tenant, consulta);
      if (resultado.tipo === "producto") {
        agregar(resultado.producto);
        return;
      }

      if (resultado.tipo === "varios") {
        // Varias coincidencias: que el cajero elija en la tabla.
        abrirModal(consulta);
        return;
      }

      playErrorTone();
      inputRef.current?.select();
    } finally {
      enviandoRef.current = false;
      setBuscando(false);
    }
  }

  return (
    <div className="min-w-0">
      <label
        htmlFor="cart-product-search"
        className="text-[10px] font-bold uppercase tracking-wider text-text-muted"
      >
        Agregar producto
      </label>
      <div className="relative mt-1">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          aria-hidden="true"
          className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted"
        >
          <circle cx="11" cy="11" r="8" />
          <path d="M21 21l-4.35-4.35" strokeLinecap="round" />
        </svg>
        <input
          ref={inputRef}
          id="cart-product-search"
          type="text"
          autoComplete="off"
          spellCheck={false}
          data-pos-search="true"
          aria-haspopup="dialog"
          aria-keyshortcuts="F7"
          value={value}
          onChange={(e) => {
            const next = e.target.value;
            setValue(next);
            cancelarApertura();
            if (next.trim()) {
              timerRef.current = setTimeout(() => abrirModal(next), PAUSA_PARA_ABRIR_MS);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void handleEnter(e.repeat);
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              abrirModal(value);
            } else if (e.key === "Escape" && value) {
              e.preventDefault();
              cancelarApertura();
              setValue("");
            }
          }}
          placeholder={
            // En el celular no hay Enter ni cabe la ayuda larga.
            esMovil
              ? hayProductos
                ? "Agregar otro producto…"
                : "Nombre, código o referencia…"
              : hayProductos
                ? "Otro producto… o Enter para cobrar"
                : "Nombre, referencia o código de barras…"
          }
          className="h-12 w-full rounded-xl border lg:h-11 border-border bg-surface-alt pl-10 pr-12 text-sm sm:pr-32 font-medium text-text-primary shadow-inner placeholder:text-text-muted focus:border-primary focus:bg-surface focus:outline-none focus:ring-2 focus:ring-primary/20"
        />
        <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-1">
          {buscando && (
            <span className="px-1 text-[11px] font-semibold text-primary" aria-live="polite">
              Buscando…
            </span>
          )}
          <button
            type="button"
            onClick={() => abrirModal(value)}
            className="flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-xs font-bold text-text-secondary hover:border-primary/50 hover:text-primary lg:h-8"
            title="Abrir el catálogo de productos (F7)"
            aria-label="Abrir el catálogo de productos"
          >
            {/* En táctil no hay tecla F7: sólo el ícono de lista. */}
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden="true"
              className="h-4 w-4 sm:hidden"
            >
              <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" strokeLinecap="round" />
            </svg>
            <span className="hidden sm:inline">Catálogo</span>
            <kbd className="hidden rounded border border-border bg-surface-alt px-1 font-mono text-[10px] text-text-muted sm:inline">
              F7
            </kbd>
          </button>
        </div>
      </div>
    </div>
  );
}
