"use client";

import { useEffect, useId, useRef, useState } from "react";
import { DEFAULT_CUSTOMER } from "@/lib/pos/types";
import { ErpApiError } from "@/lib/erp/errors";
import { etiquetaTipnit } from "@/lib/erp/tiposDocumento";
import { buscarClientes, type ClientePOS } from "@/lib/pos/clientes";
import { NuevoClienteForm } from "./NuevoClienteForm";

const MIN_CARACTERES = 2;

/** SgHermes no le factura a un tercero inactivo ni a uno bloqueado por cartera. */
export function motivoNoFacturable(cliente: ClientePOS): string | null {
  if (cliente.inactivo) return "Inactivo en SgHermes";
  if (cliente.bloqueado) return "Bloqueado por cartera";
  return null;
}

interface SelectorClienteProps {
  /** id del panel (para el `aria-controls` del botón que lo abre). */
  id: string;
  /** id del campo de búsqueda. */
  idBuscador: string;
  /** Se eligió un tercero existente o se acaba de crear (`creado`). */
  onElegido: (cliente: ClientePOS, creado: boolean) => void;
  /** Esc en la búsqueda. */
  onCerrar: () => void;
  /** Si viene, el panel ofrece también "Usar Consumidor Final". */
  onConsumidorFinal?: () => void;
}

/**
 * Buscar un tercero de SgHermes por documento o nombre, o crearlo. El
 * documento nunca se escribe suelto: la venta sólo lleva terceros que existen
 * (si no, el backend la rechaza con "El tercero no existe").
 *
 * Se monta al abrirse, así que cada apertura empieza con la búsqueda vacía.
 */
export function SelectorCliente({
  id,
  idBuscador,
  onElegido,
  onCerrar,
  onConsumidorFinal,
}: SelectorClienteProps): JSX.Element {
  const [modo, setModo] = useState<"buscar" | "crear">("buscar");
  const [consulta, setConsulta] = useState("");
  const [resultados, setResultados] = useState<ClientePOS[]>([]);
  const [buscando, setBuscando] = useState(false);
  const [errorBusqueda, setErrorBusqueda] = useState<string | null>(null);
  const [activo, setActivo] = useState(0);

  const listaId = useId();
  const buscadorRef = useRef<HTMLInputElement>(null);
  const texto = consulta.trim();

  useEffect(() => {
    if (modo !== "buscar") return;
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
  }, [modo, texto]);

  useEffect(() => {
    if (modo === "buscar") buscadorRef.current?.focus();
  }, [modo]);

  function usar(cliente: ClientePOS, creado = false): void {
    if (motivoNoFacturable(cliente)) return;
    onElegido(cliente, creado);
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
    <div
      id={id}
      className="rounded-xl border border-border bg-surface-alt/60 p-3"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          // Sin esto, en el cobro Esc cerraría todo el modal de pago.
          e.preventDefault();
          e.stopPropagation();
          if (modo === "crear") setModo("buscar");
          else onCerrar();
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
          <label className="block text-xs font-bold text-text-secondary" htmlFor={idBuscador}>
            Buscar cliente por documento o nombre
          </label>
          <div className="relative">
            <input
              ref={buscadorRef}
              id={idBuscador}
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
                      motivo ? "cursor-not-allowed opacity-60" : "cursor-pointer"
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

          <div
            className={`flex flex-wrap items-center gap-2 pt-1 ${
              onConsumidorFinal ? "justify-between" : "justify-end"
            }`}
          >
            {onConsumidorFinal && (
              <button
                type="button"
                onClick={onConsumidorFinal}
                className="rounded-lg border border-border bg-surface px-3 py-2 text-xs font-semibold text-text-secondary hover:bg-surface-alt"
              >
                Usar {DEFAULT_CUSTOMER.name}
              </button>
            )}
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
  );
}
