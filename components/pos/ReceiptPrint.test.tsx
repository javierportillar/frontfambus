import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { ReceiptPrint } from "./ReceiptPrint";
import type { SalePayload } from "@/lib/pos/types";

describe("ReceiptPrint SgHermes parity", () => {
  const baseSale: SalePayload = {
    id: "sale-uuid-1",
    documentType: "POS_TICKET",
    documentNumber: "",
    customer: {
      id: "cf",
      name: "Consumidor Final",
      nit: "222222222",
    },
    items: [
      {
        id: "item-1",
        product: {
          sku: "OIL-1",
          name: "Aceite Castrol 20W50",
          price: 28000,
        },
        candet: 2,
        valuni: 28000,
        discountPct: 0,
        dctpes: 0,
        vatPct: 19,
        ivapes: 5320,
        ipoPct: 0,
        ipopes: 0,
        totdet: 56000,
      },
    ],
    totals: {
      subtotal: 56000,
      totalDiscount: 0,
      netSubtotal: 56000,
      totalVat: 0,
      totalIpo: 0,
      total: 56000,
      itemCount: 2,
      lineCount: 1,
    },
    payments: [{ id: "p1", method: "EFECTIVO", amount: 60000 }],
    cashReceived: 60000,
    changeGiven: 4000,
    cashier: "Cajero Test",
    tenant: "motoshop",
    createdAt: "2026-10-21T10:00:00Z",
    status: "COMPLETED",
  };

  it("renders the real per-tenant identity header and logo (motoshop)", () => {
    render(<ReceiptPrint sale={baseSale} tenant={baseSale.tenant} />);

    const logo = screen.getByRole("img", { name: "MotoShop" });
    expect(logo.getAttribute("src")).toBe("/tenants/motoshop/logo.png");
    expect(screen.getByText("LIZETH STEPHANIA PORTILLA ROSERO")).toBeDefined();
    expect(screen.getByText("Nit: 1085320887-9")).toBeDefined();
  });

  it("renders the real per-tenant identity header and logo for masvital", () => {
    render(<ReceiptPrint sale={{ ...baseSale, tenant: "masvital" }} tenant="masvital" />);

    const logo = screen.getByRole("img", { name: "MasVital" });
    expect(logo.getAttribute("src")).toBe("/tenants/masvital/logo.png");
    expect(screen.getByText("MAS VITAL MARKET")).toBeDefined();
    expect(screen.getByText("Nit: 1151970853-6")).toBeDefined();
    // Nunca se filtra la identidad del otro tenant.
    expect(screen.queryByText("LIZETH STEPHANIA PORTILLA ROSERO")).toBeNull();
  });

  it("renders the real invoice number zero-padded to 4 digits", () => {
    render(
      <ReceiptPrint
        sale={{ ...baseSale, prefven: "FVP", numfven: "501", provisional: false }}
        tenant={baseSale.tenant}
      />,
    );

    expect(screen.getByText(/FVP 0501/)).toBeDefined();
  });

  it("marks the document as PROVISIONAL when there is no official number", () => {
    render(<ReceiptPrint sale={{ ...baseSale, provisional: true }} tenant={baseSale.tenant} />);

    expect(screen.getByText(/PROVISIONAL/)).toBeDefined();
  });

  it("preview mode renders identically without PREVISUALIZACIÓN watermark/banner while staying non-printable", () => {
    render(
      <ReceiptPrint
        sale={{ ...baseSale, prefven: "FVP", numfven: "501", provisional: false }}
        tenant={baseSale.tenant}
        preview
      />,
    );

    // No debe mostrar marcas o textos de PREVISUALIZACIÓN encima del ticket.
    expect(screen.queryByText(/PREVISUALIZACIÓN/i)).toBeNull();
    expect(screen.queryByText(/no válido como factura/i)).toBeNull();
    // Conserva el título limpio del comprobante sin número oficial.
    expect(screen.getByText("FACTURA DE VENTA POS")).toBeDefined();
    expect(screen.queryByText(/FVP 0501/)).toBeNull();
    // View-only: no hay botón de imprimir, pero sí el de cerrar.
    expect(screen.queryByRole("button", { name: /Imprimir Ticket/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Cerrar/ })).toBeDefined();
  });

  it("preview mode marks the thermal container as non-printable (Ctrl+P yields blank)", () => {
    const { container } = render(
      <ReceiptPrint sale={baseSale} tenant={baseSale.tenant} preview />,
    );
    const thermal = container.querySelector("#thermal-receipt-container");
    expect(thermal?.getAttribute("data-preview")).toBe("true");
  });

  it("the real (non-preview) receipt is NOT marked as preview", () => {
    const { container } = render(<ReceiptPrint sale={baseSale} tenant={baseSale.tenant} />);
    const thermal = container.querySelector("#thermal-receipt-container");
    expect(thermal?.getAttribute("data-preview")).toBeNull();
  });

  it("shows only product name, quantity and line total (no unit price)", () => {
    render(<ReceiptPrint sale={baseSale} tenant={baseSale.tenant} />);

    expect(screen.getByText("Aceite Castrol 20W50")).toBeDefined();
    expect(screen.getByText("2")).toBeDefined();
    expect(screen.getAllByText("56.000").length).toBeGreaterThan(0);
    expect(screen.queryByText("28.000")).toBeNull();
  });

  it("prints the SERVER total when it is present", () => {
    render(
      <ReceiptPrint
        sale={{
          ...baseSale,
          serverTotals: {
            subfven: 56000,
            totdct: 0,
            totiva: 0,
            totipo: 0,
            totfven: 58000,
          },
        }}
        tenant={baseSale.tenant}
      />,
    );

    // El gran Total usa el valor del servidor, no el del cliente.
    expect(screen.getAllByText("58.000").length).toBeGreaterThan(0);
  });

  it("prints the real caja code and cashier display name", () => {
    render(
      <ReceiptPrint
        sale={{ ...baseSale, codcaj: "C1", cashier: "Ana Cajera" }}
        tenant={baseSale.tenant}
        cashier="usuario.login"
      />,
    );

    expect(screen.getByText("Cajero: Ana Cajera")).toBeDefined();
    expect(screen.getByText("Caja: C1")).toBeDefined();
    // El username del login no debe imprimirse cuando la venta trae cajero real.
    expect(screen.queryByText(/usuario\.login/)).toBeNull();
  });

  it("does not fabricate a caja label when none is available", () => {
    render(<ReceiptPrint sale={{ ...baseSale, codcaj: undefined, cashier: "Ana" }} tenant={baseSale.tenant} />);

    expect(screen.queryByText(/CAJA UNO/)).toBeNull();
    expect(screen.queryByText(/^Caja:/)).toBeNull();
  });

  it("prints the payment method verbatim (DATAFONO stays DATAFONO)", () => {
    render(
      <ReceiptPrint
        sale={{ ...baseSale, payments: [{ id: "p1", method: "DATAFONO", amount: 56000 }] }}
        tenant={baseSale.tenant}
      />,
    );

    expect(screen.getByText("DATAFONO")).toBeDefined();
    expect(screen.queryByText(/TARJETA \/ DATAFONO/)).toBeNull();
  });

  it("prints the exact footer literal with NIT and email", () => {
    render(<ReceiptPrint sale={baseSale} tenant={baseSale.tenant} />);

    expect(screen.getByText(/NIT 1151970853-6/)).toBeDefined();
    expect(screen.getByText(/javierandres\.008@hotmail\.com/)).toBeDefined();
  });

  it("shows Cambio only when change was given", () => {
    const { rerender } = render(
      <ReceiptPrint sale={{ ...baseSale, changeGiven: 4000 }} tenant={baseSale.tenant} />,
    );
    expect(screen.getByText("Cambio:")).toBeDefined();
    expect(screen.getByText("4.000")).toBeDefined();

    rerender(
      <ReceiptPrint sale={{ ...baseSale, changeGiven: 0 }} tenant={baseSale.tenant} />,
    );
    expect(screen.queryByText("Cambio:")).toBeNull();
  });

  it("fails closed for an unknown tenant and disables printing", () => {
    render(<ReceiptPrint sale={{ ...baseSale, tenant: "desconocido" }} tenant="desconocido" />);

    expect(screen.getByText(/Identidad del tenant no disponible/)).toBeDefined();
    // No debe aparecer ninguna identidad legal de otro tenant.
    expect(screen.queryByText("LIZETH STEPHANIA PORTILLO ROSERO")).toBeNull();
    expect(screen.queryByText("MAS VITAL MARKET")).toBeNull();
    expect(screen.getByRole("button", { name: /Imprimir Ticket/ })).toBeDisabled();
  });

  it("does not close a real receipt on accidental backdrop click (only in preview mode)", () => {
    const onCloseReal = vi.fn();
    render(<ReceiptPrint sale={baseSale} tenant={baseSale.tenant} onClose={onCloseReal} />);
    fireEvent.click(screen.getByRole("dialog"));
    expect(onCloseReal).not.toHaveBeenCalled();

    const onClosePreview = vi.fn();
    render(
      <ReceiptPrint sale={baseSale} tenant={baseSale.tenant} preview onClose={onClosePreview} />,
    );
    const dialogs = screen.getAllByRole("dialog");
    fireEvent.click(dialogs[1]!);
    expect(onClosePreview).toHaveBeenCalledTimes(1);
  });
});
