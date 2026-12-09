import { beforeEach, describe, expect, it, vi } from "vitest";

// El cliente HTTP se mockea entero: estos tests ejercitan el branch de
// submitSale/flush, no la red real.
const { apiFetchMock } = vi.hoisted(() => ({ apiFetchMock: vi.fn() }));

vi.mock("@/lib/api/client", () => ({
  apiFetch: apiFetchMock,
  apiFetchJson: vi.fn(),
}));

import { getPendingSales, flushPendingSales, submitSale } from "./pos";
import type { SalePayload } from "@/lib/pos/types";

function makeSale(tenant: string, id = "sale-1"): SalePayload {
  return {
    id,
    documentType: "POS_TICKET",
    documentNumber: "",
    customer: { id: "cf", name: "Consumidor Final", nit: "222222222222" },
    items: [],
    totals: {
      subtotal: 1000,
      totalDiscount: 0,
      netSubtotal: 1000,
      totalVat: 0,
      totalIpo: 0,
      total: 1000,
      itemCount: 1,
      lineCount: 1,
    },
    payments: [{ id: "p1", method: "EFECTIVO", amount: 1000 }],
    cashReceived: 1000,
    changeGiven: 0,
    cashier: "cajero",
    tenant,
    createdAt: "2026-01-01T00:00:00.000Z",
    status: "COMPLETED",
  };
}

function jsonResponse(status: number, body: unknown): Response {
  const ok = status >= 200 && status < 300;
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

beforeEach(() => {
  apiFetchMock.mockReset();
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    value: true,
  });
});

describe("submitSale · ramas de éxito/negocio/offline", () => {
  it("201 exitoso adjunta la identidad real del ERP y NO encola", async () => {
    apiFetchMock.mockResolvedValue(
      jsonResponse(201, {
        success: true,
        prefven: "FVP",
        numfven: "7",
        codcaj: "C1",
        totals: { subfven: 1000, totdct: 0, totiva: 0, totipo: 0, totfven: 1000 },
      }),
    );

    const result = await submitSale(makeSale("tenant-201"));

    expect(result.success).toBe(true);
    expect(result.offline).toBe(false);
    expect(result.sale.provisional).toBe(false);
    expect(result.sale.documentNumber).toBe("FVP 0007");
    expect(result.sale.codcaj).toBe("C1");
    expect(result.sale.serverTotals?.totfven).toBe(1000);
    // Una venta aceptada nunca queda en la cola offline.
    expect(await getPendingSales("tenant-201")).toHaveLength(0);
  });

  it.each([401, 403, 409, 422])(
    "%i es error de negocio: success=false, sin encolar y sin tirilla",
    async (status) => {
      apiFetchMock.mockResolvedValue(
        jsonResponse(status, { detail: { message: "error de negocio" } }),
      );

      const tenant = `tenant-${status}`;
      const result = await submitSale(makeSale(tenant));

      expect(result.success).toBe(false);
      expect(result.offline).toBe(false);
      expect(result.error).toContain("error de negocio");
      // 4xx: jamás se encola (no hay número provisional ni reintento).
      expect(await getPendingSales(tenant)).toHaveLength(0);
    },
  );

  it("500 se encola como provisional (PENDING_SYNC)", async () => {
    apiFetchMock.mockResolvedValue(jsonResponse(500, { detail: "boom" }));

    const result = await submitSale(makeSale("tenant-500"));

    expect(result.success).toBe(true);
    expect(result.offline).toBe(true);
    expect(result.sale.provisional).toBe(true);
    expect(result.sale.documentNumber).toBe("");

    const pending = await getPendingSales("tenant-500");
    expect(pending).toHaveLength(1);
    expect(pending[0]?.status).toBe("PENDING_SYNC");
  });

  it("una falla de red se encola como provisional", async () => {
    apiFetchMock.mockRejectedValue(new Error("offline"));

    const result = await submitSale(makeSale("tenant-net"));

    expect(result.success).toBe(true);
    expect(result.offline).toBe(true);
    expect(await getPendingSales("tenant-net")).toHaveLength(1);
  });
});

describe("flushPendingSales · aislamiento por tenant", () => {
  it("solo vacía la cola del tenant actual y conserva el X-Tenant de cada venta", async () => {
    // Sembrar colas offline de dos tenants distintos.
    apiFetchMock.mockRejectedValue(new Error("offline"));
    await submitSale(makeSale("tenantA", "a1"));
    await submitSale(makeSale("tenantA", "a2"));
    await submitSale(makeSale("tenantB", "b1"));

    expect(await getPendingSales("tenantA")).toHaveLength(2);
    expect(await getPendingSales("tenantB")).toHaveLength(1);

    // El flush de A ahora sí responde OK.
    apiFetchMock.mockReset();
    apiFetchMock.mockResolvedValue(
      jsonResponse(201, {
        success: true,
        prefven: "FVP",
        numfven: "9",
        totals: { totfven: 1000 },
      }),
    );

    const result = await flushPendingSales("tenantA");

    expect(result.synced).toBe(2);
    expect(result.failed).toBe(0);
    expect(await getPendingSales("tenantA")).toHaveLength(0);
    // La cola de B queda intacta.
    expect(await getPendingSales("tenantB")).toHaveLength(1);

    // Cada request viajó con el X-Tenant de SU venta (nunca el del store).
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
    const tenantsSent = apiFetchMock.mock.calls.map((call) => {
      const init = call[1] as RequestInit;
      return (init.headers as Record<string, string>)["X-Tenant"];
    });
    expect(tenantsSent).toEqual(["tenantA", "tenantA"]);
  });
});
