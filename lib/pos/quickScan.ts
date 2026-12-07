import type { POSProduct } from "@/lib/pos/types";

/**
 * Resuelve qué producto debe agregarse al carrito al presionar `Enter` en el
 * buscador del POS (tanto por pistola de código/QR como por teclado manual).
 *
 * Prioridad:
 * 1. Coincidencia exacta (insensible a mayúsculas) por `barcode` o `sku`.
 * 2. Si no hay coincidencia exacta y quedó exactamente **un** producto visible
 *    en pantalla, se agrega ese producto sin obligar a usar el mouse.
 */
export function resolverProductoParaEnter(
  consulta: string,
  candidatos: readonly POSProduct[],
): POSProduct | null {
  const clean = consulta.trim().toLowerCase();
  if (!clean || candidatos.length === 0) return null;

  const exacto = candidatos.find((p) => {
    const sku = p.sku.trim().toLowerCase();
    const barcode = p.barcode?.trim().toLowerCase();
    return sku === clean || (Boolean(barcode) && barcode === clean);
  });
  if (exacto) return exacto;

  if (candidatos.length === 1) {
    return candidatos[0] ?? null;
  }

  return null;
}
