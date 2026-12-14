"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { usePOSStore } from "@/lib/pos/store";
import { DEFAULT_CUSTOMER } from "@/lib/pos/types";
import { ErpApiError } from "@/lib/erp/errors";
import { etiquetaTipnit } from "@/lib/erp/tiposDocumento";
import { buscarClientes, clienteParaVenta, type ClientePOS } from "@/lib/pos/clientes";
import { NuevoClienteForm } from "./NuevoClienteForm";

const NITS_CONSUMIDOR_FINAL = new Set(["222222222", "222222222222"]);
const MIN_CARACTERES = 2;

function motivoNoFacturable(cliente: ClientePOS): string | null {
  if (cliente.inactivo) return "Inactivo en SgHermes";
  if (cliente.bloqueado) return "Bloqueado por cartera";
  return null;
}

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
  const [modo, setModo] = useState<"buscar" | "crear">("buscar");
  const [consulta, setConsulta] = useState("");
  const [resultados, setResultados] = useState<ClientePOS[]>([]);
  const [buscando, setBuscando] = useState(false);
  const [errorBusqueda, setErrorBusqueda] = useState<string | null>(null);
  const [activo, setActivo] = useState(0);
  const [aviso, setAviso] = useState<string | null>(null);

  const listaId = useId();
  const buscadorRef = useRef<HTMLInputElement>(null);
  const botonRef = useRef<HTMLButtonElement>(null);

  const esConsumidorFinal = NITS_CONSUMIDOR_FINAL.has(customer.nit.trim());
  const texto = consulta.trim();

  useEffect(() => {
    if (!abierto || modo !== "buscar") return;
    if (texto.length < MIN_CARACTERES) {
      setResultados([]);
      setBuscando(false);
      setErrorBusqueda(null);
      return;
    }
    const control = new AbortController();
    setBuscando(true);
    const timer = setTimeout(() => {
      buscarClientes(texto, control.signal)
        .then((encontrados) => {
          setResultados(encontrados);
          setErrorBusqueda(null);
          const primero = encontrados.findIndex((c) => motivoNoFacturable(c) === null);
          setActivo(primero >= 0 ? primero : 0);
        })
        .catch((err: unknown) => {
          if (control.signal.aborted) return;
          setResultados([]);
          setErrorBusqueda(
            err instanceof ErpApiError ? err.message : "No se pudo buscar. Revisa la conexión.",
          );
        })
        .finally(() => {
          if (!control.signal.aborted) setBuscando(false);
        });
    }, 250);
    return () => {
      control.abort();
      clearTimeout(timer);
    };
  }, [abierto, modo, texto]);

  useEffect(() => {
    if (abierto && modo === "buscar") buscadorRef.current?.focus();
  }, [abierto, modo]);

  useEffect(() => {
    if (!aviso) return;
    const timer = setTimeout(() => setAviso(null), 4000);
    return () => clearTimeout(timer);
  }, [aviso]);

  function abrir(): void {
    setAviso(null);
    setConsulta("");
    setResultados([]);
    setErrorBusqueda(null);
    setModo("buscar");
    setAbierto(true);
  }

  function cerrar(): void {
    setAbierto(false);
    setModo("buscar");
    botonRef.current?.focus();
  }

  function usar(cliente: ClientePOS, creado = false): void {
    if (motivoNoFacturable(cliente)) return;
    setCustomer(clienteParaVenta(cliente));
    setAviso(creado ? `Cliente ${cliente.nombre} creado en Terceros.` : null);
    setAbierto(false);
    setModo("buscar");
    // De vuelta a vender: el siguiente paso suele ser escanear productos.
    requestAnimationFrame(() => document.getElementById("cart-product-search")?.focus());
  }

  function usarConsumidorFinal(): void {
    resetCustomer();
    setAbierto(false);
    setModo("buscar");
  }

  function moverActivo(paso: 1 | -1): void {
    if (resultados.length === 0) return;
    setActivo((actual) => (actual + paso + resultados.length) % resultados.length);
  }

  function opcionId(indice: number): string {
    return `${listaId}-opcion-${indice}`;
  }

  const sinResultados =
    texto.length >= MIN_CARACTERES && !buscando && !errorBusqueda && resultados.length === 0;

  return (
    <div className="min-w-0 flex-1">
      {/* Fila de la cabecera del carrito: cliente + lo que venga a su lado
          (el buscador de productos). El panel ocupa todo el ancho. */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
        <div className="relative min-w-0 lg:w-[22rem] lg:shrink-0 xl:w-[24rem]">
          <span className="text-[10px] font-bold uppercase tracking-wider text-text-muted">
            Cliente de la factura
          </span>
          <div className="mt-1 flex h-11 items-center gap-2 rounded-xl border border-border bg-surface pl-3 pr-1.5">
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
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-muted hover:bg-surface-alt hover:text-text-primary"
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
              className="h-8 shrink-0 rounded-lg border border-border bg-surface-alt px-2.5 text-xs font-bold text-primary hover:border-primary/50 hover:bg-surface"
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
        <div
          id="cart-customer-panel"
          className="mt-3 rounded-xl border border-border bg-surface-alt/60 p-3"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (modo === "crear") setModo("buscar");
              else cerrar();
            }
          }}
        >
          {modo === "crear" ? (
            <NuevoClienteForm
              semilla={consulta}
              onCreado={(cliente) => usar(cliente, true)}
              onCancelar={() => setModo("buscar")}
            />
          ) : (
            <div className="space-y-2">
              <label
                className="block text-xs font-bold text-text-secondary"
                htmlFor="cart-customer-search"
              >
                Buscar cliente por documento o nombre
              </label>
              <div className="relative">
                <input
                  ref={buscadorRef}
                  id="cart-customer-search"
                  type="search"
                  role="combobox"
                  aria-expanded={resultados.length > 0}
                  aria-controls={listaId}
                  aria-autocomplete="list"
                  aria-activedescendant={resultados.length > 0 ? opcionId(activo) : undefined}
                  autoComplete="off"
                  spellCheck={false}
                  value={consulta}
                  onChange={(event) => setConsulta(event.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      moverActivo(1);
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      moverActivo(-1);
                    } else if (e.key === "Enter") {
                      e.preventDefault();
                      const elegido = resultados[activo];
                      if (elegido) usar(elegido);
                      else if (sinResultados) setModo("crear");
                    }
                  }}
                  placeholder="Cédula, NIT o nombre (ej. 1085… o Portilla Lizeth)"
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 pr-24 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 [&::-webkit-search-cancel-button]:hidden"
                />
                {buscando && (
                  <span
                    className="absolute right-3 top-2.5 text-xs font-semibold text-primary"
                    aria-live="polite"
                  >
                    Buscando…
                  </span>
                )}
              </div>

              {texto.length > 0 && texto.length < MIN_CARACTERES && (
                <p className="text-xs text-text-muted">Escribe al menos {MIN_CARACTERES} caracteres.</p>
              )}

              {errorBusqueda && (
                <p role="alert" className="text-xs font-medium text-rose-700">
                  {errorBusqueda}
                </p>
              )}

              {resultados.length > 0 && (
                <ul
                  id={listaId}
                  role="listbox"
                  aria-label="Clientes encontrados"
                  className="max-h-60 overflow-y-auto rounded-lg border border-border bg-surface"
                >
                  {resultados.map((cliente, indice) => {
                    const motivo = motivoNoFacturable(cliente);
                    const marcado = indice === activo;
                    return (
                      <li
                        key={cliente.nitter}
                        id={opcionId(indice)}
                        role="option"
                        aria-selected={marcado}
                        aria-disabled={motivo ? true : undefined}
                        onMouseEnter={() => setActivo(indice)}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => usar(cliente)}
                        title={motivo ? `No se puede facturar: ${motivo}` : undefined}
                        className={`flex items-center justify-between gap-3 border-b border-border px-3 py-2 last:border-b-0 ${
                          motivo
                            ? "cursor-not-allowed opacity-60"
                            : "cursor-pointer"
                        } ${marcado ? "bg-primary/10" : ""}`}
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-semibold text-text-primary">
                            {cliente.nombre}
                          </span>
                          <span className="block truncate text-xs text-text-muted">
                            <span className="font-mono">
                              {etiquetaTipnit(cliente.tipnit)} {cliente.nitter}
                            </span>
                            {cliente.telefono ? ` · ${cliente.telefono}` : ""}
                          </span>
                        </span>
                        {motivo ? (
                          <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                            {motivo}
                          </span>
                        ) : (
                          marcado && (
                            <kbd className="hidden shrink-0 rounded border border-border bg-surface-alt px-1.5 font-mono text-[10px] text-text-muted sm:inline">
                              Enter
                            </kbd>
                          )
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}

              {sinResultados && (
                <p className="text-xs text-text-muted">
                  No hay clientes con «{texto}». Puedes crearlo ahora (Enter).
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={usarConsumidorFinal}
                  className="rounded-lg border border-border bg-surface px-3 py-2 text-xs font-semibold text-text-secondary hover:bg-surface-alt"
                >
                  Usar {DEFAULT_CUSTOMER.name}
                </button>
                <button
                  type="button"
                  onClick={() => setModo("crear")}
                  className={`rounded-lg px-3 py-2 text-xs font-bold ${
                    sinResultados
                      ? "bg-primary text-primary-fg"
                      : "border border-primary/40 bg-surface text-primary hover:bg-primary/5"
                  }`}
                >
                  + Crear cliente nuevo
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
