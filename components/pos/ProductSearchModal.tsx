"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useId } from "react";
import { useEsMovil } from "@/lib/hooks/useEsMovil";
import { usePOSStore } from "@/lib/pos/store";
import { searchPOSProducts } from "@/lib/api/pos";
import { buscarEnCatalogo, resolverEntrada, useVersionCatalogo } from "@/lib/pos/catalogo";
import { formatMoneyFull } from "@/lib/format/currency";
import { playErrorTone, playSuccessBeep } from "./BarcodeScannerListener";
import { resolverProductoParaEnter } from "@/lib/pos/quickScan";
import type { POSProduct } from "@/lib/pos/types";

interface ProductSearchModalProps {
  tenant?: string;
}

/** Límite que devuelve el backend por consulta (ver `searchPOSProducts`). */
const LIMITE_RESULTADOS = 200;
/** Filas que salta PageUp / PageDown. */
const SALTO_PAGINA = 10;
/** Por debajo de este disponible se resalta como stock bajo. */
const STOCK_BAJO = 5;

const formatoCantidad = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 });

function stockNumerico(stock: POSProduct["stock"]): number | null {
  if (stock === null || stock === undefined) return null;
  const valor = Number(stock);
  return Number.isFinite(valor) ? valor : null;
}

/** Resalta la primera aparición de `consulta` dentro de `texto`. */
function Resaltado({ texto, consulta }: { texto: string; consulta: string }): JSX.Element {
  const limpio = consulta.trim().toLowerCase();
  const inicio = limpio ? texto.toLowerCase().indexOf(limpio) : -1;
  if (inicio < 0) return <>{texto}</>;
  const fin = inicio + limpio.length;
  return (
    <>
      {texto.slice(0, inicio)}
      <mark className="rounded-sm bg-amber-200/80 text-inherit">{texto.slice(inicio, fin)}</mark>
      {texto.slice(fin)}
    </>
  );
}

export function ProductSearchModal({ tenant }: ProductSearchModalProps): JSX.Element | null {
  const isSearchModalOpen = usePOSStore((s) => s.isSearchModalOpen);
  const initialQuery = usePOSStore((s) => s.searchModalInitialQuery);
  const closeSearchModal = usePOSStore((s) => s.closeSearchModal);
  const addItem = usePOSStore((s) => s.addItem);
  const cart = usePOSStore((s) => s.cart);
  const titleId = useId();
  const tableId = useId();

  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const esMovil = useEsMovil();
  const [query, setQuery] = useState("");
  const [remotos, setRemotos] = useState<POSProduct[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [isLoading, setIsLoading] = useState(false);

  // Con la copia local del catálogo la tabla se filtra al teclear, sin red y
  // sin pausa. Sin copia (primer arranque, PC con el backend anterior) se
  // consulta a la PC como siempre.
  const versionCatalogo = useVersionCatalogo(tenant);
  const locales = useMemo(
    () => (isSearchModalOpen ? buscarEnCatalogo(tenant, query) : null),
    // versionCatalogo: re-filtrar cuando llega una copia nueva.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isSearchModalOpen, tenant, query, versionCatalogo],
  );
  const products = locales ?? remotos;

  // Al abrir, arrancar con lo que el cajero ya escribió en el buscador del
  // carrito. Se ajusta durante el render para que el campo nazca con ese texto.
  const [wasOpen, setWasOpen] = useState(isSearchModalOpen);
  if (wasOpen !== isSearchModalOpen) {
    setWasOpen(isSearchModalOpen);
    if (isSearchModalOpen) {
      setQuery(initialQuery);
      setSelectedIndex(0);
    }
  }

  const cantidadesEnCarrito = new Map<string, number>();
  for (const item of cart) {
    cantidadesEnCarrito.set(
      item.product.sku,
      (cantidadesEnCarrito.get(item.product.sku) ?? 0) + item.candet,
    );
  }

  // Sin copia local: buscar en la PC (con pausa de 120 ms al teclear).
  const usarRed = isSearchModalOpen && locales === null;
  useEffect(() => {
    if (!usarRed) return;
    let active = true;

    const timeout = setTimeout(async () => {
      setIsLoading(true);
      try {
        const results = await searchPOSProducts(query, tenant);
        if (active) {
          setRemotos(results);
          setSelectedIndex(0);
        }
      } finally {
        if (active) setIsLoading(false);
      }
    }, query ? 120 : 0);

    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [query, tenant, usarRed]);
  // Una búsqueda en la PC que quedó a medias al llegar la copia local no
  // debe dejar el "Buscando…" pegado.
  const cargando = usarRed && isLoading;

  // Apertura del <dialog> nativo. En layout effect para que el campo tenga el
  // foco antes de la siguiente tecla (el cajero viene escribiendo).
  useLayoutEffect(() => {
    const dialog = dialogRef.current;

    if (isSearchModalOpen) {
      if (dialog && !dialog.open) {
        const activo = document.activeElement;
        openerRef.current = activo instanceof HTMLElement ? activo : null;
        dialog.showModal();
        const input = inputRef.current;
        if (input) {
          input.focus();
          const fin = input.value.length;
          input.setSelectionRange(fin, fin);
        }
      }
      return;
    }

    if (dialog?.open) dialog.close();
    // El <dialog> se desmonta al cerrar y el navegador no devuelve el foco:
    // regresarlo a quien abrió. Si ya no existe (p. ej. el botón del carrito
    // vacío) o era el <body> (F7 sin foco), ir al buscador del carrito para
    // seguir escaneando o escribiendo.
    const opener = openerRef.current;
    openerRef.current = null;
    const destino =
      opener?.isConnected && opener !== document.body
        ? opener
        : document.getElementById("cart-product-search");
    destino?.focus();
  }, [isSearchModalOpen]);

  // Fallback para light-dismiss en navegadores que no soportan closedby="any"
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    function handleClickOutside(event: MouseEvent): void {
      if (!dialog || event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const isInside =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!isInside) {
        closeSearchModal();
      }
    }

    dialog.addEventListener("click", handleClickOutside);
    return () => dialog.removeEventListener("click", handleClickOutside);
  }, [closeSearchModal, isSearchModalOpen]);

  // Asegurar que la fila seleccionada esté visible en el scroll
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const selectedEl = body.children[selectedIndex] as HTMLElement | undefined;
    selectedEl?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  // Al elegir un producto se cierra la búsqueda para ver el carrito de una
  // vez; el foco vuelve al buscador del carrito para el siguiente producto.
  function handleSelectProduct(product: POSProduct): void {
    addItem(product, 1);
    playSuccessBeep();
    setQuery("");
    setSelectedIndex(0);
    closeSearchModal();
  }

  async function handleEnterSubmit(): Promise<void> {
    const clean = query.trim();
    if (!clean) {
      if (products[selectedIndex]) {
        handleSelectProduct(products[selectedIndex]);
      }
      return;
    }

    const matchLocal =
      resolverProductoParaEnter(clean, products) ?? products[selectedIndex] ?? null;
    if (matchLocal) {
      handleSelectProduct(matchLocal);
      return;
    }

    // Si la pistola envió Enter antes de que terminara la búsqueda en la PC,
    // o es un producto que la copia local aún no tiene, preguntar el código.
    const resultado = await resolverEntrada(tenant, clean);
    if (resultado.tipo === "producto") {
      handleSelectProduct(resultado.producto);
      return;
    }

    playErrorTone();
    inputRef.current?.select();
  }

  function moverSeleccion(delta: number, ciclico: boolean): void {
    setSelectedIndex((prev) => {
      if (!products.length) return 0;
      const next = prev + delta;
      if (ciclico) return (next + products.length) % products.length;
      return Math.min(products.length - 1, Math.max(0, next));
    });
  }

  function handleKeyDown(e: React.KeyboardEvent): void {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      moverSeleccion(1, true);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      moverSeleccion(-1, true);
    } else if (e.key === "PageDown") {
      e.preventDefault();
      moverSeleccion(SALTO_PAGINA, false);
    } else if (e.key === "PageUp") {
      e.preventDefault();
      moverSeleccion(-SALTO_PAGINA, false);
    } else if (e.key === "Enter") {
      e.preventDefault();
      void handleEnterSubmit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeSearchModal();
    }
  }

  if (!isSearchModalOpen) return null;

  const rowId = (idx: number): string => `${tableId}-fila-${idx}`;
  const selectedProduct = products[selectedIndex];
  const hayMasResultados = products.length >= LIMITE_RESULTADOS;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="app-dialog fixed inset-0 z-50 m-auto flex max-w-6xl flex-col overflow-hidden bg-surface p-0 text-text-primary shadow-2xl lg:h-[92vh] lg:max-h-[860px] lg:w-[96vw] lg:rounded-2xl lg:border lg:border-border/80 backdrop:bg-black/60 backdrop:backdrop-blur-sm animate-in fade-in zoom-in-95 duration-150"
      onCancel={(e) => {
        e.preventDefault();
        closeSearchModal();
      }}
    >
      {/* Cabecera: título, campo de búsqueda y conteo */}
      <div className="border-b border-border bg-surface-alt px-4 pb-3 pt-3 sm:px-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} className="h-4 w-4" aria-hidden="true">
                <circle cx="11" cy="11" r="8" />
                <path d="M21 21l-4.35-4.35" strokeLinecap="round" />
              </svg>
            </div>
            <div className="min-w-0">
              <h2 id={titleId} className="text-base font-bold leading-tight text-text-primary">
                Búsqueda de productos
              </h2>
              <p className="hidden truncate text-xs text-text-muted lg:block">
                Filtra por nombre, referencia o código de barras · Enter agrega la fila marcada
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeSearchModal}
            className="-mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-text-muted hover:bg-surface hover:text-text-primary lg:mr-0 lg:h-8 lg:w-8"
            aria-label="Cerrar búsqueda"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-5 w-5" aria-hidden="true">
              <path d="M18 6L6 18M6 6l12 12" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center lg:mt-3">
          <div className="relative min-w-0 flex-1">
            <input
              ref={inputRef}
              type="search"
              role="combobox"
              aria-expanded="true"
              aria-controls={tableId}
              aria-activedescendant={selectedProduct ? rowId(selectedIndex) : undefined}
              aria-label="Buscar producto"
              autoComplete="off"
              spellCheck={false}
              data-pos-search="true"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (locales !== null) setSelectedIndex(0);
              }}
              onKeyDown={handleKeyDown}
              placeholder={
                esMovil ? "Nombre, código o referencia…" : "Escribe para buscar… (ej. Aceite, Casco, 770…)"
              }
              className="h-11 w-full rounded-xl border border-primary/40 bg-surface pl-10 pr-20 text-sm font-medium text-text-primary shadow-sm placeholder:text-text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 [&::-webkit-search-cancel-button]:hidden"
            />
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
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  inputRef.current?.focus();
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-xs font-semibold text-text-muted hover:bg-surface-alt hover:text-text-primary"
              >
                Borrar
              </button>
            )}
          </div>

          <div className="flex shrink-0 items-center justify-between gap-3 text-xs sm:justify-end" aria-live="polite">
            <span className="whitespace-nowrap text-text-muted">
              {cargando ? (
                "Buscando…"
              ) : (
                <>
                  <strong className="font-bold text-text-secondary">{products.length}</strong>{" "}
                  {products.length === 1 ? "registro" : "registros"}
                  {hayMasResultados && " · afina la búsqueda para ver más"}
                </>
              )}
            </span>
          </div>
        </div>
      </div>

      {/* Resultados en tabla (estilo Hermes) */}
      <div className="relative flex-1 overflow-auto overscroll-contain pb-[var(--safe-bottom)]">
        {cargando && products.length === 0 ? (
          <div className="flex h-48 items-center justify-center text-sm text-text-muted">
            Buscando productos...
          </div>
        ) : products.length === 0 ? (
          <div className="flex h-48 flex-col items-center justify-center p-6 text-center">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.5}
              aria-hidden="true"
              className="mb-2 h-12 w-12 text-text-muted/60"
            >
              <circle cx="11" cy="11" r="8" />
              <path d="M21 21l-4.35-4.35" strokeLinecap="round" />
            </svg>
            <p className="font-semibold text-text-primary">No se encontraron productos</p>
            <p className="mt-1 text-xs text-text-muted">
              Verifica el término de búsqueda o el código escaneado
            </p>
          </div>
        ) : (
          <table
            id={tableId}
            role="grid"
            aria-readonly="true"
            aria-labelledby={titleId}
            className="w-full border-separate border-spacing-0 text-sm"
          >
            {/* En el celular cada fila es una tarjeta (nombre completo, código y
                existencias debajo) y el encabezado de columnas no hace falta. */}
            <thead className="sr-only sm:not-sr-only sm:sticky sm:top-0 z-10 bg-surface-alt text-left text-[11px] font-bold uppercase tracking-wide text-text-muted">
              <tr>
                <th scope="col" className="whitespace-nowrap border-b border-border py-2 pl-4 pr-3 sm:pl-5">Código</th>
                <th scope="col" className="hidden whitespace-nowrap border-b border-border px-3 py-2 md:table-cell">Cód. barras</th>
                <th scope="col" className="border-b border-border px-3 py-2">Detalle</th>
                <th scope="col" className="hidden whitespace-nowrap border-b border-border px-3 py-2 lg:table-cell">Línea</th>
                <th scope="col" className="hidden whitespace-nowrap border-b border-border px-3 py-2 lg:table-cell">Medida</th>
                <th scope="col" className="hidden whitespace-nowrap border-b border-border px-3 py-2 text-right xl:table-cell">IVA</th>
                <th scope="col" className="whitespace-nowrap border-b border-border px-3 py-2 text-right">V/Unitario</th>
                <th scope="col" className="whitespace-nowrap border-b border-border px-3 py-2 text-right">Disponibles</th>
                <th scope="col" className="border-b border-border py-2 pl-2 pr-4 sm:pr-5">
                  <span className="sr-only">Agregar</span>
                </th>
              </tr>
            </thead>
            <tbody ref={bodyRef}>
              {products.map((product, idx) => {
                const isSelected = idx === selectedIndex;
                const stock = stockNumerico(product.stock);
                const agotado = stock !== null && stock <= 0;
                const stockBajo = stock !== null && stock > 0 && stock <= STOCK_BAJO;
                const enCarrito = cantidadesEnCarrito.get(product.sku) ?? 0;
                const celda = `border-b border-border/60 py-2 ${
                  isSelected ? "bg-primary/10" : "group-hover:bg-surface-alt"
                }`;

                return (
                  <tr
                    key={product.sku}
                    id={rowId(idx)}
                    aria-selected={isSelected}
                    onClick={() => {
                      setSelectedIndex(idx);
                      handleSelectProduct(product);
                    }}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    className={`group scroll-mt-9 cursor-pointer ${
                      agotado ? "text-text-muted" : "text-text-primary"
                    }`}
                  >
                    <td
                      className={`${celda} hidden whitespace-nowrap pl-4 pr-3 font-mono text-xs font-bold sm:table-cell sm:pl-5 ${
                        isSelected ? "shadow-[inset_3px_0_0_0_var(--color-primary)]" : ""
                      }`}
                    >
                      <Resaltado texto={product.sku} consulta={query} />
                    </td>
                    <td className={`${celda} hidden whitespace-nowrap px-3 font-mono text-xs text-text-muted md:table-cell`}>
                      {product.barcode ? <Resaltado texto={product.barcode} consulta={query} /> : "—"}
                    </td>
                    <td className={`${celda} w-full max-w-0 py-3 pl-4 pr-3 sm:py-2 sm:pl-3`}>
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="line-clamp-2 font-semibold leading-snug sm:line-clamp-1 sm:leading-normal" title={product.name}>
                          <Resaltado texto={product.name} consulta={query} />
                        </span>
                        {enCarrito > 0 && (
                          <span
                            className="shrink-0 rounded-full bg-primary px-1.5 py-0.5 font-mono text-[10px] font-black text-primary-fg"
                            title={`${formatoCantidad.format(enCarrito)} en el carrito`}
                          >
                            ×{formatoCantidad.format(enCarrito)}
                          </span>
                        )}
                      </div>
                      {product.brand && (
                        <p className="hidden truncate text-[11px] text-text-muted sm:block">{product.brand}</p>
                      )}
                      <p className="mt-0.5 truncate text-xs text-text-muted sm:hidden">
                        <span className="font-mono">
                          <Resaltado texto={product.sku} consulta={query} />
                        </span>
                        {product.brand ? ` · ${product.brand}` : ""}
                      </p>
                    </td>
                    <td className={`${celda} hidden whitespace-nowrap px-3 text-xs text-text-secondary lg:table-cell`}>
                      {product.category ?? "—"}
                    </td>
                    <td className={`${celda} hidden whitespace-nowrap px-3 text-xs text-text-secondary lg:table-cell`}>
                      {product.unit ?? "UND"}
                    </td>
                    <td className={`${celda} hidden whitespace-nowrap px-3 text-right text-xs tabular-nums text-text-secondary xl:table-cell`}>
                      {product.vatPct ? `${product.vatPct}%` : "—"}
                    </td>
                    <td className={`${celda} whitespace-nowrap px-1 text-right font-bold tabular-nums sm:px-3`}>
                      {formatMoneyFull(product.price)}
                      <span
                        className={`mt-0.5 block text-xs sm:hidden ${
                          agotado
                            ? "font-bold text-rose-700"
                            : stockBajo
                              ? "font-bold text-amber-700"
                              : "font-normal text-text-muted"
                        }`}
                      >
                        {stock === null ? "" : agotado ? "Agotado" : `Quedan ${formatoCantidad.format(stock)}`}
                      </span>
                    </td>
                    <td className={`${celda} hidden whitespace-nowrap px-3 text-right tabular-nums sm:table-cell`}>
                      {stock === null ? (
                        <span className="text-text-muted">—</span>
                      ) : agotado ? (
                        <span className="rounded bg-rose-500/10 px-1.5 py-0.5 text-xs font-bold text-rose-700">
                          Agotado
                        </span>
                      ) : (
                        <span className={stockBajo ? "font-bold text-amber-700" : "text-text-secondary"}>
                          {formatoCantidad.format(stock)}
                        </span>
                      )}
                    </td>
                    <td className={`${celda} whitespace-nowrap pl-2 pr-4 text-right sm:pr-5`}>
                      <button
                        type="button"
                        tabIndex={-1}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSelectProduct(product);
                        }}
                        aria-label={`Agregar ${product.name}`}
                        title="Agregar al carrito"
                        className={`inline-flex h-10 w-10 items-center justify-center rounded-xl text-xl lg:h-7 lg:w-7 lg:rounded-lg lg:text-base font-black leading-none transition-all active:scale-95 ${
                          isSelected
                            ? "bg-primary text-primary-fg shadow-sm"
                            : "border border-border bg-surface text-text-secondary group-hover:border-primary/50 group-hover:text-primary"
                        }`}
                      >
                        +
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Footer con atajos de teclado (en el celular no hay teclado físico) */}
      <div className="hidden border-t border-border bg-surface-alt px-4 py-2 sm:px-5 lg:block">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-muted">
          <span>
            <kbd className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[11px] shadow-xs">↑/↓</kbd>{" "}
            Navegar
          </span>
          <span className="hidden sm:inline">
            <kbd className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[11px] shadow-xs">RePág/AvPág</kbd>{" "}
            Saltar {SALTO_PAGINA}
          </span>
          <span>
            <kbd className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[11px] shadow-xs">Enter</kbd>{" "}
            Agregar al carrito
          </span>
          <span>
            <kbd className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[11px] shadow-xs">Esc</kbd>{" "}
            Cerrar
          </span>
        </div>
      </div>
    </dialog>
  );
}
