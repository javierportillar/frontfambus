import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aClientePOS, buscarClientes, crearCliente, validarNuevoCliente } from "./clientes";
import type { NuevoCliente } from "./clientes";

const createTercero = vi.fn();
const listTerceros = vi.fn();

vi.mock("@/lib/erp/client", () => ({
  createTercero: (...args: unknown[]) => createTercero(...args),
  listTerceros: (...args: unknown[]) => listTerceros(...args),
}));

function respuesta(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const NUEVO: NuevoCliente = {
  tipnit: "13",
  nitter: "1085320887",
  nombres: "Lizeth Stephania",
  apellidos: "Portilla Rosero",
  razsoc: "",
  telter: "3001234567",
  dirter: "Calle 18",
  email: "",
};

describe("lib/pos/clientes", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    createTercero.mockReset();
    listTerceros.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lee la fila del backend: código DIAN, nombre completo y estado", () => {
    expect(
      aClientePOS({ nitter: "900123456", tipnit: "N", nomcom: "ACME SAS", cupblo: "B", inater: "NO" }),
    ).toMatchObject({ tipnit: "31", nombre: "ACME SAS", bloqueado: true, inactivo: false });
  });

  it("busca en /api/pos/customers", async () => {
    fetchMock.mockResolvedValue(respuesta(200, [{ nitter: "1085320887", tipnit: "13", nomcom: "LIZETH" }]));

    const clientes = await buscarClientes("liz");

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/pos/customers?search=liz&limit=8");
    expect(clientes.map((c) => c.nitter)).toEqual(["1085320887"]);
    expect(listTerceros).not.toHaveBeenCalled();
  });

  it("si la PC aún no tiene el endpoint (404), busca en Maestros", async () => {
    fetchMock.mockResolvedValue(respuesta(404, { detail: "Not Found" }));
    listTerceros.mockResolvedValue([{ nitter: "1085320887", tipnit: "13", nomcom: "LIZETH" }]);

    const clientes = await buscarClientes("liz");

    expect(listTerceros).toHaveBeenCalledWith({ search: "liz", limit: 8 });
    expect(clientes[0]?.nombre).toBe("LIZETH");
  });

  it("crea con la clave de idempotencia y el correo vacío como null", async () => {
    fetchMock.mockResolvedValue(respuesta(201, { nitter: "1085320887", tipnit: "13", nomcom: "LIZETH" }));

    await crearCliente(NUEVO, "8f0e1c2a-3b4d-4e5f-9a0b-c1d2e3f4a5b6");

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("/api/pos/customers");
    expect((init as RequestInit).headers).toMatchObject({
      "Idempotency-Key": "8f0e1c2a-3b4d-4e5f-9a0b-c1d2e3f4a5b6",
    });
    expect(JSON.parse(String((init as RequestInit).body))).toMatchObject({
      nitter: "1085320887",
      email: null,
    });
  });

  it("si la PC aún no tiene el endpoint, crea por Maestros con el mismo formato", async () => {
    fetchMock.mockResolvedValue(respuesta(404, { detail: "Not Found" }));
    createTercero.mockResolvedValue({ nitter: "900123456", tipnit: "31", nomcom: "ACME SAS" });

    await crearCliente(
      { ...NUEVO, tipnit: "31", nitter: "900123456", nombres: "", apellidos: "", razsoc: "Acme SAS" },
      "8f0e1c2a-3b4d-4e5f-9a0b-c1d2e3f4a5b6",
    );

    expect(createTercero.mock.calls[0]?.[0]).toMatchObject({
      nitter: "900123456",
      tipnit: "31",
      digter: "8",
      perjur: "S",
      razsoc: "Acme SAS",
      emails: [],
    });
  });

  it("propaga el 409 del backend", async () => {
    fetchMock.mockResolvedValue(
      respuesta(409, { detail: { message: "Ya existe", field: "nitter", code: "tercero_existe" } }),
    );
    await expect(crearCliente(NUEVO, "8f0e1c2a-3b4d-4e5f-9a0b-c1d2e3f4a5b6")).rejects.toMatchObject({
      status: 409,
      code: "tercero_existe",
    });
  });

  it("valida el alta: documento numérico, nombre, teléfono, dirección y correo", () => {
    expect(validarNuevoCliente(NUEVO)).toEqual({});
    expect(
      validarNuevoCliente({ ...NUEVO, nitter: "12", nombres: "", telter: "", dirter: "", email: "x@" }),
    ).toEqual({
      nitter: expect.any(String),
      nombres: expect.any(String),
      telter: expect.any(String),
      dirter: expect.any(String),
      email: expect.any(String),
    });
  });
});
