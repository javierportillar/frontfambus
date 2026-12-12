import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type HermesSeller,
  HermesSellersError,
  fetchHermesSellers,
  findHermesSeller,
  hermesSellerTags,
  hermesSellersErrorMessage,
  hermesSellersUrl,
  suggestedSellerSearch,
} from "./hermesSellers";

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiFetch }));

const KARO: HermesSeller = {
  nitter: "59312669",
  nombre: "KAROLINA MOSQUERA CABRERA",
  activo: true,
  vendedor: true,
  empleado: false,
  empresa: false,
};

afterEach(() => apiFetch.mockReset());

describe("hermes seller lookup", () => {
  it("asks the business being linked, not the active one", async () => {
    apiFetch.mockResolvedValue(new Response(JSON.stringify([KARO]), { status: 200 }));

    const sellers = await fetchHermesSellers("masvital", " karolina ", "MasVital");

    expect(sellers).toEqual([KARO]);
    expect(apiFetch).toHaveBeenCalledWith("/api/erp/vendedores?limit=20&search=karolina", {
      headers: { "X-Tenant": "masvital" },
    });
  });

  it("lists staff when there is nothing to search", () => {
    expect(hermesSellersUrl("   ")).toBe("/api/erp/vendedores?limit=20");
  });

  it("turns an offline business PC into a message that names it", async () => {
    apiFetch.mockResolvedValue(new Response("{}", { status: 503 }));

    const failure = fetchHermesSellers("motoshop", "", "MotoShop");

    await expect(failure).rejects.toBeInstanceOf(HermesSellersError);
    await expect(failure).rejects.toThrow(
      "La PC de MotoShop no está respondiendo. Escribe el NIT a mano o vuelve a intentar.",
    );
  });

  it("explains a PC that has not updated yet", () => {
    expect(hermesSellersErrorMessage(404, "MotoShop")).toBe(
      "La PC de MotoShop todavía no tiene esta búsqueda. Escribe el NIT a mano.",
    );
  });

  it("tags staff and inactive terceros", () => {
    expect(hermesSellerTags(KARO)).toEqual(["Vendedor"]);
    expect(hermesSellerTags({ ...KARO, vendedor: false, empleado: true, activo: false })).toEqual([
      "Empleado",
      "Inactivo",
    ]);
  });

  it("matches the linked NIT exactly", () => {
    const other = { ...KARO, nitter: "593126690", nombre: "OTRA PERSONA" };
    expect(findHermesSeller([other, KARO], " 59312669 ")).toBe(KARO);
    expect(findHermesSeller([other], "59312669")).toBeNull();
    expect(findHermesSeller(undefined, "59312669")).toBeNull();
  });

  it("starts the search from the cashier name, else the login", () => {
    expect(suggestedSellerSearch("  Karolina Mosquera ", "karo")).toBe("Karolina Mosquera");
    expect(suggestedSellerSearch("", "karo")).toBe("karo");
  });
});
