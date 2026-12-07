import { describe, expect, it } from "vitest";
import { resolverProductoParaEnter } from "./quickScan";
import type { POSProduct } from "./types";

const PRODUCTOS: POSProduct[] = [
  {
    sku: "ACE-001",
    name: "Aceite Motul 10W40",
    price: 42000,
    barcode: "7701234560011",
    stock: 5,
  },
  {
    sku: "ACE-002",
    name: "Aceite Motul 20W50",
    price: 45000,
    barcode: "7701234560028",
    stock: 3,
  },
];

describe("resolverProductoParaEnter", () => {
  it("prioriza coincidencia exacta por codigo de barras aunque haya varios resultados", () => {
    const match = resolverProductoParaEnter("7701234560028", PRODUCTOS);
    expect(match?.sku).toBe("ACE-002");
  });

  it("prioriza coincidencia exacta por SKU sin importar mayusculas", () => {
    const match = resolverProductoParaEnter("  ace-001 ", PRODUCTOS);
    expect(match?.sku).toBe("ACE-001");
  });

  it("cuando queda exactamente un producto filtrado lo selecciona al dar Enter", () => {
    const match = resolverProductoParaEnter("motul 20w50", [PRODUCTOS[1]!]);
    expect(match?.sku).toBe("ACE-002");
  });

  it("si hay multiples resultados ambiguos sin match exacto no agrega a ciegas", () => {
    const match = resolverProductoParaEnter("motul", PRODUCTOS);
    expect(match).toBeNull();
  });
});
