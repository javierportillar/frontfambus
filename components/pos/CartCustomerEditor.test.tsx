import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { CartCustomerEditor } from "./CartCustomerEditor";
import { usePOSStore } from "@/lib/pos/store";
import { ErpApiError } from "@/lib/erp/errors";
import type { ClientePOS } from "@/lib/pos/clientes";

const LIZETH: ClientePOS = {
  nitter: "1085320887",
  tipnit: "13",
  nombre: "LIZETH STEPHANIA PORTILLA ROSERO",
  telefono: "3001234567",
  direccion: "CALLE 18",
  inactivo: false,
  bloqueado: false,
};
const BLOQUEADO: ClientePOS = {
  ...LIZETH,
  nitter: "12963457",
  nombre: "FRANCISCO JAVIER PORTILLA ERAZO",
  bloqueado: true,
};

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

function abrirPanel(): HTMLInputElement {
  fireEvent.click(screen.getByRole("button", { name: /cambiar cliente/i }));
  return screen.getByRole("combobox", { name: /buscar cliente/i }) as HTMLInputElement;
}

describe("CartCustomerEditor", () => {
  beforeEach(() => {
    usePOSStore.getState().resetCustomer();
    buscarClientes.mockReset();
    crearCliente.mockReset();
  });

  it("muestra el cliente sin un campo de documento editable", () => {
    render(<CartCustomerEditor />);
    expect(screen.getByTestId("cliente-actual")).toHaveTextContent("Consumidor Final");
    expect(screen.getByTestId("cliente-actual")).toHaveTextContent("222222222");
    abrirPanel();
    // Antes había un input "NIT / Cédula" que se podía borrar o cambiar.
    expect(screen.queryByLabelText(/NIT \/ Cédula/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /aplicar cliente/i })).toBeNull();
  });

  it("busca, marca con flechas y elige con Enter (salta los bloqueados)", async () => {
    buscarClientes.mockResolvedValue([BLOQUEADO, LIZETH]);
    render(<CartCustomerEditor />);
    const buscador = abrirPanel();

    fireEvent.change(buscador, { target: { value: "portilla" } });
    const lista = await screen.findByRole("listbox");
    expect(within(lista).getByText(/Bloqueado por cartera/)).toBeInTheDocument();
    // El primero facturable queda marcado.
    await waitFor(() =>
      expect(within(lista).getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true"),
    );

    fireEvent.keyDown(buscador, { key: "Enter" });

    const cliente = usePOSStore.getState().customer;
    expect(cliente.nit).toBe("1085320887");
    expect(cliente.name).toBe("LIZETH STEPHANIA PORTILLA ROSERO");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("un cliente bloqueado no se puede elegir", async () => {
    buscarClientes.mockResolvedValue([BLOQUEADO]);
    render(<CartCustomerEditor />);
    fireEvent.change(abrirPanel(), { target: { value: "francisco" } });

    const opcion = await screen.findByRole("option");
    expect(opcion).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(opcion);

    expect(usePOSStore.getState().customer.nit).toBe("222222222");
  });

  it("sin resultados, Enter abre el alta con el documento buscado y lo usa en la venta", async () => {
    buscarClientes.mockResolvedValue([]);
    crearCliente.mockResolvedValue({ ...LIZETH, nitter: "1004567890", nombre: "ANA PEREZ" });
    render(<CartCustomerEditor />);
    const buscador = abrirPanel();

    fireEvent.change(buscador, { target: { value: "1004567890" } });
    await screen.findByText(/No hay clientes con/);
    fireEvent.keyDown(buscador, { key: "Enter" });

    const documento = screen.getByLabelText(/Número de documento/i) as HTMLInputElement;
    expect(documento.value).toBe("1004567890");
    fireEvent.change(screen.getByLabelText(/^Nombres/i), { target: { value: "Ana" } });
    fireEvent.change(screen.getByLabelText(/^Apellidos/i), { target: { value: "Perez" } });
    fireEvent.change(screen.getByLabelText(/^Teléfono/i), { target: { value: "3001112233" } });
    fireEvent.change(screen.getByLabelText(/^Dirección/i), { target: { value: "Cra 1 # 2-3" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /crear y usar/i }));
    });

    expect(crearCliente).toHaveBeenCalledTimes(1);
    expect(crearCliente.mock.calls[0]?.[0]).toMatchObject({
      tipnit: "13",
      nitter: "1004567890",
      nombres: "Ana",
      apellidos: "Perez",
      razsoc: "",
    });
    expect(usePOSStore.getState().customer).toMatchObject({ nit: "1004567890", name: "ANA PEREZ" });
    expect(screen.getByRole("status")).toHaveTextContent(/creado en Terceros/);
  });

  it("el alta valida antes de enviar y el NIT muestra su dígito de verificación", async () => {
    buscarClientes.mockResolvedValue([]);
    render(<CartCustomerEditor />);
    abrirPanel();
    fireEvent.click(screen.getByRole("button", { name: /crear cliente nuevo/i }));

    fireEvent.click(screen.getByRole("radio", { name: "NIT" }));
    fireEvent.change(screen.getByLabelText(/Número de documento/i), {
      target: { value: "900.123.456" },
    });
    expect((screen.getByLabelText(/Número de documento/i) as HTMLInputElement).value).toBe(
      "900123456",
    );
    expect(screen.getByText("DV 8")).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /crear y usar/i }));
    });

    expect(crearCliente).not.toHaveBeenCalled();
    expect(screen.getByText("Escribe la razón social")).toBeInTheDocument();
    expect(screen.getByText("SgHermes pide un teléfono")).toBeInTheDocument();
  });

  it("si el documento ya existe ofrece usar ese cliente", async () => {
    buscarClientes.mockResolvedValueOnce([]).mockResolvedValue([LIZETH]);
    crearCliente.mockRejectedValue(
      new ErpApiError(409, {
        message: "Ya existe",
        fields: { nitter: "Ya existe" },
        code: "tercero_existe",
        conflictField: "nitter",
      }),
    );
    render(<CartCustomerEditor />);
    const buscador = abrirPanel();
    fireEvent.change(buscador, { target: { value: "1085320887" } });
    await screen.findByText(/No hay clientes con/);
    fireEvent.keyDown(buscador, { key: "Enter" });

    fireEvent.change(screen.getByLabelText(/^Nombres/i), { target: { value: "Lizeth" } });
    fireEvent.change(screen.getByLabelText(/^Teléfono/i), { target: { value: "300" } });
    fireEvent.change(screen.getByLabelText(/^Dirección/i), { target: { value: "Calle 18" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /crear y usar/i }));
    });

    expect(screen.getByRole("alert")).toHaveTextContent(/Ya existe un tercero con el documento 1085320887/);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /usar ese cliente/i }));
    });
    expect(usePOSStore.getState().customer.nit).toBe("1085320887");
  });

  it("la X vuelve a Consumidor Final", () => {
    usePOSStore.getState().setCustomer({ id: "1085320887", nit: "1085320887", name: "LIZETH" });
    render(<CartCustomerEditor />);
    fireEvent.click(screen.getByRole("button", { name: /usar consumidor final/i }));
    expect(usePOSStore.getState().customer.nit).toBe("222222222");
  });
});
