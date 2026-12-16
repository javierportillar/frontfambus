import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  consultarVentasPOS,
  discardPendingSale,
  getPendingSales,
  listarVentasPOS,
  submitSale,
  syncPendingSale,
  ventaPosToSalePayload,
} from "@/lib/api/pos";
import { apiFetch } from "@/lib/api/client";
import type { SalePayload } from "@/lib/pos/types";

vi.mock("@/lib/api/client", () => ({ apiFetch: vi.fn(), apiFetchJson: vi.fn() }));
vi.mock("idb-keyval", () => ({
  get: vi.fn(async () => undefined),
  set: vi.fn(async () => undefined),
  del: vi.fn(async () => undefined),
  keys: vi.fn(async () => []),
}));

const VENTA = {
  id: "3f1b9a86-2c1e-4f0e-9a4c-8c1f0f2a9b11",
  tenant: "masvital",
  documentNumber: "",
  documentType: "FACTURA_VENTA",
  customer: { id: "222222222222", nit: "222222222222", name: "Consumidor Final" },
  items: [
    {
      id: "l1",
      product: { sku: "SOFIA0015", name: "CHICHARRON", price: 6700, unit: "UND" },
      quantity: 1,
      unitPrice: 6700,
      discount: 0,
      total: 6700,
    },
  ],
  payments: [{ method: "EFECTIVO", amount: 6700 }],
  totals: { subtotal: 6700, discount: 0, tax: 0, total: 6700 },
  cashier: "javier",
  status: "COMPLETED",
  offline: false,
  createdAt: "2026-10-27T21:00:00.000Z",
} as unknown as SalePayload;

function respuesta(status: number, cuerpo: unknown): Response {
  const texto = JSON.stringify(cuerpo);
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => JSON.parse(texto),
    text: async () => texto,
  } as unknown as Response;
}

beforeEach(() => {
  vi.mocked(apiFetch).mockReset();
  Object.defineProperty(globalThis.navigator, "onLine", {
    configurable: true,
    value: true,
  });
});

describe("submitSale · rechazo del servidor", () => {
  it("un 422 se muestra como error y NO se encola", async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      respuesta(422, {
        detail: {
          message: "Datos no válidos",
          fields: { nitter: "El tercero no existe" },
        },
      }),
    );

    const result = await submitSale(VENTA);

    expect(result.success).toBe(false);
    expect(result.offline).toBe(false);
    expect(result.error).toContain("El tercero no existe");
    expect(result.sale.status).toBe("PENDING_SYNC");
  });

  it("un 503 del ERP se encola para reintentar (no es culpa de la venta)", async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      respuesta(503, {
        detail: { message: "El ERP no pudo guardar", code: "erp_save_failed" },
      }),
    );

    const result = await submitSale(VENTA);

    expect(result.success).toBe(true);
    expect(result.offline).toBe(true);
  });

  it("una caída de red se encola", async () => {
    vi.mocked(apiFetch).mockRejectedValue(new Error("sin red"));

    const result = await submitSale(VENTA);

    expect(result.success).toBe(true);
    expect(result.offline).toBe(true);
  });

  it("un 201 registra la venta como completada", async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      respuesta(201, { success: true, numfven: 1, prefven: "POS" }),
    );

    const result = await submitSale(VENTA);

    expect(result.success).toBe(true);
    expect(result.offline).toBe(false);
    expect(result.sale.status).toBe("COMPLETED");
  });

  it("manda la clave de idempotencia con el nombre que el proxy reenvía", async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      respuesta(201, { success: true, numfven: 1, prefven: "POS" }),
    );

    await submitSale(VENTA);

    const [, init] = vi.mocked(apiFetch).mock.calls[0] ?? [];
    const headers = new Headers((init as RequestInit)?.headers as HeadersInit);
    // `X-Idempotency-Key` NO es lo mismo que `Idempotency-Key`: el proxy sólo
    // reenvía el segundo, y sin clave un reintento duplica la venta.
    expect(headers.get("Idempotency-Key")).toBe(VENTA.id);
    expect(headers.get("X-Idempotency-Key")).toBeNull();
  });

  it("pega al proxy same-origin, no directo al backend", async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      respuesta(201, { success: true, numfven: 1, prefven: "POS" }),
    );

    await submitSale(VENTA);

    expect(apiFetch).toHaveBeenCalledWith(
      "/api/pos/sales",
      expect.objectContaining({ method: "POST" }),
    );
  });
});

describe("submitSale · cajero de la factura", () => {
  const CON_CAJERO = {
    ...VENTA,
    cashier: "PAOLA ANDREA OTEGA E",
    cajero_nit: "59678982",
    cajeroSesion: "JAVIER PORTILLA ROSERO",
  } as SalePayload;

  it("manda el NIT del cajero elegido en el cuerpo de la venta", async () => {
    vi.mocked(apiFetch).mockResolvedValue(respuesta(201, { success: true, numfven: 1, prefven: "FVP" }));

    await submitSale(CON_CAJERO);

    const [, init] = vi.mocked(apiFetch).mock.calls[0] ?? [];
    const cuerpo = JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>;
    expect(cuerpo.cajero_nit).toBe("59678982");
  });

  it("la tirilla imprime el cajero que quedó en la factura", async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      respuesta(201, {
        success: true,
        numfven: 1,
        prefven: "FVP",
        cajero: { nit: "59678982", nombre: "PAOLA ANDREA OTEGA", elegido: true },
      }),
    );

    const result = await submitSale(CON_CAJERO);

    expect(result.sale.cashier).toBe("PAOLA ANDREA OTEGA");
  });

  it("una PC con el backend anterior factura con el usuario: la tirilla también", async () => {
    vi.mocked(apiFetch).mockResolvedValue(respuesta(201, { success: true, numfven: 1, prefven: "FVP" }));

    const result = await submitSale(CON_CAJERO);

    expect(result.sale.cashier).toBe("JAVIER PORTILLA ROSERO");
  });

  it("sin cajero elegido el nombre de la venta no cambia", async () => {
    vi.mocked(apiFetch).mockResolvedValue(respuesta(201, { success: true, numfven: 1, prefven: "FVP" }));

    const result = await submitSale(VENTA);

    expect(result.sale.cashier).toBe("javier");
  });
});

describe("cola de pendientes · acciones por venta", () => {
  /** Deja una venta en la cola como lo haría un POST fallido. */
  async function encolar(): Promise<void> {
    vi.mocked(apiFetch).mockResolvedValueOnce(
      respuesta(503, { detail: { message: "nodo caído", retryable: true } }),
    );
    await submitSale(VENTA);
  }

  it("envía una sola y la quita de la cola", async () => {
    await encolar();
    vi.mocked(apiFetch).mockResolvedValue(
      respuesta(201, { success: true, numfven: 1, prefven: "POS" }),
    );

    const resultado = await syncPendingSale(VENTA.id);

    expect(resultado.ok).toBe(true);
    expect(await getPendingSales()).toEqual([]);
  });

  it("si el servidor la rechaza, la deja con el motivo", async () => {
    await encolar();
    vi.mocked(apiFetch).mockResolvedValue(
      respuesta(422, { detail: { message: "El tercero no existe" } }),
    );

    const resultado = await syncPendingSale(VENTA.id);

    expect(resultado.ok).toBe(false);
    expect(resultado.error).toContain("El tercero no existe");
    const cola = await getPendingSales();
    expect(cola).toHaveLength(1);
    expect(cola[0]?.syncError).toContain("El tercero no existe");
  });

  it("descartar la quita sin llamar al backend", async () => {
    await encolar();
    vi.mocked(apiFetch).mockClear();

    await discardPendingSale(VENTA.id);

    expect(apiFetch).not.toHaveBeenCalled();
    expect(await getPendingSales()).toEqual([]);
  });

  it("reconstruye un SalePayload imprimible desde VentaPOS", () => {
    const payload = ventaPosToSalePayload(
      {
        numfven: "4805",
        codclase: "FVP",
        prefijo: "FVP",
        documento: "FVP-4805",
        fecha: "2026-12-10",
        hora: "10:35:00",
        cliente: "Consumidor Final",
        nitter: "222222222",
        vendedor: "admin",
        caja: "C1",
        formapago: "F07",
        total: "9800",
        estado: "A",
        cajero: "admin",
        anulada: false,
        lineas: [
          {
            numite: 1,
            codprod: "OLAM041",
            nomdet: "GRANOLA TRADICIONAL",
            candet: "1",
            valuni: "9800",
            totdet: "9800",
            codbod: "B1",
            codmed: "UND",
          },
        ],
        pagos: [{ codpag: "F07", valpag: "9800", estado: "A" }],
      },
      "masvital",
    );

    expect(payload.numfven).toBe("4805");
    expect(payload.prefven).toBe("FVP");
    expect(payload.codcaj).toBe("C1");
    expect(payload.provisional).toBe(false);
    expect(payload.payments[0]?.method).toBe("TRANSFERENCIA");
    expect(payload.serverTotals?.totfven).toBe(9800);
    expect(payload.tenant).toBe("masvital");
  });
});

describe("consultarVentasPOS · respaldo de la nube", () => {
  it("con la PC en vivo devuelve las ventas sin respaldo", async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      respuesta(200, { fecha: "2026-12-12", ventas: [{ numfven: "1" }], fuente: "en_vivo" }),
    );

    const listado = await consultarVentasPOS("2026-12-12");

    expect(listado.fuente).toBe("en_vivo");
    expect(listado.respaldo).toBeNull();
    // Sin `limit`: el tope lo pone el backend (300 por día), y así una PC que
    // aún no bajó el backend nuevo (tope 200) no rechaza la consulta.
    const [url] = vi.mocked(apiFetch).mock.calls[0] ?? [];
    expect(String(url)).toBe("/api/pos/sales?fecha=2026-12-12");
    expect(listado.ventas).toHaveLength(1);
  });

  it("con la PC apagada marca el listado como respaldo", async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      respuesta(200, {
        fecha: "2026-12-12",
        ventas: [{ numfven: "4859" }, { numfven: "4858" }],
        fuente: "respaldo",
        respaldo: { motivo: "sin_pc", ultima_factura: "2026-12-12T19:35", total_facturas: 2 },
      }),
    );

    const listado = await consultarVentasPOS("2026-12-12");

    expect(listado.fuente).toBe("respaldo");
    expect(listado.respaldo).toEqual({
      motivo: "sin_pc",
      ultima_factura: "2026-12-12T19:35",
      total_facturas: 2,
    });
    expect(await listarVentasPOS("2026-12-12")).toHaveLength(2);
  });

  it("muestra el mensaje del backend, no el JSON crudo", async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      respuesta(503, {
        detail: { code: "respaldo_no_disponible", message: "La PC del negocio no responde." },
      }),
    );

    await expect(consultarVentasPOS("2026-12-12")).rejects.toThrow(
      "No se pudieron leer las ventas: La PC del negocio no responde.",
    );
  });
});
