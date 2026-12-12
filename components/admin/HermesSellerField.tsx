"use client";

import { type KeyboardEvent, useId, useState } from "react";
import useSWR from "swr";
import { hermesNitError } from "@/lib/admin/users";
import {
  type HermesSeller,
  fetchHermesSellers,
  findHermesSeller,
  hermesSellerTags,
  suggestedSellerSearch,
} from "@/lib/admin/hermesSellers";
import { useDebouncedValue } from "@/lib/hooks/debounce";

const SWR_OPTIONS = { revalidateOnFocus: false, shouldRetryOnError: false } as const;

interface HermesSellerFieldProps {
  tenantId: string;
  tenantLabel: string;
  value: string;
  onChange: (nit: string) => void;
  /** Cashier name and login: the search starts from them. */
  displayName: string;
  username: string;
}

/**
 * NIT del vendedor de SgHermes para una empresa, con búsqueda en los terceros
 * de esa empresa y confirmación del nombre con el que quedarán las facturas.
 */
export function HermesSellerField({
  tenantId,
  tenantLabel,
  value,
  onChange,
  displayName,
  username,
}: HermesSellerFieldProps): JSX.Element {
  const inputId = useId();
  const [searching, setSearching] = useState(false);
  const [term, setTerm] = useState("");

  const nit = value.trim();
  const formatError = hermesNitError(value);
  const checkedNit = useDebouncedValue(nit, 400);
  const check = useSWR(
    !formatError && checkedNit ? ["hermes-seller", tenantId, checkedNit] : null,
    () => fetchHermesSellers(tenantId, checkedNit, tenantLabel),
    SWR_OPTIONS,
  );

  const searchedTerm = useDebouncedValue(term.trim(), 350);
  const results = useSWR(
    searching ? ["hermes-sellers", tenantId, searchedTerm] : null,
    () => fetchHermesSellers(tenantId, searchedTerm, tenantLabel),
    SWR_OPTIONS,
  );

  function openSearch(): void {
    setTerm(suggestedSellerSearch(displayName, username));
    setSearching(true);
  }

  function pick(seller: HermesSeller): void {
    onChange(seller.nitter);
    setSearching(false);
  }

  function keepFormOpen(event: KeyboardEvent<HTMLInputElement>): void {
    // Enter inside the search must not submit the user form.
    if (event.key === "Enter") event.preventDefault();
  }

  return (
    <div className="text-sm">
      <label htmlFor={inputId} className="block font-medium text-text-secondary">
        NIT en {tenantLabel}
      </label>
      <div className="mt-1 flex gap-2">
        <input
          id={inputId}
          value={value}
          inputMode="numeric"
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={formatError ? true : undefined}
          className={`min-w-0 flex-1 rounded-lg border bg-surface px-3 py-2 text-sm text-text-primary outline-none focus:border-primary ${
            formatError ? "border-red-500" : "border-border"
          }`}
          placeholder="ej. 1116274616"
          maxLength={15}
        />
        <button
          type="button"
          onClick={() => (searching ? setSearching(false) : openSearch())}
          aria-expanded={searching}
          className="shrink-0 rounded-lg border border-border px-3 py-2 text-xs font-semibold text-text-secondary hover:bg-surface-alt"
        >
          {searching ? "Cerrar" : "Buscar tercero"}
        </button>
      </div>

      <LinkStatus
        formatError={formatError}
        nit={nit}
        settled={checkedNit === nit && !check.isLoading}
        seller={findHermesSeller(check.data, nit)}
        lookupError={check.error instanceof Error ? check.error.message : null}
        tenantLabel={tenantLabel}
      />

      {searching && (
        <div className="mt-2 rounded-lg border border-border bg-surface p-2">
          <input
            autoFocus
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            onKeyDown={keepFormOpen}
            aria-label={`Buscar en los terceros de ${tenantLabel}`}
            className="w-full rounded-md border border-border bg-surface px-2 py-1.5 text-sm text-text-primary outline-none focus:border-primary"
            placeholder="Nombre, apellido o cédula"
          />
          <p className="mt-1 text-xs text-text-muted">
            Sin texto se listan los vendedores y empleados de SgHermes en {tenantLabel}.
          </p>
          <SearchResults
            loading={results.isLoading || searchedTerm !== term.trim()}
            error={results.error instanceof Error ? results.error.message : null}
            sellers={results.data}
            currentNit={nit}
            searchedTerm={searchedTerm}
            onPick={pick}
          />
        </div>
      )}
    </div>
  );
}

function LinkStatus({
  formatError,
  nit,
  settled,
  seller,
  lookupError,
  tenantLabel,
}: {
  formatError: string | null;
  nit: string;
  settled: boolean;
  seller: HermesSeller | null;
  lookupError: string | null;
  tenantLabel: string;
}): JSX.Element {
  if (formatError) return <p className="mt-1 text-xs font-semibold text-red-700">{formatError}</p>;
  if (!nit) return <p className="mt-1 text-xs text-text-muted">Sin vincular.</p>;
  if (!settled) return <p className="mt-1 text-xs text-text-muted">Revisando en los terceros de {tenantLabel}…</p>;
  if (lookupError) return <p className="mt-1 text-xs text-amber-700">{lookupError}</p>;
  if (!seller) {
    return (
      <p className="mt-1 text-xs font-semibold text-red-700">
        Ese NIT no existe en los terceros de {tenantLabel}: el POS no deja facturar con él.
      </p>
    );
  }
  if (!seller.activo) {
    return (
      <p className="mt-1 text-xs font-semibold text-red-700">
        {seller.nombre} está inactivo en SgHermes: el POS no deja facturar con él.
      </p>
    );
  }
  return (
    <p className="mt-1 text-xs font-semibold text-emerald-700">
      Factura como <span className="whitespace-pre">{seller.nombre}</span>
    </p>
  );
}

function SearchResults({
  loading,
  error,
  sellers,
  currentNit,
  searchedTerm,
  onPick,
}: {
  loading: boolean;
  error: string | null;
  sellers: HermesSeller[] | undefined;
  currentNit: string;
  searchedTerm: string;
  onPick: (seller: HermesSeller) => void;
}): JSX.Element {
  if (loading) return <p className="mt-2 text-xs text-text-muted">Buscando…</p>;
  if (error) return <p className="mt-2 text-xs text-amber-700">{error}</p>;
  if (!sellers?.length) {
    return (
      <p className="mt-2 text-xs text-text-muted">
        {searchedTerm
          ? "Sin resultados. Prueba con el apellido o la cédula."
          : "No hay terceros marcados como vendedor o empleado. Busca por nombre o cédula."}
      </p>
    );
  }
  return (
    <ul className="mt-2 max-h-56 divide-y divide-border overflow-y-auto">
      {sellers.map((seller) => {
        const tags = hermesSellerTags(seller);
        const current = seller.nitter === currentNit;
        return (
          <li key={seller.nitter}>
            <button
              type="button"
              onClick={() => onPick(seller)}
              className={`flex w-full flex-col items-start px-2 py-1.5 text-left hover:bg-surface-alt ${
                current ? "bg-surface-alt" : ""
              }`}
            >
              <span className={`text-sm font-medium ${seller.activo ? "text-text-primary" : "text-text-muted"}`}>
                {seller.nombre || "(sin nombre)"}
              </span>
              <span className="text-xs text-text-muted">
                NIT {seller.nitter}
                {tags.length ? ` · ${tags.join(" · ")}` : ""}
                {current ? " · vinculado" : ""}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
