import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PosFacturasPage from "./page";
import * as posApi from "@/lib/api/pos";
import { ToastProvider } from "@/lib/ui/Toast";

vi.mock("@/lib/api/pos", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/api/pos")>();
  return {
    ...real,
    consultarVentasPOS: vi.fn(),
    listarComprobantesFoto: vi.fn(async () => []),
    anularVentaPOS: vi.fn(),
  };
});
const sesion = { currentTenant: "masvital", role: "admin", allowedModules: null };
vi.mock("@/lib/auth/store", () => ({
  useAuthStore: (selector: (state: typeof sesion) => unknown) => selector(sesion),
}));
vi.mock("@/lib/erp/bank", () => ({ listarVentasVerificadas: vi.fn(async () => []) }));

const VENTA: posApi.VentaPOS = {
  numfven: "4859",
  codclase: "S15",
  prefijo: "FVP",
  documento: "FVP4859",
  fecha: "2026-12-12",
  hora: "19:35",
  cliente: "PEDRO PEREZ",
  nitter: "80000001",
  vendedor: "1151970853",
  caja: "",
  formapago: "Transferencia Banco",
  total: "42500.50",
  estado: "B",
  cajero: "",
  anulada: false,
  fecha_anulacion: null,
  origen: null,
  lineas: [
    {
      numite: 1,
      codprod: "2001",
      nomdet: "Mani a granel",
      candet: "0.25",
      valuni: "170002.00",
      totdet: "42500.50",
      codbod: "BD01",
      codmed: "",
    },
  ],
  pagos: [],
};

function pagina(): JSX.Element {
  return (
    <ToastProvider>
      <PosFacturasPage />
    </ToastProvider>
  );
}

describe("Facturas del POS · respaldo de la nube", () => {
  beforeEach(() => {
    vi.mocked(posApi.consultarVentasPOS).mockReset();
  });

  it("con la PC apagada muestra las facturas del respaldo con un aviso", async () => {
    vi.mocked(posApi.consultarVentasPOS).mockResolvedValue({
      ventas: [VENTA],
      fuente: "respaldo",
      respaldo: { motivo: "sin_pc", ultima_factura: "2026-12-12T19:35", total_facturas: 1 },
    });

    render(pagina());

    expect(await screen.findByText("FVP4859")).toBeInTheDocument();
    const aviso = screen.getByTestId("aviso-respaldo");
    expect(aviso).toHaveTextContent("mostrando el respaldo de la nube");
    expect(aviso).toHaveTextContent("No distingue cuáles se hicieron en el POS web");

    fireEvent.click(screen.getByText("FVP4859"));
    expect(await screen.findByText("Mani a granel")).toBeInTheDocument();
    expect(screen.getByText(/el respaldo no\s+trae el detalle de pagos/)).toBeInTheDocument();
    expect(screen.queryByTestId("origen-4859")).not.toBeInTheDocument();
    // Anular necesita la PC encendida.
    expect(screen.queryByText("Anular factura en SgHermes")).not.toBeInTheDocument();
  });

  it("avisa cuando el respaldo tiene más facturas de las listadas", async () => {
    vi.mocked(posApi.consultarVentasPOS).mockResolvedValue({
      ventas: [VENTA],
      fuente: "respaldo",
      respaldo: { motivo: "sin_pc", ultima_factura: null, total_facturas: 250 },
    });

    render(pagina());

    expect(await screen.findByTestId("aviso-respaldo")).toHaveTextContent(
      "Se muestran las 1 más recientes de 250.",
    );
  });

  it("con la PC en vivo no muestra el aviso y deja anular", async () => {
    vi.mocked(posApi.consultarVentasPOS).mockResolvedValue({
      ventas: [{ ...VENTA, origen: "POS web", cajero: "javier", caja: "C1" }],
      fuente: "en_vivo",
      respaldo: null,
    });

    render(pagina());

    fireEvent.click(await screen.findByText("FVP4859"));
    await waitFor(() =>
      expect(screen.getByText("Anular factura en SgHermes")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("aviso-respaldo")).not.toBeInTheDocument();
  });

  it("con otro cajero elegido muestra el cajero y quién registró la venta", async () => {
    vi.mocked(posApi.consultarVentasPOS).mockResolvedValue({
      ventas: [
        {
          ...VENTA,
          origen: "POS web",
          cajero: "PAOLA ANDREA OTEGA E",
          registro: "JAVIER PORTILLA ROSERO",
          caja: "C1",
        },
        { ...VENTA, numfven: "4860", documento: "FVP4860", origen: "POS web", cajero: "javier" },
      ],
      fuente: "en_vivo",
      respaldo: null,
    });

    render(pagina());

    // Sin cambio de cajero no aparece «Registró».
    fireEvent.click(await screen.findByText("FVP4860"));
    expect(await screen.findByText("javier")).toBeInTheDocument();
    expect(screen.queryByText(/Registró:/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("FVP4859"));
    expect(await screen.findByText("PAOLA ANDREA OTEGA E")).toBeInTheDocument();
    expect(screen.getByText("Registró: JAVIER PORTILLA ROSERO")).toBeInTheDocument();
  });

  it("en vivo lista también las facturas de SgHermes, con su origen", async () => {
    vi.mocked(posApi.consultarVentasPOS).mockResolvedValue({
      ventas: [
        { ...VENTA, origen: "POS web", cajero: "javier", caja: "C1" },
        { ...VENTA, numfven: "4860", documento: "FVP4860", origen: "SgHermes" },
      ],
      fuente: "en_vivo",
      respaldo: null,
    });

    render(pagina());

    expect(await screen.findByTestId("origen-4859")).toHaveTextContent("POS web");
    expect(screen.getByTestId("origen-4860")).toHaveTextContent("SgHermes");
    expect(screen.getByText(/Todas las facturas del día/)).toBeInTheDocument();
  });

  it("un día sin facturas lo dice sin hablar sólo del POS", async () => {
    vi.mocked(posApi.consultarVentasPOS).mockResolvedValue({
      ventas: [],
      fuente: "en_vivo",
      respaldo: null,
    });

    render(pagina());

    expect(await screen.findByText("No hay facturas en ese día.")).toBeInTheDocument();
  });
});
