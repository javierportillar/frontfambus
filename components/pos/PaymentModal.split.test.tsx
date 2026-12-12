import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { usePOSStore } from "@/lib/pos/store";
import { useBankVerification } from "@/lib/api/hooks";
import { submitSale } from "@/lib/api/pos";
import { PaymentModal } from "./PaymentModal";

vi.mock("@/lib/api/hooks", () => ({ useBankVerification: vi.fn() }));
vi.mock("@/lib/erp/bank", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/erp/bank")>();
  return {
    ...actual,
    createBankVerification: vi.fn(),
    guardarVerificacionVenta: vi.fn(async () => true),
    listBankCandidates: vi.fn(),
  };
});
vi.mock("@/lib/api/pos", () => ({
  submitSale: vi.fn(),
  saveCashSession: vi.fn(),
  subirComprobanteFoto: vi.fn(async () => true),
}));

/** Venta de $476.000 (400.000 + IVA 19 %). */
function abrirModal(): void {
  usePOSStore.setState({
    isPaymentModalOpen: true,
    cart: [
      {
        id: "OIL-1",
        product: { sku: "OIL-1", name: "Aceite Castrol 20W50", price: 400000, vatPct: 19 },
        candet: 1,
        valuni: 400000,
        discountPct: 0,
        dctpes: 0,
        vatPct: 19,
        ivapes: 76000,
        ipoPct: 0,
        ipopes: 0,
        totdet: 476000,
      },
    ],
    customer: {
      id: "CF-222222222",
      name: "Consumidor Final",
      nit: "222222222",
      phone: "",
      email: "",
      address: "",
      city: "",
    },
  });
}

function pasarAVariasFormas(): void {
  fireEvent.click(screen.getByRole("button", { name: /Varias formas de pago/ }));
}

function elegirMetodo(nombre: RegExp): void {
  const grupo = screen.getByRole("group", { name: "Forma de pago del nuevo pago" });
  fireEvent.click(within(grupo).getByRole("button", { name: nombre }));
}

function valorDelPago(): HTMLInputElement {
  return screen.getByLabelText("Valor a aplicar (COP)") as HTMLInputElement;
}

function botonCobrar(): HTMLElement {
  return screen.getByRole("button", { name: /Cobrar/ });
}

beforeEach(() => {
  vi.mocked(useBankVerification).mockImplementation(
    () =>
      ({
        data: undefined,
        error: undefined,
        isLoading: false,
        mutate: vi.fn(),
      }) as unknown as ReturnType<typeof useBankVerification>,
  );
  vi.mocked(submitSale).mockReset();
  vi.mocked(submitSale).mockResolvedValue({
    success: true,
    offline: true,
    sale: { id: "sale-1" },
  } as unknown as Awaited<ReturnType<typeof submitSale>>);
  usePOSStore.setState({ isPaymentModalOpen: false, cart: [], lastSale: null, isReceiptOpen: false });
});

describe("PaymentModal · tipo de comprobante", () => {
  it("sólo deja elegir Ticket Tirilla POS", () => {
    abrirModal();
    render(<PaymentModal />);

    const select = screen.getByLabelText("Tipo de comprobante") as HTMLSelectElement;
    expect(select.value).toBe("POS_TICKET");
    const habilitadas = Array.from(select.options)
      .filter((o) => !o.disabled)
      .map((o) => o.value);
    expect(habilitadas).toEqual(["POS_TICKET"]);

    fireEvent.change(select, { target: { value: "REMISION" } });
    expect(usePOSStore.getState().documentType).toBe("POS_TICKET");
  });
});

describe("PaymentModal · varias formas de pago", () => {
  it("reparte el total entre efectivo y transferencia y cobra con los dos pagos", async () => {
    abrirModal();
    render(<PaymentModal />);
    pasarAVariasFormas();

    expect(valorDelPago().value).toBe("476000");
    expect(botonCobrar()).toBeDisabled();
    expect(screen.getByTestId("pos-payment-aviso")).toHaveTextContent("Agrega al menos un pago");

    // Efectivo por $100.000 con Enter en el valor
    fireEvent.change(valorDelPago(), { target: { value: "100000" } });
    fireEvent.keyDown(valorDelPago(), { key: "Enter" });

    const tabla = screen.getByRole("table", { name: "Pagos agregados" });
    expect(within(tabla).getAllByRole("row")).toHaveLength(2);
    expect(within(tabla).getByText(/Efectivo/)).toBeInTheDocument();
    expect(screen.getByTestId("pos-split-diferencia")).toHaveTextContent(/Falta.*376\.000/);
    expect(screen.getByTestId("pos-payment-aviso")).toHaveTextContent(/Falta asignar.*376\.000/);
    expect(botonCobrar()).toBeDisabled();

    // El siguiente pago arranca con lo que falta
    expect(valorDelPago().value).toBe("376000");
    elegirMetodo(/Transferencia/);
    fireEvent.click(screen.getByRole("button", { name: /Agregar pago/ }));

    expect(within(tabla).getAllByRole("row")).toHaveLength(3);
    expect(screen.getByText("El total quedó cubierto. Ya puedes cobrar.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Valor a aplicar (COP)")).toBeNull();
    expect(screen.getByTestId("pos-payment-aviso")).toHaveTextContent("Pagos completos (2)");

    expect(botonCobrar()).toBeEnabled();
    fireEvent.click(botonCobrar());

    await waitFor(() => expect(vi.mocked(submitSale)).toHaveBeenCalledTimes(1));
    const venta = vi.mocked(submitSale).mock.calls[0]?.[0];
    expect(venta?.payments.map((p) => [p.method, p.amount])).toEqual([
      ["EFECTIVO", 100000],
      ["TRANSFERENCIA", 376000],
    ]);
    expect(venta?.cashReceived).toBe(100000);
    expect(venta?.changeGiven).toBe(0);
  });

  it("si los pagos superan el total no deja cobrar hasta quitar el sobrante", async () => {
    abrirModal();
    render(<PaymentModal />);
    pasarAVariasFormas();

    fireEvent.change(valorDelPago(), { target: { value: "500000" } });
    expect(screen.getByText(/Supera lo que falta por .*24\.000/)).toBeInTheDocument();
    fireEvent.keyDown(valorDelPago(), { key: "Enter" });

    expect(screen.getByTestId("pos-split-diferencia")).toHaveTextContent(/Sobra.*24\.000/);
    expect(screen.getByTestId("pos-payment-aviso")).toHaveTextContent(
      /Los pagos superan el total por .*24\.000/,
    );
    expect(botonCobrar()).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: /Quitar pago 1/ }));

    expect(screen.queryByRole("table", { name: "Pagos agregados" })).toBeNull();
    expect(valorDelPago().value).toBe("476000");
    await waitFor(() => expect(document.activeElement).toBe(valorDelPago()));
    expect(botonCobrar()).toBeDisabled();
  });

  it("un valor en cero no agrega el pago y avisa", () => {
    abrirModal();
    render(<PaymentModal />);
    pasarAVariasFormas();

    fireEvent.change(valorDelPago(), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /Agregar pago/ }));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "El valor de la forma de pago debe ser mayor a cero.",
    );
    expect(screen.queryByRole("table", { name: "Pagos agregados" })).toBeNull();
  });
});
