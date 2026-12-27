"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePOSStore } from "@/lib/pos/store";
import { etiquetaTipnit } from "@/lib/erp/tiposDocumento";
import { clienteParaVenta, type ClientePOS } from "@/lib/pos/clientes";
import { SelectorCliente } from "./SelectorCliente";

const NITS_CONSUMIDOR_FINAL = new Set(["222222222", "222222222222"]);

interface CartCustomerEditorProps {
  /** Contenido que va en la misma fila, a la derecha del cliente (escritorio). */
  children?: ReactNode;
}

/**
 * Cliente de la factura. El documento no se escribe a mano: se elige un
 * tercero de SgHermes (o se crea uno) para que la venta no falle con
 * "El tercero no existe".
 */
export function CartCustomerEditor({ children }: CartCustomerEditorProps): JSX.Element {
  const customer = usePOSStore((state) => state.customer);
  const setCustomer = usePOSStore((state) => state.setCustomer);
  const resetCustomer = usePOSStore((state) => state.resetCustomer);

  const [abierto, setAbierto] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const botonRef = useRef<HTMLButtonElement>(null);

  const esConsumidorFinal = NITS_CONSUMIDOR_FINAL.has(customer.nit.trim());

  useEffect(() => {
    if (!aviso) return;
    const timer = setTimeout(() => setAviso(null), 4000);
    return () => clearTimeout(timer);
  }, [aviso]);

  function abrir(): void {
    setAviso(null);
    setAbierto(true);
  }

  function cerrar(): void {
    setAbierto(false);
    botonRef.current?.focus();
  }

  function usar(cliente: ClientePOS, creado: boolean): void {
    setCustomer(clienteParaVenta(cliente));
    setAviso(creado ? `Cliente ${cliente.nombre} creado en Terceros.` : null);
    setAbierto(false);
    // De vuelta a vender: el siguiente paso suele ser escanear productos.
    requestAnimationFrame(() => document.getElementById("cart-product-search")?.focus());
  }

  function usarConsumidorFinal(): void {
    resetCustomer();
    setAbierto(false);
  }

  return (
    <div className="min-w-0 flex-1">
      {/* Fila de la cabecera del carrito: cliente + lo que venga a su lado
          (el buscador de productos). El panel ocupa todo el ancho. */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
        <div className="relative min-w-0 lg:w-[22rem] lg:shrink-0 xl:w-[24rem]">
          <span className="text-[10px] font-bold uppercase tracking-wider text-text-muted">
            Cliente de la factura
          </span>
          <div className="mt-1 flex h-13 items-center gap-2 lg:h-11 rounded-xl border border-border bg-surface pl-3 pr-1.5">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-text-muted"
            >
              <path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2" strokeLinecap="round" />
              <circle cx="12" cy="7" r="4" />
            </svg>
            <div className="min-w-0 flex-1 leading-tight" data-testid="cliente-actual">
              <p className="truncate text-sm font-bold text-text-primary" title={customer.name}>
                {customer.name}
              </p>
              <p className="truncate font-mono text-[11px] text-text-muted">
                {esConsumidorFinal
                  ? "NIT"
                  : customer.tipnit
                    ? etiquetaTipnit(customer.tipnit)
                    : "Doc."}{" "}
                {customer.nit}
              </p>
            </div>
            {!esConsumidorFinal && !abierto && (
              <button
                type="button"
                onClick={usarConsumidorFinal}
                title="Volver a Consumidor Final"
                aria-label="Quitar cliente y usar Consumidor Final"
                className="flex h-10 w-10 shrink-0 lg:h-8 lg:w-8 items-center justify-center rounded-lg text-text-muted hover:bg-surface-alt hover:text-text-primary"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-4 w-4" aria-hidden="true">
                  <path d="M18 6L6 18M6 6l12 12" strokeLinecap="round" />
                </svg>
              </button>
            )}
            <button
              ref={botonRef}
              type="button"
              onClick={abierto ? cerrar : abrir}
              aria-expanded={abierto}
              aria-controls="cart-customer-panel"
              aria-label={abierto ? "Cerrar búsqueda de cliente" : "Cambiar cliente"}
              className="h-10 shrink-0 rounded-lg border border-border bg-surface-alt px-3.5 text-xs font-bold text-primary max-lg:text-sm lg:h-8 lg:px-2.5 hover:border-primary/50 hover:bg-surface"
            >
              {abierto ? "Cerrar" : "Cambiar"}
            </button>
          </div>
          {aviso && (
            // Flota bajo la caja en escritorio para no mover el buscador de productos.
            <p
              role="status"
              className="mt-1 truncate text-xs font-semibold text-emerald-700 lg:absolute lg:left-0 lg:right-0 lg:top-full"
            >
              {aviso}
            </p>
          )}
        </div>
        {children ? <div className="min-w-0 flex-1">{children}</div> : null}
      </div>


      {abierto && (
        <div className="mt-3">
          <SelectorCliente
            id="cart-customer-panel"
            idBuscador="cart-customer-search"
            onElegido={usar}
            onCerrar={cerrar}
            onConsumidorFinal={usarConsumidorFinal}
          />
        </div>
      )}
    </div>
  );
}
