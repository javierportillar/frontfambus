import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { BackendSourceCard } from "./BackendSourceCard";
import * as hooks from "@/lib/api/hooks";

const authState = { currentTenant: "motoshop" as string | null };

vi.mock("@/lib/api/hooks", () => ({
  useBackendStatus: vi.fn(),
}));

vi.mock("@/lib/auth/store", () => ({
  useAuthStore: (selector: (_state: typeof authState) => unknown) => selector(authState),
}));

describe("BackendSourceCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.currentTenant = "motoshop";
  });

  it("renders loading skeleton when status is loading without cached data", () => {
    vi.mocked(hooks.useBackendStatus).mockReturnValue({
      data: undefined,
      error: undefined,
      isLoading: true,
      isValidating: false,
      mutate: vi.fn(),
    });

    const { container } = render(<BackendSourceCard />);
    expect(container.querySelectorAll(".animate-pulse, [aria-hidden='true']").length).toBeGreaterThan(0);
  });

  it("colors MasVital green, MotoShop red, and Render standby when both PCs are online", () => {
    const mutate = vi.fn();
    vi.mocked(hooks.useBackendStatus).mockReturnValue({
      data: {
        activeNode: {
          id: "motoshop",
          name: "PC MotoShop (Local)",
          url: "https://motoshop-local.fragloesja.uk",
          isPrimary: false,
        },
        currentTenant: "motoshop",
        tenantHosts: {
          motoshop: {
            id: "motoshop",
            name: "PC MotoShop (Local)",
            url: "https://motoshop-local.fragloesja.uk",
            isPrimary: false,
          },
          masvital: {
            id: "masvital",
            name: "PC MasVital (Local)",
            url: "https://masvital-local.fragloesja.uk",
            isPrimary: false,
          },
        },
        nodes: [
          {
            id: "render",
            name: "Render (Nube)",
            url: "https://api.fragloesja.uk",
            isPrimary: true,
            status: "online",
            statusCode: 200,
            latencyMs: 85,
            isActive: false,
            hostedTenants: [],
          },
          {
            id: "motoshop",
            name: "PC MotoShop (Local)",
            url: "https://motoshop-local.fragloesja.uk",
            isPrimary: false,
            status: "online",
            statusCode: 200,
            latencyMs: 15,
            isActive: true,
            hostedTenants: ["motoshop"],
            freshnessTenant: "motoshop",
            freshness: {
              status: "OK",
              backend: "duckdb",
              lagHours: 0.25,
              fileMtimeUtc: "2026-10-15T21:43:52.000Z",
              fileSizeBytes: 118239232,
            },
          },
          {
            id: "masvital",
            name: "PC MasVital (Local)",
            url: "https://masvital-local.fragloesja.uk",
            isPrimary: false,
            status: "online",
            statusCode: 200,
            latencyMs: 22,
            isActive: false,
            hostedTenants: ["masvital"],
            freshnessTenant: "masvital",
            freshness: {
              status: "WARN",
              backend: "duckdb",
              lagHours: 3.2,
              fileMtimeUtc: "2026-10-15T18:30:00.000Z",
              fileSizeBytes: 10485760,
            },
          },
        ],
        checkedAt: "2026-10-15T22:00:00.000Z",
      },
      error: undefined,
      isLoading: false,
      isValidating: false,
      mutate,
    });

    const { container } = render(<BackendSourceCard />);

    expect(screen.getByText(/Conectado activamente a:/i)).toBeInTheDocument();
    expect(container.querySelector('[data-node-id="masvital"]')).toHaveAttribute(
      "data-node-color",
      "green",
    );
    expect(container.querySelector('[data-node-id="motoshop"]')).toHaveAttribute(
      "data-node-color",
      "red",
    );
    expect(container.querySelector('[data-node-id="render"]')).toHaveAttribute(
      "data-node-color",
      "standby",
    );

    expect(screen.getByText("Alojando MasVital [DuckDB]")).toBeInTheDocument();
    expect(screen.getByText("Alojando MotoShop [DuckDB]")).toBeInTheDocument();
    expect(screen.getByText("En espera (Standby)")).toBeInTheDocument();
    expect(screen.getByText(/Al día/i)).toBeInTheDocument();

    const refreshBtn = screen.getByRole("button", { name: /actualizar/i });
    fireEvent.click(refreshBtn);
    expect(mutate).toHaveBeenCalledTimes(1);
  });

  it("colors surviving PC blue and offline PC gray when one PC fails over", () => {
    authState.currentTenant = "masvital";

    vi.mocked(hooks.useBackendStatus).mockReturnValue({
      data: {
        activeNode: {
          id: "motoshop",
          name: "PC MotoShop (Local)",
          url: "https://motoshop-local.fragloesja.uk",
          isPrimary: false,
        },
        currentTenant: "masvital",
        tenantHosts: {
          motoshop: {
            id: "motoshop",
            name: "PC MotoShop (Local)",
            url: "https://motoshop-local.fragloesja.uk",
            isPrimary: false,
          },
          masvital: {
            id: "motoshop",
            name: "PC MotoShop (Local)",
            url: "https://motoshop-local.fragloesja.uk",
            isPrimary: false,
          },
        },
        nodes: [
          {
            id: "render",
            name: "Render (Nube)",
            url: "https://api.fragloesja.uk",
            isPrimary: true,
            status: "suspended",
            statusCode: 503,
            latencyMs: 140,
            isActive: false,
            hostedTenants: [],
          },
          {
            id: "motoshop",
            name: "PC MotoShop (Local)",
            url: "https://motoshop-local.fragloesja.uk",
            isPrimary: false,
            status: "online",
            statusCode: 200,
            latencyMs: 18,
            isActive: true,
            hostedTenants: ["masvital", "motoshop"],
          },
          {
            id: "masvital",
            name: "PC MasVital (Local)",
            url: "https://masvital-local.fragloesja.uk",
            isPrimary: false,
            status: "offline",
            statusCode: null,
            latencyMs: null,
            isActive: false,
            hostedTenants: [],
          },
        ],
        checkedAt: "2026-10-15T18:00:00.000Z",
      },
      error: undefined,
      isLoading: false,
      isValidating: false,
      mutate: vi.fn(),
    });

    const { container } = render(<BackendSourceCard />);

    expect(container.querySelector('[data-node-id="motoshop"]')).toHaveAttribute(
      "data-node-color",
      "blue",
    );
    expect(container.querySelector('[data-node-id="masvital"]')).toHaveAttribute(
      "data-node-color",
      "gray",
    );
    expect(container.querySelector('[data-node-id="render"]')).toHaveAttribute(
      "data-node-color",
      "gray",
    );

    expect(screen.getByText("MotoShop + MasVital")).toBeInTheDocument();
    expect(screen.getByText("Atendiendo ambos [DuckDB]")).toBeInTheDocument();
    expect(screen.getByText("MasVital respaldado en PC MotoShop (Local)")).toBeInTheDocument();
    expect(screen.getAllByText("Suspendido [503]").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Apagado").length).toBeGreaterThanOrEqual(1);
  });

  it("colors Render blue and both local PCs gray when both PCs are offline", () => {
    vi.mocked(hooks.useBackendStatus).mockReturnValue({
      data: {
        activeNode: {
          id: "render",
          name: "Render (Nube)",
          url: "https://api.fragloesja.uk",
          isPrimary: true,
        },
        currentTenant: "motoshop",
        tenantHosts: {
          motoshop: {
            id: "render",
            name: "Render (Nube)",
            url: "https://api.fragloesja.uk",
            isPrimary: true,
          },
          masvital: {
            id: "render",
            name: "Render (Nube)",
            url: "https://api.fragloesja.uk",
            isPrimary: true,
          },
        },
        nodes: [
          {
            id: "render",
            name: "Render (Nube)",
            url: "https://api.fragloesja.uk",
            isPrimary: true,
            status: "online",
            statusCode: 200,
            latencyMs: 90,
            isActive: true,
            deployedCommit: "7e7dfe12",
            hostedTenants: ["masvital", "motoshop"],
          },
          {
            id: "motoshop",
            name: "PC MotoShop (Local)",
            url: "https://motoshop-local.fragloesja.uk",
            isPrimary: false,
            status: "offline",
            statusCode: null,
            latencyMs: null,
            isActive: false,
            hostedTenants: [],
          },
          {
            id: "masvital",
            name: "PC MasVital (Local)",
            url: "https://masvital-local.fragloesja.uk",
            isPrimary: false,
            status: "offline",
            statusCode: null,
            latencyMs: null,
            isActive: false,
            hostedTenants: [],
          },
        ],
        checkedAt: "2026-10-15T18:00:00.000Z",
      },
      error: undefined,
      isLoading: false,
      isValidating: false,
      mutate: vi.fn(),
    });

    const { container } = render(<BackendSourceCard />);

    expect(container.querySelector('[data-node-id="render"]')).toHaveAttribute(
      "data-node-color",
      "blue",
    );
    expect(container.querySelector('[data-node-id="masvital"]')).toHaveAttribute(
      "data-node-color",
      "gray",
    );
    expect(container.querySelector('[data-node-id="motoshop"]')).toHaveAttribute(
      "data-node-color",
      "gray",
    );

    expect(screen.getByText("Respaldo nube: ambos")).toBeInTheDocument();
    expect(screen.getByText("MasVital respaldado en Render (Nube)")).toBeInTheDocument();
    expect(screen.getByText("MotoShop respaldado en Render (Nube)")).toBeInTheDocument();

    expect(screen.getByText("Commit de la API en la nube")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "7e7dfe12" })).toHaveAttribute(
      "href",
      "https://github.com/javierportillar/motoshopData/commit/7e7dfe12",
    );
    expect(screen.getAllByText("PC fuera de línea")).toHaveLength(2);
  });
});
