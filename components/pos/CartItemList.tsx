"use client";

import { useEffect, useRef, useState } from "react";
import { usePOSStore } from "@/lib/pos/store";
import { MoverLineaMenu } from "./MoverLineaMenu";
import { MIME_LINEA } from "./VentasAbiertas";
import { formatMoneyFull } from "@/lib/format/currency";
import type { CartItem } from "@/lib/pos/types";

/** Mismas columnas para el encabezado y cada fila en pantallas anchas. */
const COLUMNAS_XL =
  "xl:grid-cols-[minmax(0,1.6fr)_8.75rem_5.5rem_11rem_6rem_4.25rem]";

interface CartItemListProps {
  onOpenSearch?: () => void;
}

function CartItemRow({ item }: { item: CartItem }): JSX.Element {
  const updateQuantity = usePOSStore((s) => s.updateQuantity);
  const updateUnitPrice = usePOSStore((s) => s.updateUnitPrice);
  const updateDiscount = usePOSStore((s) => s.updateDiscount);
  const removeItem = usePOSStore((s) => s.removeItem);
  const filaRef = useRef<HTMLDivElement>(null);
  const unidad = item.product.unit?.trim() || "UND";
  // El precio puede llegar como texto ("12900.0") en carritos ya guardados:
  // se compara como número para no marcar cambios que no existen.
  const precioCatalogo = Math.max(0, Number(item.product.price) || 0);
  const precioModificado = Math.abs((Number(item.valuni) || 0) - precioCatalogo) >= 0.01;

  // Estados locales para los inputs para evitar que se borre el producto al teclear o vaciar el campo
  const [qtyText, setQtyText] = useState<string>(String(item.candet));
  const [priceText, setPriceText] = useState<string>(String(Number(item.valuni) || 0));

  useEffect(() => {
    setQtyText(String(item.candet));
  }, [item.candet]);

  useEffect(() => {
    setPriceText(String(Number(item.valuni) || 0));
  }, [item.valuni]);

  return (
    <div
      ref={filaRef}
      className={`group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2 rounded-xl border border-border bg-surface p-2 shadow-xs transition-colors hover:border-border-strong xl:gap-3 xl:px-3 ${COLUMNAS_XL}`}
    >
      {/* En pantallas anchas todo va en una sola línea: código, nombre, marca e IVA */}
      <div className="min-w-0 xl:flex xl:items-center xl:gap-2">
        <div className="flex min-w-0 items-center gap-2 xl:flex-1">
          {/* Asa para arrastrar la línea a otra venta (con mouse). Con teclado
              o pantalla táctil se usa el botón "Mover". */}
          <span
            draggable
            aria-hidden="true"
            title="Arrastrar a otra venta"
            onDragStart={(e) => {
              e.dataTransfer.setData(MIME_LINEA, item.id);
              e.dataTransfer.effectAllowed = "move";
              if (filaRef.current) e.dataTransfer.setDragImage(filaRef.current, 24, 20);
            }}
            className="hidden h-7 w-4 shrink-0 cursor-grab items-center justify-center rounded text-text-muted/60 hover:bg-surface-alt hover:text-text-secondary active:cursor-grabbing lg:flex"
          >
            <svg viewBox="0 0 10 16" fill="currentColor" className="h-3.5 w-2.5">
              <circle cx="2.5" cy="3" r="1.3" />
              <circle cx="7.5" cy="3" r="1.3" />
              <circle cx="2.5" cy="8" r="1.3" />
              <circle cx="7.5" cy="8" r="1.3" />
              <circle cx="2.5" cy="13" r="1.3" />
              <circle cx="7.5" cy="13" r="1.3" />
            </svg>
          </span>
          <span className="shrink-0 rounded bg-surface-alt px-1.5 py-0.5 font-mono text-[10px] font-bold text-text-secondary">
            {item.product.sku}
          </span>
          <h4 className="line-clamp-2 min-w-0 flex-1 break-words text-sm font-bold leading-tight text-text-primary xl:truncate">
            {item.product.name}
          </h4>
        </div>
        {(item.product.brand || item.vatPct > 0) && (
          <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-text-muted xl:mt-0 xl:shrink-0 xl:flex-nowrap">
            {item.product.brand && (
              <span className="truncate xl:max-w-[7rem]" title={item.product.brand}>
                {item.product.brand}
              </span>
            )}
            {item.vatPct > 0 && (
              <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-bold text-sky-800">
                IVA {item.vatPct}%
              </span>
            )}
          </div>
        )}
      </div>

      <div className="col-start-2 row-start-1 flex items-center justify-end gap-0.5 xl:col-start-6 xl:row-start-1">
      <MoverLineaMenu item={item} />
      <button
        type="button"
        onClick={() => removeItem(item.id)}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-rose-50 hover:text-rose-600"
        title="Eliminar producto del carrito"
        aria-label={`Eliminar ${item.product.name}`}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-4 w-4">
          <path d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      </div>

      <div className="col-start-1 row-start-2 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 xl:col-start-2 xl:row-start-1 xl:flex-nowrap">
        <label htmlFor={`price-${item.id}`} className="text-[10px] font-medium text-text-muted xl:hidden">
          Unitario
        </label>
        <div className="inline-flex items-center">
          <span className="mr-1 text-xs font-bold text-text-muted">$</span>
          <input
            id={`price-${item.id}`}
            type="number"
            step="any"
            min="0"
            value={priceText}
            onChange={(e) => {
              const text = e.target.value;
              setPriceText(text);
              const price = parseFloat(text);
              if (!Number.isNaN(price) && price >= 0) updateUnitPrice(item.id, price);
            }}
            onBlur={() => {
              const price = parseFloat(priceText);
              if (Number.isNaN(price) || price < 0) setPriceText(String(Number(item.valuni) || 0));
              else updateUnitPrice(item.id, price);
            }}
            className={`h-8 w-24 rounded-lg border px-2 text-xs font-bold tabular-nums text-text-primary focus:border-primary focus:bg-surface focus:outline-none xl:w-20 ${
              precioModificado
                ? "border-amber-400 bg-amber-500/10"
                : "border-border bg-surface-alt"
            }`}
            title={
              precioModificado
                ? `Precio cambiado a mano (catálogo: ${formatMoneyFull(precioCatalogo)})`
                : "Ajustar precio unitario manual"
            }
            aria-label={`Precio unitario de ${item.product.name}`}
          />
        </div>
        {precioModificado && (
          <button
            type="button"
            onClick={() => {
              setPriceText(String(precioCatalogo));
              updateUnitPrice(item.id, precioCatalogo);
            }}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-800 transition-colors hover:bg-amber-500/30"
            title={`Restaurar precio de catálogo (${formatMoneyFull(precioCatalogo)})`}
            aria-label={`Restaurar precio de catálogo de ${item.product.name} (${formatMoneyFull(precioCatalogo)})`}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} className="h-4 w-4" aria-hidden="true">
              <path d="M3 12a9 9 0 1 0 3-6.7" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M3 4v5h5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
      </div>

      {/* Móvil: descuento y cantidad comparten una fila a todo el ancho. En xl el
          envoltorio desaparece (contents) y cada uno toma su columna. */}
      <div className="col-span-2 row-start-3 flex flex-wrap items-center justify-between gap-2 xl:contents">
        <label className="flex items-center gap-2 xl:col-start-3 xl:row-start-1">
          <span className="text-[10px] font-medium text-text-muted xl:hidden">Desc.</span>
          <select
            id={`discount-${item.id}`}
            value={item.discountPct}
            onChange={(e) => updateDiscount(item.id, Number(e.target.value))}
            className="h-8 min-w-0 rounded-lg border border-border bg-surface-alt px-1.5 text-xs font-bold text-text-secondary focus:border-primary focus:outline-none"
            title="Aplicar descuento a esta línea"
          >
            <option value={0}>0%</option>
            <option value={5}>5%</option>
            <option value={10}>10%</option>
            <option value={15}>15%</option>
            <option value={20}>20%</option>
          </select>
        </label>

        <div className="flex items-center gap-2 xl:col-start-4 xl:row-start-1">
          <span className="text-[10px] font-medium text-text-muted xl:hidden">Cant.</span>
          <div className="flex items-center rounded-lg border border-border bg-surface-alt p-0.5">
            <button
              type="button"
              onClick={() => {
                const next = Math.max(1, item.candet - 1);
                setQtyText(String(next));
                updateQuantity(item.id, next);
              }}
              className="flex h-7 w-7 items-center justify-center rounded-md font-bold text-text-secondary transition-all hover:bg-surface hover:text-text-primary active:scale-95"
              aria-label="Disminuir cantidad"
            >
              -
            </button>
            <input
              type="number"
              step="any"
              min="0.001"
              value={qtyText}
              onChange={(e) => {
                const text = e.target.value;
                setQtyText(text);
                const value = parseFloat(text);
                if (!Number.isNaN(value) && value > 0) updateQuantity(item.id, value);
              }}
              onBlur={() => {
                const value = parseFloat(qtyText);
                if (Number.isNaN(value) || value <= 0) {
                  const fallback = item.candet > 0 ? item.candet : 1;
                  setQtyText(String(fallback));
                  updateQuantity(item.id, fallback);
                } else updateQuantity(item.id, value);
              }}
              className="h-7 w-10 bg-transparent text-center text-xs font-black tabular-nums text-text-primary [appearance:textfield] focus:outline-none [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              aria-label={`Cantidad en ${unidad}`}
            />
            <button
              type="button"
              onClick={() => {
                const next = item.candet + 1;
                setQtyText(String(next));
                updateQuantity(item.id, next);
              }}
              className="flex h-7 w-7 items-center justify-center rounded-md font-bold text-text-secondary transition-all hover:bg-surface hover:text-text-primary active:scale-95"
              aria-label="Aumentar cantidad"
            >
              +
            </button>
          </div>
          <span
            className="max-w-16 truncate text-xs font-bold uppercase text-text-secondary xl:w-16"
            title={`Unidad de medida: ${unidad}`}
          >
            {unidad}
          </span>
        </div>
      </div>

      <div className="col-start-2 row-start-2 whitespace-nowrap text-right xl:col-start-5 xl:row-start-1">
        <span className="mr-1 text-[10px] font-medium text-text-muted xl:hidden">Total</span>
        <span className="text-sm font-black tabular-nums text-primary">
          {formatMoneyFull(item.totdet)}
        </span>
      </div>
    </div>
  );
}

export function CartItemList({ onOpenSearch }: CartItemListProps): JSX.Element {
  const cart = usePOSStore((s) => s.cart);
  const clearCart = usePOSStore((s) => s.clearCart);

  if (cart.length === 0) {
    return (
      <div className="flex h-full min-h-[320px] flex-col items-center justify-center rounded-2xl border-2 border-dashed border-border bg-surface p-8 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/10 text-primary mb-4 shadow-inner">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-8 w-8">
            <path d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.293 2.293c-.63.63-.184 1.707.707 1.707H17m0 0a2 2 0 100 4 2 2 0 000-4zm-8 2a2 2 0 11-4 0 2 2 0 014 0z" />
          </svg>
        </div>
        <h3 className="text-lg font-bold text-text-primary">El carrito está vacío</h3>
        <p className="mt-1 text-sm text-text-muted max-w-sm">
          Escanea el código de barras o escribe en «Agregar producto» para buscar por nombre o referencia.
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={onOpenSearch}
            className="flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-primary-fg shadow-sm hover:bg-primary-dark active:scale-95 transition-all"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-4 w-4">
              <circle cx="11" cy="11" r="8" />
              <path d="M21 21l-4.35-4.35" strokeLinecap="round" />
            </svg>
            Ver catálogo [F7]
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {/* Barra superior de lista */}
      <div className="flex items-center justify-between px-1">
        <span className="text-xs font-bold uppercase tracking-wider text-text-muted">
          Detalle de Líneas ({cart.length})
        </span>
        <button
          type="button"
          onClick={() => {
            if (window.confirm("¿Seguro que deseas vaciar el carrito actual?")) {
              clearCart();
            }
          }}
          className="text-xs font-semibold text-rose-600 hover:text-rose-700 hover:underline"
        >
          Vaciar todo
        </button>
      </div>

      <div
        className={`sticky top-0 z-10 hidden items-center gap-3 rounded-lg bg-surface-alt px-3 py-2 text-[10px] font-bold uppercase tracking-wide text-text-muted xl:grid ${COLUMNAS_XL}`}
      >
        <span>Producto</span>
        <span>Unitario</span>
        <span>Desc.</span>
        <span>Cantidad / Unidad</span>
        <span className="text-right">Total</span>
        <span className="sr-only">Acciones</span>
      </div>

      {/* Lista compacta: una línea por producto en pantallas anchas. */}
      <div className="space-y-1.5">
        {cart.map((item: CartItem) => (
          <CartItemRow key={item.id} item={item} />
        ))}
      </div>
    </div>
  );
}
