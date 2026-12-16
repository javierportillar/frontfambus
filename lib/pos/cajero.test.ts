import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cajeroDeLaVenta,
  filtrarCajeros,
  obtenerCajerosPOS,
  useCajeroElegidoStore,
  type ListaCajerosPOS,
} from "@/lib/pos/cajero";
import { apiFetch } from "@/lib/api/client";

vi.mock("@/lib/api/client", () => ({ apiFetch: vi.fn() }));

// Personal de SgHermes de MotoShop leído el 2026-12-16 (solo lectura).
const KAROL = { nit: "1116274616", nombre: "KAROL NATALIA BURGOS BUSTOS" };
const PAOLA = { nit: "59678982", nombre: "PAOLA ANDREA OTEGA E" };
const LISTA: ListaCajerosPOS = { cajeros: [KAROL, PAOLA], propio: KAROL.nit };

function respuesta(status: number, cuerpo: unknown): Response {
  return new Response(JSON.stringify(cuerpo), { status });
}

const memoria = new Map<string, string>();

beforeEach(() => {
  vi.mocked(apiFetch).mockReset();
  memoria.clear();
  // Node 25 deja localStorage sin definir en vitest: uno en memoria.
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => memoria.get(k) ?? null,
    setItem: (k: string, v: string) => memoria.set(k, v),
    removeItem: (k: string) => memoria.delete(k),
  });
  useCajeroElegidoStore.setState({ porNegocio: {} });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("cajeroDeLaVenta", () => {
  const base = { lista: LISTA, usuario: "caja", nombreUsuario: "CAJA PRINCIPAL" };

  it("sin elegir a nadie es el usuario con sesión", () => {
    expect(cajeroDeLaVenta({ ...base, elegido: undefined })).toEqual({
      nombre: "CAJA PRINCIPAL",
      nitElegido: null,
    });
  });

  it("el elegido en esta caja sale en la venta con su NIT", () => {
    const elegido = { ...PAOLA, usuario: "caja" };
    expect(cajeroDeLaVenta({ ...base, elegido })).toEqual({
      nombre: "PAOLA ANDREA OTEGA E",
      nitElegido: "59678982",
    });
  });

  it("si entra otro usuario, vuelve a ser ese usuario", () => {
    const elegido = { ...PAOLA, usuario: "otro" };
    expect(cajeroDeLaVenta({ ...base, elegido }).nitElegido).toBeNull();
  });

  it("si el elegido ya no está en la lista de SgHermes, no se usa", () => {
    const elegido = { nit: "55555555", nombre: "RETIRADO", usuario: "caja" };
    expect(cajeroDeLaVenta({ ...base, elegido }).nitElegido).toBeNull();
  });

  it("elegirse a sí mismo es lo mismo que no elegir", () => {
    const elegido = { ...KAROL, usuario: "caja" };
    expect(cajeroDeLaVenta({ ...base, elegido }).nitElegido).toBeNull();
  });

  it("sin lista (PC con el backend anterior) nunca manda cajero", () => {
    const elegido = { ...PAOLA, usuario: "caja" };
    expect(cajeroDeLaVenta({ ...base, lista: null, elegido })).toEqual({
      nombre: "CAJA PRINCIPAL",
      nitElegido: null,
    });
  });
});

describe("filtrarCajeros", () => {
  it("busca cada palabra sin importar tildes, orden ni mayúsculas", () => {
    const cajeros = [...LISTA.cajeros, { nit: "1", nombre: "JOSÉ ÁLVAREZ" }];
    expect(filtrarCajeros(cajeros, "alvarez jose")).toEqual([{ nit: "1", nombre: "JOSÉ ÁLVAREZ" }]);
    expect(filtrarCajeros(cajeros, "paola")).toEqual([PAOLA]);
  });

  it("también por documento", () => {
    expect(filtrarCajeros(LISTA.cajeros, "1116")).toEqual([KAROL]);
  });

  it("y por el login de los usuarios de la app", () => {
    const socia = { nit: "12345678", nombre: "SOCIA", origen: "app" as const, login: "fran" };
    expect(filtrarCajeros([...LISTA.cajeros, socia], "fran")).toEqual([socia]);
  });
});

describe("obtenerCajerosPOS", () => {
  it("lee la lista de la PC del negocio, con el origen de cada cajero", async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      respuesta(200, {
        cajeros: [
          { nit: "12345678", nombre: "SOCIA", origen: "app", usuario: "socia" },
          { ...PAOLA, origen: "sghermes" },
          KAROL, // sin origen: SgHermes
        ],
        propio: KAROL.nit,
      }),
    );

    await expect(obtenerCajerosPOS("motoshop")).resolves.toEqual({
      cajeros: [
        { nit: "12345678", nombre: "SOCIA", origen: "app", login: "socia" },
        { ...PAOLA, origen: "sghermes" },
        { ...KAROL, origen: "sghermes" },
      ],
      propio: KAROL.nit,
    });
    expect(apiFetch).toHaveBeenCalledWith("/api/pos/cajeros", {
      headers: { "X-Tenant": "motoshop" },
    });
  });

  it("una PC con el backend anterior (404) no ofrece cambiar de cajero", async () => {
    vi.mocked(apiFetch).mockResolvedValue(respuesta(404, { detail: "Not Found" }));

    await expect(obtenerCajerosPOS("masvital")).resolves.toBeNull();
  });

  it("otro error se reporta para reintentar", async () => {
    vi.mocked(apiFetch).mockResolvedValue(respuesta(503, { detail: { code: "cajeros_no_disponibles" } }));

    await expect(obtenerCajerosPOS("masvital")).rejects.toThrow("503");
  });
});

describe("cajero elegido en esta caja", () => {
  it("queda guardado por negocio y se borra al volver al usuario", () => {
    const { elegir } = useCajeroElegidoStore.getState();
    elegir("motoshop", PAOLA, "caja");
    elegir("masvital", KAROL, "caja");
    expect(useCajeroElegidoStore.getState().porNegocio.motoshop).toEqual({ ...PAOLA, usuario: "caja" });

    elegir("motoshop", null, "caja");
    expect(useCajeroElegidoStore.getState().porNegocio.motoshop).toBeUndefined();
    expect(useCajeroElegidoStore.getState().porNegocio.masvital?.nit).toBe(KAROL.nit);
    // Sobrevive a recargar la caja: queda en el navegador.
    expect(memoria.get("motoshop_pos_cajero")).toContain(KAROL.nit);
  });
});
