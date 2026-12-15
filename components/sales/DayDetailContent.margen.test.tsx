import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { DayInvoice } from "@/lib/api/hooks";

// Sesión simulada: sólo importa el rol y el ajuste de margen que trae /auth/me.
const sesion = { role: null as string | null, veMargen: true };
vi.mock("@/lib/auth/store", () => ({
  useAuthStore: (selector: (s: typeof sesion) => unknown) => selector(sesion),
}));

import { InvoiceCard } from "./DayDetailContent";

function factura(): DayInvoice {
  return {
    num_documento: "3679",
    cod_clase: "FVP",
    prefijo: "FVP",
    hora: "11:14",
    cliente: "JULIANA DELGADO",
    vendedor: "KARO",
    cod_formapago: "F01",
    nombre_formapago: "Contado/Efectivo",
    subtotal: 30000,
    total_descuentos: 0,
    total_iva: 0,
    total: 30000,
    costo_total: 22525,
    ganancia: 7475,
    margen_pct: 24.9,
    items: [],
  };
}

function como(role: string, veMargen: boolean): void {
  sesion.role = role;
  sesion.veMargen = veMargen;
}

function abrir(): void {
  render(<InvoiceCard invoice={factura()} />);
  fireEvent.click(screen.getByRole("button", { expanded: false }));
}

afterEach(() => {
  como("", true);
});

describe("InvoiceCard · margen por rol", () => {
  it("a un vendedor sin margen le muestra la venta pero no costo ni ganancia", () => {
    como("vendedor", false);
    abrir();

    expect(screen.getByText("Subtotal:")).toBeDefined();
    expect(screen.queryByText("Costo:")).toBeNull();
    expect(screen.queryByText("Ganancia:")).toBeNull();
    expect(screen.queryByText(/gana \$/)).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Se compró" })).toBeNull();
    expect(screen.getByRole("columnheader", { name: "Se vendió" })).toBeDefined();
  });

  it("con el margen permitido se ve como siempre", () => {
    como("gerente", true);
    abrir();

    expect(screen.getByText("Costo:")).toBeDefined();
    expect(screen.getByText("Ganancia:")).toBeDefined();
    expect(screen.getByRole("columnheader", { name: "Se compró" })).toBeDefined();
  });

  it("el admin lo ve aunque el ajuste diga que no", () => {
    como("admin", false);
    abrir();

    expect(screen.getByText("Ganancia:")).toBeDefined();
  });
});
