import { beforeEach, describe, expect, it, vi } from "vitest";
import { discardPendingSale, getPendingSales, submitSale } from "@/lib/api/pos";
import { apiFetch } from "@/lib/api/client";
import {
  avisoDeRegistradas,
  compartirPendientes,
  enviarPendiente,
  listarPendientes,
  quitarYaRegistradas,
} from "@/lib/pos/ventasPendientes";
import type { SalePayload } from "@/lib/pos/types";

vi.mock("@/lib/api/client", () => ({ apiFetch: vi.fn(), apiFetchJson: vi.fn() }));

// Node 26 trae su propio `localStorage` y deja sin él a jsdom.
const guardado = new Map<string, string>();
Object.defineProperty(window, "localStorage", {
  configurable: true,
  value: {
    getItem: (llave: string) => guardado.get(llave) ?? null,
    setItem: (llave: string, valor: string) => void guardado.set(llave, valor),
  },
});

function venta(id: string, tenant = "masvital"): SalePayload {
  return {
    id,
    tenant,
    documentNumber: "",
    documentType: "POS_TICKET",
    customer: { id: "CF", nit: "222222222", name: "Consumidor Final" },
    items: [{ id: "l1", product: { sku: "P1", name: "GHEE" }, candet: 1, totdet: 13600 }],
    payments: [{ id: "p1", method: "EFECTIVO", amount: 13600 }],
    totals: { total: 13600 },
    cashier: "Karo",
    createdAt: "2026-12-21T21:57:12.000Z",
  } as unknown as SalePayload;
}

function respuesta(status: number, cuerpo: unknown): Response {
  return new Response(JSON.stringify(cuerpo), { status });
}

/** Deja la venta pendiente como lo hace la caja con la PC caída. */
async function encolar(v: SalePayload): Promise<void> {
  vi.mocked(apiFetch).mockResolvedValueOnce(respuesta(503, {}));
  await submitSale(v);
  vi.mocked(apiFetch).mockClear();
}

const cuerpoDe = (llamada: number): unknown =>
  JSON.parse(String(vi.mocked(apiFetch).mock.calls[llamada]?.[1]?.body));

beforeEach(async () => {
  vi.mocked(apiFetch).mockReset();
  guardado.clear();
  for (const v of await getPendingSales()) await discardPendingSale(v.id);
  Object.defineProperty(globalThis.navigator, "onLine", { configurable: true, value: true });
});

describe("la caja comparte sus ventas pendientes", () => {
  it("sin pendientes no usa la red", async () => {
    await compartirPendientes("masvital");
    expect(await quitarYaRegistradas("masvital")).toEqual([]);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it("manda cada una una sola vez y retira las que ya no tiene", async () => {
    await encolar(venta("a"));
    await encolar(venta("de-motoshop", "motoshop"));
    vi.mocked(apiFetch).mockImplementation(async () => respuesta(200, {}));

    await compartirPendientes("masvital");
    await compartirPendientes("masvital");
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(cuerpoDe(0)).toMatchObject({ ventas: [{ id: "a" }], retiradas: [] });

    await discardPendingSale("a");
    await compartirPendientes("masvital");
    expect(cuerpoDe(1)).toEqual({ ventas: [], retiradas: ["a"] });
  });

  it("si la nube falla, la vuelve a mandar", async () => {
    await encolar(venta("a"));
    vi.mocked(apiFetch).mockResolvedValueOnce(respuesta(503, {}));
    await expect(compartirPendientes("masvital")).rejects.toThrow();

    vi.mocked(apiFetch).mockResolvedValueOnce(respuesta(200, {}));
    await compartirPendientes("masvital");
    expect(cuerpoDe(1)).toMatchObject({ ventas: [{ id: "a" }] });
  });
});

describe("una venta que ya está en SgHermes no sigue como pendiente", () => {
  it("sale sola de la caja y deja la que de verdad falta", async () => {
    await encolar(venta("ya-entro"));
    await encolar(venta("falta"));
    vi.mocked(apiFetch).mockResolvedValue(
      respuesta(200, { registradas: { "ya-entro": "FVP5034" } }),
    );

    expect(await quitarYaRegistradas("masvital")).toEqual(["FVP5034"]);
    expect((await getPendingSales()).map((v) => v.id)).toEqual(["falta"]);
    expect(avisoDeRegistradas(["FVP5034"])).toContain("FVP5034");
  });

  it("si la PC no responde no quita ninguna", async () => {
    await encolar(venta("a"));
    vi.mocked(apiFetch).mockResolvedValue(respuesta(502, {}));

    await expect(quitarYaRegistradas("masvital")).rejects.toThrow();
    expect(await getPendingSales()).toHaveLength(1);
  });
});

describe("el admin ve y envía las de todas las cajas", () => {
  const copia = (id: string) => ({ venta_id: id, nombre_usuario: "Karo", venta: venta(id) });

  it("no le muestra las que ya son factura", async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce(respuesta(200, { ventas: [copia("a"), copia("b"), { raro: 1 }] }))
      .mockResolvedValueOnce(respuesta(200, { registradas: { a: "FVP5034" } }));

    const lista = await listarPendientes("masvital");

    expect(lista.ventas.map((v) => v.venta_id)).toEqual(["b"]);
    expect(lista.confirmadas).toBe(true);
  });

  it("con la PC caída las muestra y dice que no están confirmadas", async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce(respuesta(200, { ventas: [copia("a")] }))
      .mockResolvedValueOnce(respuesta(502, {}));

    const lista = await listarPendientes("masvital");

    expect(lista.ventas).toHaveLength(1);
    expect(lista.confirmadas).toBe(false);
  });

  it("al enviarla devuelve la factura, o el motivo del rechazo", async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(
      respuesta(201, { documentNumber: "FVP5172", cajero: { nombre: "Karo" } }),
    );
    expect(await enviarPendiente("masvital", "a")).toEqual({ documento: "FVP5172", cajero: "Karo" });

    vi.mocked(apiFetch).mockResolvedValueOnce(
      respuesta(422, { detail: { message: "Datos no válidos", fields: { x: "El producto no existe" } } }),
    );
    await expect(enviarPendiente("masvital", "a")).rejects.toThrow("El producto no existe");

    vi.mocked(apiFetch).mockResolvedValueOnce(new Response("<html>502</html>", { status: 502 }));
    await expect(enviarPendiente("masvital", "a")).rejects.toThrow("sigue pendiente");
  });
});
