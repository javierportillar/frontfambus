import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { clienteDeVenta, usePOSStore, ventasConActiva } from "@/lib/pos/store";
import { useBankVerification } from "@/lib/api/hooks";
import { submitSale } from "@/lib/api/pos";
import {
  createBankVerification,
  guardarVerificacionVenta,
  type BankCandidato,
  type BankJob,
} from "@/lib/erp/bank";
import type { POSProduct } from "@/lib/pos/types";
import { PaymentModal } from "./PaymentModal";

vi.mock("@/lib/api/hooks", () => ({ useBankVerification: vi.fn() }));
vi.mock("@/lib/erp/bank", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/erp/bank")>();
  return {
    ...actual,
    createBankVerification: vi.fn(),
    guardarVerificacionVenta: vi.fn(),
    listBankCandidates: vi.fn(),
  };
});
vi.mock("@/lib/api/pos", () => ({
  submitSale: vi.fn(),
  saveCashSession: vi.fn(),
  subirComprobanteFoto: vi.fn(async () => true),
}));

const FUTURO = new Date(Date.now() + 300_000).toISOString();

// 400.000 + IVA 19 % = 476.000
const ACEITE: POSProduct = { sku: "OIL-1", name: "Aceite Castrol 20W50", price: 400000, vatPct: 19 };
const FILTRO: POSProduct = { sku: "FIL-2", name: "Filtro de aire", price: 20000 };

const PAGADOR: BankCandidato = {
  id: "cand-1",
  valor: "476000.00",
  pagadorNombre: "CRISTOPHER BENAMIDES P",
  referencia: "0092055984",
  fecha: "2026-10-21",
};

const jobsPorId: Record<string, BankJob> = {};
const pos = () => usePOSStore.getState();

/** Como la página del POS: un cobro por venta, visible o minimizado. */
function Caja(): JSX.Element {
  const cobros = usePOSStore((s) => s.cobros);
  return (
    <>
      {cobros.map((id) => (
        <PaymentModal key={id} ventaId={id} tenant="motoshop" />
      ))}
    </>
  );
}

beforeEach(() => {
  for (const key of Object.keys(jobsPorId)) delete jobsPorId[key];
  vi.mocked(useBankVerification).mockImplementation(
    (jobId: string | null) =>
      ({
        data: jobId ? jobsPorId[jobId] : undefined,
        error: undefined,
        isLoading: false,
        mutate: vi.fn(),
      }) as unknown as ReturnType<typeof useBankVerification>,
  );
  vi.mocked(createBankVerification).mockReset();
  vi.mocked(createBankVerification).mockResolvedValue({
    job_id: "job-1",
    estado: "en_cola",
    expira_en: FUTURO,
    error: null,
  });
  vi.mocked(guardarVerificacionVenta).mockReset();
  vi.mocked(guardarVerificacionVenta).mockResolvedValue(true);
  vi.mocked(submitSale).mockReset();
  vi.mocked(submitSale).mockImplementation(async (sale) => ({
    success: true,
    offline: false,
    sale,
    numfven: "4801",
    codclase: "S15",
  }) as Awaited<ReturnType<typeof submitSale>>);

  pos().setTenant("motoshop");
  for (const venta of ventasConActiva(pos())) pos().descartarVenta(venta.id);
  pos().resetCustomer();
  usePOSStore.setState({ cobros: [], pausaBancaria: {}, lastSale: null, isReceiptOpen: false });
});

describe("PaymentModal · cobro minimizado", () => {
  it("la verificación sigue minimizada mientras se factura otra venta, y el cobro vuelve tal cual", async () => {
    pos().addItem(ACEITE, 1);
    const venta1 = pos().ventaActivaId;
    act(() => pos().openPaymentModal());
    render(<Caja />);

    fireEvent.click(screen.getByRole("button", { name: /Transferencia/ }));
    fireEvent.click(screen.getByRole("button", { name: /Verificar/ }));
    await waitFor(() => expect(createBankVerification).toHaveBeenCalledTimes(1));
    jobsPorId["job-1"] = { job_id: "job-1", estado: "ejecutando", expira_en: FUTURO, error: null };

    // Minimizar: la caja pasa a otra venta y el cobro queda como tarjeta.
    fireEvent.click(screen.getByRole("button", { name: /Minimizar y atender otra venta/ }));
    expect(pos().isPaymentModalOpen).toBe(false);
    expect(pos().ventaActivaId).not.toBe(venta1);
    expect(pos().cobros).toEqual([venta1]);
    const tarjeta = await screen.findByTestId("pos-cobro-minimizado");
    expect(within(tarjeta).getByText(/Verificando la transferencia/)).toBeInTheDocument();

    // El banco responde con el cobro minimizado: el pagador va a la venta 1.
    jobsPorId["job-1"] = {
      job_id: "job-1",
      estado: "resuelto",
      expira_en: FUTURO,
      error: null,
      resultado: { candidato: PAGADOR },
    };
    await waitFor(
      () => expect(within(tarjeta).getByText(/Transferencia verificada/)).toBeInTheDocument(),
      { timeout: 3000 },
    );
    expect(clienteDeVenta(pos(), venta1).name).toBe("CRISTOPHER BENAMIDES P");
    expect(pos().customer.name).toBe("Consumidor Final");

    // Mientras tanto se factura otra venta, en efectivo.
    act(() => pos().addItem(FILTRO, 1));
    const venta2 = pos().ventaActivaId;
    act(() => pos().openPaymentModal());
    fireEvent.click(await screen.findByRole("button", { name: "Monto Exacto" }));
    fireEvent.click(screen.getByRole("button", { name: /Cobrar \$/ }));
    await waitFor(() => expect(submitSale).toHaveBeenCalledTimes(1));
    expect(vi.mocked(submitSale).mock.calls[0]?.[0]).toMatchObject({
      items: [expect.objectContaining({ id: "FIL-2" })],
      customer: expect.objectContaining({ name: "Consumidor Final" }),
      payments: [expect.objectContaining({ method: "EFECTIVO" })],
    });
    await waitFor(() => expect(pos().cobros).toEqual([venta1]));
    expect(ventasConActiva(pos()).map((v) => v.id)).not.toContain(venta2);

    // Volver al cobro de la venta 1: la verificación sigue ahí y se cobra.
    fireEvent.click(screen.getByRole("button", { name: "Abrir cobro" }));
    expect(pos().ventaActivaId).toBe(venta1);
    expect(await screen.findByTestId("bank-verification-confirmation")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Cobrar \$/ }));

    await waitFor(() => expect(submitSale).toHaveBeenCalledTimes(2));
    expect(vi.mocked(submitSale).mock.calls[1]?.[0]).toMatchObject({
      items: [expect.objectContaining({ id: "OIL-1" })],
      customer: expect.objectContaining({ name: "CRISTOPHER BENAMIDES P" }),
      payments: [
        expect.objectContaining({ method: "TRANSFERENCIA", reference: "0092055984", amount: 476000 }),
      ],
    });
    expect(createBankVerification).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(pos().cobros).toEqual([]));
  });

  it("F2 dentro del cobro lo minimiza, igual que en la caja", () => {
    pos().addItem(ACEITE, 1);
    const venta1 = pos().ventaActivaId;
    act(() => pos().openPaymentModal());
    render(<Caja />);

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "F2" });

    expect(pos().ventaActivaId).not.toBe(venta1);
    expect(pos().cobros).toEqual([venta1]);
    expect(screen.getByTestId("pos-cobro-minimizado")).toBeInTheDocument();
  });

  it("volver al carrito cancela el cobro (no queda minimizado)", () => {
    pos().addItem(ACEITE, 1);
    const venta1 = pos().ventaActivaId;
    act(() => pos().openPaymentModal());
    render(<Caja />);

    fireEvent.click(screen.getByRole("button", { name: "Volver al carrito" }));

    expect(pos().cobros).toEqual([]);
    expect(pos().ventaActivaId).toBe(venta1);
    expect(pos().cart).toHaveLength(1);
    expect(screen.queryByTestId("pos-cobro-minimizado")).toBeNull();
  });
});
