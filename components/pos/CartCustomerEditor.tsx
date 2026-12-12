"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePOSStore } from "@/lib/pos/store";
import { listTerceros } from "@/lib/erp/client";
import type { Tercero } from "@/lib/erp/types";

function nombreTercero(tercero: Tercero): string {
  return (
    tercero.razsoc?.trim() ||
    [tercero.nomter, tercero.nomter2, tercero.apeter, tercero.apeter2]
      .filter(Boolean)
      .join(" ")
      .trim() ||
    tercero.nomcom?.trim() ||
    "Cliente"
  );
}

interface CartCustomerEditorProps {
  /** Contenido que va en la misma fila, a la derecha del cliente (escritorio). */
  children?: ReactNode;
}

export function CartCustomerEditor({ children }: CartCustomerEditorProps): JSX.Element {
  const customer = usePOSStore((state) => state.customer);
  const setCustomer = usePOSStore((state) => state.setCustomer);
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState("");
  const [nit, setNit] = useState(customer.nit);
  const [name, setName] = useState(customer.name);
  const [results, setResults] = useState<Tercero[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    const search = query.trim();
    if (search.length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }

    let active = true;
    setSearching(true);
    const timer = setTimeout(() => {
      void listTerceros({ search, limit: 6 })
        .then((terceros) => {
          if (active) setResults(terceros ?? []);
        })
        .catch(() => {
          if (active) setResults([]);
        })
        .finally(() => {
          if (active) setSearching(false);
        });
    }, 250);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query]);

  function openEditor(): void {
    setNit(customer.nit);
    setName(customer.name);
    setQuery("");
    setResults([]);
    setEditing(true);
  }

  function selectTercero(tercero: Tercero): void {
    setNit(tercero.nitter);
    setName(nombreTercero(tercero));
    setQuery("");
    setResults([]);
  }

  function selectConsumidorFinal(): void {
    setCustomer({ ...customer, nit: "222222222", name: "CONSUMIDOR FINAL" });
    setEditing(false);
  }

  function applyCustomer(): void {
    setCustomer({
      ...customer,
      nit: nit.trim() || "222222222",
      name: name.trim() || "CONSUMIDOR FINAL",
    });
    setEditing(false);
  }

  return (
    <div className="min-w-0 flex-1">
      {/* Fila de la cabecera del carrito: cliente + lo que venga a su lado
          (el buscador de productos). El panel de edición ocupa todo el ancho. */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
        <div className="min-w-0 lg:w-[22rem] lg:shrink-0 xl:w-[24rem]">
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
            <div className="min-w-0 flex-1 leading-tight">
              <p className="truncate text-sm font-bold text-text-primary" title={customer.name}>
                {customer.name}
              </p>
              <p className="truncate font-mono text-[11px] text-text-muted">NIT: {customer.nit}</p>
            </div>
            <button
              type="button"
              onClick={editing ? () => setEditing(false) : openEditor}
              aria-expanded={editing}
              aria-controls="cart-customer-panel"
              className="h-8 shrink-0 rounded-lg border border-border bg-surface-alt px-2.5 text-xs font-bold text-primary hover:border-primary/50 hover:bg-surface"
            >
              {editing ? "Cerrar" : "Editar cliente / NIT"}
            </button>
          </div>
        </div>
        {children ? <div className="min-w-0 flex-1">{children}</div> : null}
      </div>

      {editing && (
        <div
          id="cart-customer-panel"
          className="mt-3 space-y-3 rounded-xl border border-border bg-surface-alt/60 p-3"
        >
          <div>
            <label className="mb-1 block text-xs font-bold text-text-secondary" htmlFor="cart-customer-search">
              Buscar cliente por NIT o nombre
            </label>
            <div className="relative">
              <input
                id="cart-customer-search"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Escribe para buscar un cliente registrado"
                className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none"
              />
              {searching && (
                <span className="absolute right-3 top-2.5 text-xs font-semibold text-primary">
                  Buscando…
                </span>
              )}
            </div>
            {results.length > 0 && (
              <div className="mt-2 max-h-40 overflow-y-auto rounded-lg border border-border bg-surface">
                {results.map((tercero) => (
                  <button
                    key={tercero.nitter}
                    type="button"
                    onClick={() => selectTercero(tercero)}
                    className="flex w-full items-center justify-between gap-3 border-b border-border px-3 py-2 text-left last:border-b-0 hover:bg-primary/10"
                  >
                    <span className="min-w-0 truncate text-sm font-semibold text-text-primary">
                      {nombreTercero(tercero)}
                    </span>
                    <span className="shrink-0 font-mono text-xs text-text-muted">
                      {tercero.nitter}
                    </span>
                  </button>
                ))}
              </div>
            )}
            {query.trim().length >= 2 && !searching && results.length === 0 && (
              <p className="mt-1 text-xs text-text-muted">
                No se encontraron clientes. Puedes ingresar los datos manualmente.
              </p>
            )}
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-xs font-bold text-text-secondary">
              NIT / Cédula
              <input
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={nit}
                onChange={(event) => setNit(event.target.value)}
                className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm font-normal text-text-primary focus:border-primary focus:outline-none"
              />
            </label>
            <label className="text-xs font-bold text-text-secondary">
              Nombre / Razón social
              <input
                type="text"
                autoComplete="off"
                value={name}
                onChange={(event) => setName(event.target.value)}
                className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm font-normal text-text-primary focus:border-primary focus:outline-none"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={selectConsumidorFinal}
              className="rounded-lg border border-border bg-surface px-3 py-2 text-xs font-semibold text-text-secondary hover:bg-surface-alt"
            >
              Usar Consumidor Final
            </button>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="rounded-lg border border-border bg-surface px-3 py-2 text-xs font-semibold text-text-secondary"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={applyCustomer}
                className="rounded-lg bg-primary px-3 py-2 text-xs font-bold text-primary-fg"
              >
                Aplicar cliente
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
