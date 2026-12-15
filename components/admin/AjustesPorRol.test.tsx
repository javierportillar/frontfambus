import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";

const apiFetch = vi.fn();
const apiFetchJson = vi.fn();
vi.mock("@/lib/api/client", () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
  apiFetchJson: (...args: unknown[]) => apiFetchJson(...args),
}));

import { AjustesPorRol } from "./AjustesPorRol";

function pintar(): void {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AjustesPorRol />
    </SWRConfig>,
  );
}

beforeEach(() => {
  apiFetch.mockReset();
  apiFetchJson.mockReset();
  apiFetchJson.mockResolvedValue({ gerente: { ve_margen: true }, vendedor: { ve_margen: true } });
});

describe("Ajustes por rol", () => {
  it("apaga el margen de los vendedores y lo guarda", async () => {
    apiFetch.mockResolvedValue(
      new Response(JSON.stringify({ gerente: { ve_margen: true }, vendedor: { ve_margen: false } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    pintar();

    const vendedor = await screen.findByRole("switch", { name: "Vendedor" });
    expect(vendedor.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(vendedor);

    await waitFor(() =>
      expect(screen.getByRole("switch", { name: "Vendedor" }).getAttribute("aria-checked")).toBe("false"),
    );
    const [url, init] = apiFetch.mock.calls[0]!;
    expect(url).toBe("/api/admin/ajustes-roles");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body)).toEqual({
      gerente: { ve_margen: true },
      vendedor: { ve_margen: false },
    });
    expect(screen.getByRole("switch", { name: "Gerencia" }).getAttribute("aria-checked")).toBe("true");
  });

  it("si no se guarda lo dice y deja el ajuste como estaba", async () => {
    apiFetch.mockResolvedValue(
      new Response(JSON.stringify({ detail: "No se pudo guardar el ajuste. Reintenta en unos segundos." }), {
        status: 503,
        headers: { "content-type": "application/json" },
      }),
    );
    pintar();

    fireEvent.click(await screen.findByRole("switch", { name: "Gerencia" }));

    expect((await screen.findByRole("alert")).textContent).toMatch(/no se pudo guardar/i);
    expect(screen.getByRole("switch", { name: "Gerencia" }).getAttribute("aria-checked")).toBe("true");
  });
});
