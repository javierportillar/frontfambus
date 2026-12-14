import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiFetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const searchPOSProducts = vi.fn();
const idb = new Map<string, unknown>();

vi.mock("@/lib/api/client", () => ({
  apiFetch: (url: string, init?: RequestInit) => apiFetch(url, init),
}));
vi.mock("@/lib/api/pos", () => ({
  searchPOSProducts: (...args: unknown[]) => searchPOSProducts(...args),
}));
vi.mock("idb-keyval", () => ({
  get: async (k: string) => idb.get(k),
  set: async (k: string, v: unknown) => {
    idb.set(k, v);
  },
}));

import {
  REFRESCO_CATALOGO_MS,
  buscarEnCatalogo,
  confirmarConServidor,
  productoEnCatalogo,
  reiniciarCatalogoParaPruebas,
  resolverEntrada,
  sincronizarCatalogo,
} from "./catalogo";
import { avisarCambioDeCatalogo } from "./catalogoAviso";
import { usePOSStore } from "./store";

const COLUMNAS = ["sku", "name", "barcode", "price", "stock", "tax_rate", "category"];
const FILAS = [
  ["A02", "ACEITE 2T", "G01", 8000, 2, 19, "LUB"],
  ["B03", "JABÓN AZUL", "B03", 5000, 0, 19, "ASEO"],
  ["G01", "GEIKO 20W50", "7700001", 12900, 4, 19, "LUB"],
];

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function catalogo(filas: unknown[][] = FILAS, fuente = "mysql"): Response {
  return json(200, { fuente, total: filas.length, columnas: COLUMNAS, filas });
}

function rutas(responder: (url: string) => Response): void {
  apiFetch.mockImplementation(async (url) => responder(url));
}

const llamadasA = (ruta: string): number =>
  apiFetch.mock.calls.filter(([url]) => url.startsWith(ruta)).length;

describe("catálogo del POS en el navegador", () => {
  beforeEach(() => {
    reiniciarCatalogoParaPruebas();
    apiFetch.mockReset();
    searchPOSProducts.mockReset();
    idb.clear();
    // Node 25 deja localStorage sin definir en vitest.
    globalThis.localStorage?.clear?.();
    usePOSStore.getState().setTenant("motoshop");
    usePOSStore.getState().clearCart();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("baja el catálogo una vez y encuentra por código de barras o interno, sin red", async () => {
    rutas(() => catalogo());
    await sincronizarCatalogo("motoshop");

    expect(productoEnCatalogo("motoshop", "7700001")?.sku).toBe("G01");
    expect(productoEnCatalogo("motoshop", " g01 ")?.name).toBe("GEIKO 20W50");
    // "G01" también es el código de barras de ACEITE 2T: gana el código interno.
    expect(productoEnCatalogo("motoshop", "G01")?.sku).toBe("G01");
    expect(productoEnCatalogo("masvital", "7700001")).toBeNull();
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch.mock.calls[0]?.[1]?.headers).toMatchObject({ "X-Tenant": "motoshop" });

    // Dentro del plazo no vuelve a bajarlo.
    await sincronizarCatalogo("motoshop");
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it("la pistola agrega desde la copia sin ir a la PC", async () => {
    rutas(() => catalogo());
    await sincronizarCatalogo("motoshop");
    apiFetch.mockClear();

    const r = await resolverEntrada("motoshop", "7700001");

    expect(r).toMatchObject({ tipo: "producto", producto: { sku: "G01", price: 12900 } });
    // Copia recién bajada: no hace falta confirmar el precio.
    expect(apiFetch).not.toHaveBeenCalled();
    expect(searchPOSProducts).not.toHaveBeenCalled();
  });

  it("busca en la copia por palabras en cualquier orden y sin tildes", async () => {
    expect(buscarEnCatalogo("motoshop", "geiko")).toBeNull();
    rutas(() => catalogo());
    await sincronizarCatalogo("motoshop");

    expect(buscarEnCatalogo("motoshop", "azul jabon")?.map((p) => p.sku)).toEqual(["B03"]);
    expect(buscarEnCatalogo("motoshop", "")?.length).toBe(3);
    // El código exacto va primero aunque otro lo contenga.
    expect(buscarEnCatalogo("motoshop", "g01")?.map((p) => p.sku)).toEqual(["G01", "A02"]);
  });

  it("un código que la copia no tiene se pregunta exacto a la PC y recarga el catálogo", async () => {
    rutas((url) =>
      url.startsWith("/api/pos/products/by-code")
        ? json(200, {
            producto: { sku: "N09", name: "NUEVO", barcode: "999", price: "4500.0", stock: "1" },
          })
        : catalogo(),
    );
    await sincronizarCatalogo("motoshop");

    const r = await resolverEntrada("motoshop", "999");

    expect(r).toMatchObject({ tipo: "producto", producto: { sku: "N09", price: 4500 } });
    expect(apiFetch.mock.calls[1]?.[0]).toBe("/api/pos/products/by-code?code=999");
    expect(productoEnCatalogo("motoshop", "999")?.sku).toBe("N09");
    await vi.waitFor(() => expect(llamadasA("/api/pos/products/catalog")).toBe(2));
  });

  it("un código inexistente no abre productos de muestra", async () => {
    rutas((url) =>
      url.startsWith("/api/pos/products/by-code") ? json(200, { producto: null }) : catalogo(),
    );
    await sincronizarCatalogo("motoshop");

    expect(await resolverEntrada("motoshop", "000", { soloCodigo: true })).toEqual({
      tipo: "ninguno",
    });
    expect(searchPOSProducts).not.toHaveBeenCalled();
  });

  it("con la PC en el backend anterior (404) usa la búsqueda de siempre una sola vez", async () => {
    rutas(() => json(404, { detail: "Not Found" }));
    searchPOSProducts.mockResolvedValue([
      { sku: "G01", name: "GEIKO 20W50", barcode: "7700001", price: "12900.0" },
    ]);
    await sincronizarCatalogo("motoshop");
    expect(productoEnCatalogo("motoshop", "7700001")).toBeNull();

    const r = await resolverEntrada("motoshop", "7700001");

    expect(r).toMatchObject({ tipo: "producto", producto: { sku: "G01" } });
    expect(searchPOSProducts).toHaveBeenCalledTimes(1);

    // La ruta faltante no se vuelve a pedir en cada lectura.
    apiFetch.mockClear();
    await resolverEntrada("motoshop", "7700001");
    expect(llamadasA("/api/pos/products/by-code")).toBe(0);
  });

  it("si el precio cambió en SgHermes corrige la línea, salvo que el cajero lo haya cambiado", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-14T10:00:00"));
    let precioEnSgHermes = 12900;
    rutas((url) =>
      url.startsWith("/api/pos/products/by-code")
        ? json(200, {
            producto: { sku: "G01", name: "GEIKO 20W50", barcode: "7700001", price: precioEnSgHermes },
          })
        : catalogo(FILAS.map((f) => (f[0] === "G01" ? [...f.slice(0, 3), precioEnSgHermes, ...f.slice(4)] : f))),
    );
    await sincronizarCatalogo("motoshop");
    vi.setSystemTime(new Date("2026-12-14T10:02:00"));
    precioEnSgHermes = 13500;

    const geiko = productoEnCatalogo("motoshop", "7700001")!;
    const pos = usePOSStore.getState();
    pos.addItem(geiko, 1);
    pos.addItem(geiko, 1, "new");
    const [primera, segunda] = usePOSStore.getState().cart;
    pos.updateUnitPrice(segunda!.id, 11000);

    confirmarConServidor("motoshop", geiko);

    await vi.waitFor(() => expect(usePOSStore.getState().cart[0]?.valuni).toBe(13500));
    const [corregida, editada] = usePOSStore.getState().cart;
    expect(corregida?.id).toBe(primera?.id);
    expect(corregida?.product.price).toBe(13500);
    expect(editada?.valuni).toBe(11000);
    expect(productoEnCatalogo("motoshop", "7700001")?.price).toBe(13500);
    // Y vuelve a bajar el catálogo: otros precios pudieron cambiar también.
    await vi.waitFor(() => expect(llamadasA("/api/pos/products/catalog")).toBe(2));
  });

  it("al recargar la página usa la copia guardada aunque la red no responda", async () => {
    rutas(() => catalogo());
    await sincronizarCatalogo("motoshop");

    reiniciarCatalogoParaPruebas();
    apiFetch.mockReset();
    apiFetch.mockRejectedValue(new TypeError("Failed to fetch"));
    await sincronizarCatalogo("motoshop");

    expect(productoEnCatalogo("motoshop", "7700001")?.sku).toBe("G01");
  });

  it("se vuelve a bajar al vencer el plazo o cuando Maestros avisa un producto nuevo", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-14T10:00:00"));
    rutas(() => catalogo());
    await sincronizarCatalogo("motoshop");

    vi.setSystemTime(new Date("2026-12-14T10:00:30"));
    avisarCambioDeCatalogo();
    await sincronizarCatalogo("motoshop");
    expect(llamadasA("/api/pos/products/catalog")).toBe(2);

    vi.setSystemTime(Date.now() + REFRESCO_CATALOGO_MS);
    await sincronizarCatalogo("motoshop");
    expect(llamadasA("/api/pos/products/catalog")).toBe(3);
  });
});
