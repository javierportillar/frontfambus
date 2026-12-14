import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { usePOSStore } from "@/lib/pos/store";
import { useBankVerification } from "@/lib/api/hooks";
import type { ClientePOS } from "@/lib/pos/clientes";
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

const buscarClientes = vi.fn<(q: string) => Promise<ClientePOS[]>>();
const crearCliente = vi.fn();

vi.mock("@/lib/pos/clientes", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/pos/clientes")>();
  return {
    ...real,
    buscarClientes: (q: string) => buscarClientes(q),
    crearCliente: (...args: unknown[]) => crearCliente(...args),
  };
});

const LIZETH: ClientePOS = {
  nitter: "1085320887",
  tipnit: "13",
  nombre: "LIZETH STEPHANIA PORTILLA ROSERO",
  telefono: "3001234567",
  direccion: "CALLE 18",
  inactivo: false,
  bloqueado: false,
};

function abrirCobro(): void {
  usePOSStore.getState().resetCustomer();
  usePOSStore.setState({
    isPaymentModalOpen: true,
    cart: [
      {
        id: "OIL-1",
        product: { sku: "OIL-1", name: "Aceite 20W50", price: 40000, vatPct: 19 },
        candet: 1,
        valuni: 40000,
        discountPct: 0,
        dctpes: 0,
        vatPct: 19,
        ivapes: 7600,
        ipoPct: 0,
        ipopes: 0,
        totdet: 47600,
      },
    ],
  });
  render(<PaymentModal />);
}

function tarjetaCliente(): HTMLElement {
  return screen.getByText("Cliente y Comprobante").closest("div.pos-payment-customer-card") as HTMLElement;
}

function abrirBuscador(): HTMLInputElement {
  fireEvent.click(within(tarjetaCliente()).getByRole("button", { name: "Cambiar cliente" }));
  return within(tarjetaCliente()).getByRole("combobox", { name: /buscar cliente/i }) as HTMLInputElement;
}

describe("cliente en el cobro", () => {
  beforeEach(() => {
    vi.mocked(useBankVerification).mockReturnValue({ data: undefined, error: undefined } as never);
    buscarClientes.mockReset();
    crearCliente.mockReset();
  });

  it("no deja escribir un NIT suelto: sólo buscar un tercero o crearlo", () => {
    abrirCobro();
    abrirBuscador();

    expect(screen.queryByText(/ingresar manualmente/i)).toBeNull();
    expect(screen.queryByLabelText(/NIT \/ Cédula/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /aplicar datos/i })).toBeNull();
    expect(within(tarjetaCliente()).getByRole("button", { name: /crear cliente nuevo/i })).toBeInTheDocument();
  });

  it("elegir un tercero lo pone en la venta con su tipo de documento", async () => {
    buscarClientes.mockResolvedValue([LIZETH]);
    abrirCobro();
    const buscador = abrirBuscador();

    fireEvent.change(buscador, { target: { value: "portilla" } });
    await within(tarjetaCliente()).findByRole("option", { name: /LIZETH/ });
    fireEvent.keyDown(buscador, { key: "Enter" });

    expect(usePOSStore.getState().customer).toMatchObject({
      nit: "1085320887",
      tipnit: "13",
      name: "LIZETH STEPHANIA PORTILLA ROSERO",
    });
    expect(within(tarjetaCliente()).getByText("LIZETH STEPHANIA PORTILLA ROSERO")).toBeInTheDocument();
    expect(within(tarjetaCliente()).getByText(/1085320887/).textContent).not.toMatch(/^NIT/);
    expect(within(tarjetaCliente()).queryByRole("combobox", { name: /buscar cliente/i })).toBeNull();
  });

  it("si no existe lo crea en Terceros y lo usa en la venta", async () => {
    buscarClientes.mockResolvedValue([]);
    crearCliente.mockResolvedValue({ ...LIZETH, nitter: "1004567890", nombre: "ANA PEREZ" });
    abrirCobro();
    const buscador = abrirBuscador();

    fireEvent.change(buscador, { target: { value: "1004567890" } });
    await screen.findByText(/No hay clientes con/);
    fireEvent.keyDown(buscador, { key: "Enter" });
    fireEvent.change(screen.getByLabelText(/^Nombres/i), { target: { value: "Ana" } });
    fireEvent.change(screen.getByLabelText(/^Apellidos/i), { target: { value: "Perez" } });
    fireEvent.change(screen.getByLabelText(/^Teléfono/i), { target: { value: "3001112233" } });
    fireEvent.change(screen.getByLabelText(/^Dirección/i), { target: { value: "Cra 1 # 2-3" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /crear y usar/i }));
    });

    expect(crearCliente).toHaveBeenCalledTimes(1);
    expect(usePOSStore.getState().customer).toMatchObject({ nit: "1004567890", name: "ANA PEREZ" });
    expect(within(tarjetaCliente()).getByRole("status")).toHaveTextContent(/creado en Terceros/);
  });

  it("Consumidor final deja el cliente completo por defecto (sin datos del anterior)", async () => {
    buscarClientes.mockResolvedValue([LIZETH]);
    abrirCobro();
    const buscador = abrirBuscador();
    fireEvent.change(buscador, { target: { value: "portilla" } });
    await within(tarjetaCliente()).findByRole("option", { name: /LIZETH/ });
    fireEvent.keyDown(buscador, { key: "Enter" });

    fireEvent.click(within(tarjetaCliente()).getByRole("button", { name: "Consumidor final" }));

    const cliente = usePOSStore.getState().customer;
    expect(cliente.nit).toBe("222222222");
    expect(cliente.tipnit).toBeUndefined();
    expect(cliente.phone).toBe("");
  });

  it("Esc cierra la búsqueda sin cerrar el cobro", () => {
    abrirCobro();
    const buscador = abrirBuscador();

    fireEvent.keyDown(buscador, { key: "Escape" });

    expect(within(tarjetaCliente()).queryByRole("combobox", { name: /buscar cliente/i })).toBeNull();
    expect(usePOSStore.getState().isPaymentModalOpen).toBe(true);
  });
});
