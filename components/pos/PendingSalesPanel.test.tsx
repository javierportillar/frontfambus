import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { apiFetch } from "@/lib/api/client";
import { discardPendingSale, getPendingSales, submitSale } from "@/lib/api/pos";
import { PendingSalesPanel } from "@/components/pos/PendingSalesPanel";
import type { SalePayload } from "@/lib/pos/types";

vi.mock("@/lib/api/client", () => ({ apiFetch: vi.fn(), apiFetchJson: vi.fn() }));

const VENTA = {
  id: "venta-a",
  tenant: "masvital",
  documentType: "POS_TICKET",
  customer: { id: "CF", nit: "222222222", name: "Consumidor Final" },
  items: [{ id: "l1", product: { sku: "P1", name: "GHEE" }, candet: 1, totdet: 13600 }],
  payments: [{ id: "p1", method: "EFECTIVO", amount: 13600 }],
  totals: { total: 13600 },
  cashier: "Karo",
  createdAt: "2026-12-21T21:57:12.000Z",
} as unknown as SalePayload;

const respuesta = (status: number, cuerpo: unknown): Response =>
  new Response(JSON.stringify(cuerpo), { status });

/** Como la página de la caja: guarda el contador y pasa una función nueva cada vez. */
function Caja(): JSX.Element {
  const [cuantas, setCuantas] = useState(1);
  return (
    <>
      <output>{cuantas}</output>
      <PendingSalesPanel
        open
        tenant="masvital"
        onClose={() => undefined}
        onCountChange={(n) => setCuantas(n)}
      />
    </>
  );
}

/** Lo que contesta la PC: qué ventas ya son factura, y el guardado de una venta. */
function laPcResponde(estado: () => Response): void {
  vi.mocked(apiFetch).mockImplementation(async (ruta) =>
    ruta.endsWith("/estado") ? estado() : respuesta(201, { numfven: 5172, prefven: "FVP" }),
  );
}

beforeEach(async () => {
  vi.mocked(apiFetch).mockReset();
  for (const v of await getPendingSales()) await discardPendingSale(v.id);
  vi.mocked(apiFetch).mockResolvedValueOnce(respuesta(503, {}));
  await submitSale({ ...VENTA });
});

it("al enviar una, el aviso se queda en pantalla", async () => {
  laPcResponde(() => respuesta(200, { registradas: {} }));
  render(<Caja />);

  fireEvent.click(await screen.findByRole("button", { name: "Enviar esta" }));

  await screen.findByText("No hay ventas pendientes en este equipo.");
  await new Promise((listo) => setTimeout(listo, 50));
  expect(screen.queryByText("Venta registrada en el ERP.")).not.toBeNull();
});

it("quita la que ya estaba en SgHermes y dice con qué número", async () => {
  laPcResponde(() => respuesta(200, { registradas: { "venta-a": "FVP5034" } }));
  render(<Caja />);

  expect(await screen.findByText(/ya estaba en SgHermes \(FVP5034\)/)).toBeDefined();
  await screen.findByText("No queda ninguna venta por enviar en este equipo.");
});

it("si no puede comprobarlo, no afirma que falta en SgHermes", async () => {
  laPcResponde(() => respuesta(502, {}));
  render(<Caja />);

  expect(await screen.findByText(/alguna puede estar ya en SgHermes/)).toBeDefined();
  expect(screen.queryByText(/no están en SgHermes/)).toBeNull();
});
