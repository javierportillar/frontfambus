import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { usePOSStore } from "@/lib/pos/store";
import { useBankVerification } from "@/lib/api/hooks";
import { submitSale, subirComprobanteFoto } from "@/lib/api/pos";
import {
  BankNodeError,
  createBankVerification,
  guardarVerificacionVenta,
  listBankCandidates,
  type BankCandidato,
  type BankJob,
} from "@/lib/erp/bank";
import { ErpApiError } from "@/lib/erp/errors";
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

const CANDIDATO_UNICO: BankCandidato = {
  id: "cand-1",
  valor: "476000.00",
  pagadorNombre: "CRISTOPHER BENAMIDES P",
  referencia: "0092055984",
  fecha: "2026-10-21",
};

const CANDIDATO_B: BankCandidato = {
  id: "cand-2",
  valor: "476000.00",
  pagadorNombre: "OTRO PAGADOR",
  referencia: "0092055999",
  fecha: "2026-10-21",
};

/** Jobs que devuelve el hook según el `job_id` que el componente está sondeando. */
const jobsPorId: Record<string, BankJob> = {};

function abrirModal(cliente?: { name: string; nit: string }): void {
  usePOSStore.setState({
    isPaymentModalOpen: true,
    cart: [
      {
        id: "OIL-1",
        product: {
          sku: "OIL-1",
          name: "Aceite Castrol 20W50",
          price: 400000,
          vatPct: 19,
        },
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
    customer: cliente
      ? {
          id: `nit-${cliente.nit}`,
          name: cliente.name,
          nit: cliente.nit,
          phone: "",
          email: "",
          address: "",
          city: "",
        }
      : {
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

function elegirTransferencia(): void {
  fireEvent.click(screen.getByRole("button", { name: /Transferencia/ }));
}

function verificar(): void {
  fireEvent.click(screen.getByRole("button", { name: /Verificar/ }));
}

/** El hook devuelve este error mientras se sondea un job. */
function simularErrorDePoll(error: unknown): void {
  vi.mocked(useBankVerification).mockImplementation(
    (jobId: string | null) =>
      ({
        data: jobId ? jobsPorId[jobId] : undefined,
        error: jobId ? error : undefined,
        isLoading: false,
        mutate: vi.fn(),
      }) as unknown as ReturnType<typeof useBankVerification>,
  );
}

function iniciarJobDeVerificacion(jobId: string): void {
  vi.mocked(createBankVerification).mockResolvedValue({
    job_id: jobId,
    estado: "en_cola",
    expira_en: FUTURO,
    error: null,
  });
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
  vi.mocked(guardarVerificacionVenta).mockReset();
  vi.mocked(guardarVerificacionVenta).mockResolvedValue(true);
  vi.mocked(listBankCandidates).mockReset();
  vi.mocked(subirComprobanteFoto).mockReset();
  vi.mocked(subirComprobanteFoto).mockResolvedValue(true);
  vi.mocked(submitSale).mockReset();
  vi.mocked(submitSale).mockResolvedValue({
    success: true,
    offline: false,
    sale: { id: "sale-1" },
    numfven: "4801",
    codclase: "S15",
  } as unknown as ReturnType<typeof submitSale> extends never
    ? never
    : Awaited<ReturnType<typeof submitSale>>);

  usePOSStore.setState({
    isPaymentModalOpen: false,
    cobros: [],
    pausaBancaria: {},
    cart: [],
    customer: {
      id: "CF-222222222",
      name: "Consumidor Final",
      nit: "222222222",
    },
    lastSale: null,
    isReceiptOpen: false,
  });
});

describe("PaymentModal · verificación bancaria", () => {
  it("test_prellena_pagador_y_referencia_con_el_candidato_unico", async () => {
    jobsPorId["job-1"] = {
      job_id: "job-1",
      estado: "resuelto",
      expira_en: FUTURO,
      error: null,
      resultado: { candidato: CANDIDATO_UNICO },
    };
    vi.mocked(createBankVerification).mockResolvedValue({
      job_id: "job-1",
      estado: "en_cola",
      expira_en: FUTURO,
      error: null,
    });

    abrirModal();
    render(<PaymentModal />);
    elegirTransferencia();
    verificar();

    await waitFor(() => {
      expect(screen.getByTestId("bank-verification-confirmation")).toBeInTheDocument();
    });
    expect(screen.getByText("0092055984")).toBeInTheDocument();
    expect(usePOSStore.getState().customer.name).toBe(
      "CRISTOPHER BENAMIDES P",
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("test_modulo_transferencia_solo_muestra_verificar_y_foto_opcional", () => {
    abrirModal();
    render(<PaymentModal />);
    elegirTransferencia();

    expect(
      screen.getByRole("button", { name: "Verificar transacción" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Tomar \/ subir foto \(opcional\)/ }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Asistente Comprobante QR/)).toBeNull();
    expect(document.querySelector("#refInput")).toBeNull();
  });

  it("test_el_prellenado_no_publica_el_pago", async () => {
    jobsPorId["job-1"] = {
      job_id: "job-1",
      estado: "resuelto",
      expira_en: FUTURO,
      error: null,
      resultado: { candidato: CANDIDATO_UNICO },
    };
    vi.mocked(createBankVerification).mockResolvedValue({
      job_id: "job-1",
      estado: "en_cola",
      expira_en: FUTURO,
      error: null,
    });

    abrirModal();
    render(<PaymentModal />);
    elegirTransferencia();
    verificar();

    await waitFor(() => {
      expect(screen.getByTestId("bank-verification-confirmation")).toBeInTheDocument();
    });
    expect(vi.mocked(submitSale)).not.toHaveBeenCalled();
  });

  it("test_sin_candidato_los_campos_quedan_vacios_y_sin_error", async () => {
    jobsPorId["job-1"] = {
      job_id: "job-1",
      estado: "sin_coincidencia",
      expira_en: FUTURO,
      error: null,
      resultado: { candidato: null },
    };
    vi.mocked(createBankVerification).mockResolvedValue({
      job_id: "job-1",
      estado: "en_cola",
      expira_en: FUTURO,
      error: null,
    });

    abrirModal();
    render(<PaymentModal />);
    elegirTransferencia();
    verificar();

    await waitFor(() => {
      expect(
        screen.getByText(/No entró un pago de \$.*476\.000 hoy/),
      ).toBeInTheDocument();
    });
    expect(usePOSStore.getState().customer.name).toBe("Consumidor Final");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("test_con_dos_candidatos_el_operador_elige_uno", async () => {
    jobsPorId["job-1"] = {
      job_id: "job-1",
      estado: "ambiguo",
      expira_en: FUTURO,
      error: null,
      resultado: { candidato: null, candidatos: [CANDIDATO_UNICO, CANDIDATO_B] },
    };
    vi.mocked(createBankVerification).mockResolvedValue({
      job_id: "job-1",
      estado: "en_cola",
      expira_en: FUTURO,
      error: null,
    });
    vi.mocked(listBankCandidates).mockResolvedValue({
      ambiguo: true,
      ventana: { desde: "2026-10-21", hasta: "2026-10-21" },
      candidatos: [CANDIDATO_UNICO, CANDIDATO_B],
      ultimaIngestaAt: "2026-10-21T12:00:00",
    });

    abrirModal();
    render(<PaymentModal />);
    elegirTransferencia();
    verificar();

    const elegir = await screen.findByRole("button", {
      name: /OTRO PAGADOR/,
    });

    fireEvent.click(elegir);

    await waitFor(() => {
      expect(usePOSStore.getState().customer.name).toBe("OTRO PAGADOR");
    });

    fireEvent.click(screen.getByRole("button", { name: /Cobrar/ }));
    await waitFor(() => {
      expect(vi.mocked(submitSale)).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(submitSale).mock.calls[0]?.[0]?.payments[0]?.reference).toBe("0092055999");
    expect(vi.mocked(guardarVerificacionVenta)).toHaveBeenCalledWith(
      expect.objectContaining({
        codClase: "S15",
        numDocumento: "4801",
        estado: "verificado",
        pagador: CANDIDATO_B.pagadorNombre,
        referencia: CANDIDATO_B.referencia,
      }),
    );
  });

  it("test_el_nombre_del_pagador_queda_solo_en_la_venta_verificada", async () => {
    jobsPorId["job-1"] = {
      job_id: "job-1",
      estado: "resuelto",
      expira_en: FUTURO,
      error: null,
      resultado: { candidato: CANDIDATO_UNICO },
    };
    iniciarJobDeVerificacion("job-1");

    abrirModal();
    render(<PaymentModal />);
    elegirTransferencia();
    verificar();

    await waitFor(() => {
      expect(usePOSStore.getState().customer.name).toBe("CRISTOPHER BENAMIDES P");
    });

    fireEvent.click(screen.getByRole("button", { name: /Cobrar/ }));
    await waitFor(() => {
      expect(vi.mocked(submitSale)).toHaveBeenCalledTimes(1);
    });
    // La factura verificada sí va a nombre del pagador...
    expect(vi.mocked(submitSale).mock.calls[0]?.[0]?.customer).toMatchObject({
      name: "CRISTOPHER BENAMIDES P",
      nit: "222222222",
    });
    // ...pero la siguiente venta vuelve a Consumidor Final.
    await waitFor(() => {
      expect(usePOSStore.getState().isPaymentModalOpen).toBe(false);
    });
    expect(usePOSStore.getState().customer).toMatchObject({
      name: "Consumidor Final",
      nit: "222222222",
    });
  });

  it("test_cancelar_el_cobro_quita_el_nombre_del_pagador", async () => {
    jobsPorId["job-1"] = {
      job_id: "job-1",
      estado: "resuelto",
      expira_en: FUTURO,
      error: null,
      resultado: { candidato: CANDIDATO_UNICO },
    };
    iniciarJobDeVerificacion("job-1");

    abrirModal();
    render(<PaymentModal />);
    elegirTransferencia();
    verificar();

    await waitFor(() => {
      expect(usePOSStore.getState().customer.name).toBe("CRISTOPHER BENAMIDES P");
    });

    fireEvent.click(screen.getByRole("button", { name: /Volver al carrito/ }));

    await waitFor(() => {
      expect(usePOSStore.getState().customer.name).toBe("Consumidor Final");
    });
    expect(vi.mocked(submitSale)).not.toHaveBeenCalled();
  });

  it("test_un_cliente_elegido_antes_de_verificar_se_conserva_al_cerrar", async () => {
    jobsPorId["job-1"] = {
      job_id: "job-1",
      estado: "resuelto",
      expira_en: FUTURO,
      error: null,
      resultado: { candidato: CANDIDATO_UNICO },
    };
    iniciarJobDeVerificacion("job-1");

    abrirModal({ nit: "900123456", name: "TALLER EL PISTON SAS" });
    render(<PaymentModal />);
    elegirTransferencia();
    verificar();

    await waitFor(() => {
      expect(screen.getByTestId("bank-verification-confirmation")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /Volver al carrito/ }));

    await waitFor(() => {
      expect(usePOSStore.getState().isPaymentModalOpen).toBe(false);
    });
    expect(usePOSStore.getState().customer).toMatchObject({
      name: "TALLER EL PISTON SAS",
      nit: "900123456",
    });
  });

  it("test_foto_opcional_se_adjunta_y_se_sube_al_cobrar", async () => {
    abrirModal();
    render(<PaymentModal />);
    elegirTransferencia();

    const input = screen.getByTestId("pos-transfer-photo-input") as HTMLInputElement;
    const foto = new File([new Uint8Array([0xff, 0xd8, 0xff])], "recibo.jpg", {
      type: "image/jpeg",
    });
    fireEvent.change(input, { target: { files: [foto] } });

    await waitFor(() => {
      expect(screen.getByTestId("pos-transfer-photo-preview")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /Cobrar/ }));

    await waitFor(() => {
      expect(vi.mocked(submitSale)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(subirComprobanteFoto)).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(subirComprobanteFoto).mock.calls[0]?.[0]).toMatchObject({
      codClase: "S15",
      numDocumento: "4801",
      contentType: "image/jpeg",
    });
  });

  it("test_la_referencia_del_candidato_resuelto_se_envia_al_confirmar", async () => {
    jobsPorId["job-1"] = {
      job_id: "job-1",
      estado: "resuelto",
      expira_en: FUTURO,
      error: null,
      resultado: { candidato: CANDIDATO_UNICO },
    };
    vi.mocked(createBankVerification).mockResolvedValue({
      job_id: "job-1",
      estado: "en_cola",
      expira_en: FUTURO,
      error: null,
    });

    abrirModal();
    render(<PaymentModal />);
    elegirTransferencia();
    verificar();

    await waitFor(() => {
      expect(screen.getByTestId("bank-verification-confirmation")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /Cobrar/ }));

    await waitFor(() => {
      expect(vi.mocked(submitSale)).toHaveBeenCalledTimes(1);
    });
    const payload = vi.mocked(submitSale).mock.calls[0]?.[0];
    expect(payload?.payments[0]?.reference).toBe("0092055984");
    expect(vi.mocked(subirComprobanteFoto)).not.toHaveBeenCalled();
    expect(vi.mocked(guardarVerificacionVenta)).toHaveBeenCalledWith(
      expect.objectContaining({
        codClase: "S15",
        numDocumento: "4801",
        estado: "verificado",
        jobId: "job-1",
        pagador: CANDIDATO_UNICO.pagadorNombre,
        referencia: CANDIDATO_UNICO.referencia,
      }),
    );
  });

  it("test_el_boton_verificar_muestra_el_mensaje_de_otp_del_nodo", async () => {
    jobsPorId["job-1"] = {
      job_id: "job-1",
      estado: "esperando_otp",
      expira_en: FUTURO,
      error: null,
    };
    vi.mocked(createBankVerification).mockResolvedValue({
      job_id: "job-1",
      estado: "en_cola",
      expira_en: FUTURO,
      error: null,
    });

    abrirModal();
    render(<PaymentModal />);
    elegirTransferencia();
    verificar();

    await waitFor(() => {
      expect(
        screen.getByText(
          "El banco pide un código: ingrésalo en la consola del nodo local",
        ),
      ).toBeInTheDocument();
    });
    // El código NUNCA se pide en el navegador: no hay campo para escribirlo.
    expect(
      screen.queryByLabelText(/c[oó]digo/i),
    ).toBeNull();
    expect(
      document.querySelector('input[placeholder*="código" i]'),
    ).toBeNull();
  });

  it("test_un_503_no_bloquea_el_cobro_de_la_venta", async () => {
    vi.mocked(createBankVerification).mockRejectedValue(
      new BankNodeError(
        503,
        "scraper_no_habilitado",
        "Este nodo no tiene el scraper del banco habilitado.",
      ),
    );

    abrirModal();
    render(<PaymentModal />);
    elegirTransferencia();
    verificar();

    expect(await screen.findByRole("alert")).toBeInTheDocument();

    const cobrarBtn = screen.getByRole("button", { name: /Cobrar/ });
    expect(cobrarBtn).toBeEnabled();
    fireEvent.click(cobrarBtn);

    await waitFor(() => {
      expect(vi.mocked(submitSale)).toHaveBeenCalledTimes(1);
    });
  });

  it("test_verificar_envia_modo_pago_con_el_cliente_y_sin_factura_id", async () => {
    vi.mocked(createBankVerification).mockResolvedValue({
      job_id: "job-pago",
      estado: "en_cola",
      expira_en: FUTURO,
      error: null,
    });

    abrirModal({ name: "VALERIA CASTRILLON", nit: "900123456" });
    render(<PaymentModal />);
    elegirTransferencia();
    verificar();

    await waitFor(() => {
      expect(vi.mocked(createBankVerification)).toHaveBeenCalledTimes(1);
    });
    const input = vi.mocked(createBankVerification).mock.calls[0]?.[0];
    expect(input).toEqual({
      valor: 476000,
      nitter: "900123456",
      nombreEsperado: "VALERIA CASTRILLON",
    });
    expect(input).not.toHaveProperty("facturaId");
  });

  it("test_verificar_no_envia_el_nit_placeholder_de_consumidor_final", async () => {
    vi.mocked(createBankVerification).mockResolvedValue({
      job_id: "job-consumidor-final",
      estado: "en_cola",
      expira_en: FUTURO,
      error: null,
    });

    abrirModal({ name: "CONSUMIDOR FINAL", nit: "222222222" });
    render(<PaymentModal />);
    elegirTransferencia();
    verificar();

    await waitFor(() => {
      expect(vi.mocked(createBankVerification)).toHaveBeenCalledTimes(1);
    });
    const input = vi.mocked(createBankVerification).mock.calls[0]?.[0];
    expect(input?.nitter).toBeUndefined();
    expect(input?.nombreEsperado).toBe("CONSUMIDOR FINAL");
    expect(input).not.toHaveProperty("facturaId");
  });

  it("test_un_poll_job_no_encontrado_avisa_y_detiene_el_spinner", async () => {
    iniciarJobDeVerificacion("job-perdido");
    simularErrorDePoll(
      new ErpApiError(404, {
        message: "El job todavía no está disponible en este nodo.",
        fields: {},
        code: "job_no_encontrado",
      }),
    );

    abrirModal();
    render(<PaymentModal />);
    elegirTransferencia();
    verificar();

    expect(
      await screen.findByText(
        "La verificación se perdió en el nodo. Vuelve a verificar.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Consultando el banco…" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Verificar transacción" }),
    ).toBeEnabled();
  });

  it("test_un_poll_con_scraper_no_habilitado_muestra_su_mensaje", async () => {
    iniciarJobDeVerificacion("job-sin-scraper");
    simularErrorDePoll(
      new BankNodeError(
        503,
        "scraper_no_habilitado",
        "Este nodo no tiene el scraper del banco habilitado.",
      ),
    );

    abrirModal();
    render(<PaymentModal />);
    elegirTransferencia();
    verificar();

    expect(
      await screen.findByText("Este nodo no verifica transferencias."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Verificar transacción" }),
    ).toBeEnabled();
  });

  it("test_un_poll_con_codigo_desconocido_muestra_el_mensaje_generico", async () => {
    iniciarJobDeVerificacion("job-error-raro");
    simularErrorDePoll(new Error("fetch failed"));

    abrirModal();
    render(<PaymentModal />);
    elegirTransferencia();
    verificar();

    expect(
      await screen.findByText("No se pudo verificar la transferencia."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Consultando el banco…" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Verificar transacción" }),
    ).toBeEnabled();
  });

  it("test_un_job_expirado_muestra_el_motivo", async () => {
    jobsPorId["job-expirado"] = {
      job_id: "job-expirado",
      estado: "expirado",
      expira_en: FUTURO,
      error: "expirado",
    };
    iniciarJobDeVerificacion("job-expirado");

    abrirModal();
    render(<PaymentModal />);
    elegirTransferencia();
    verificar();

    expect(
      await screen.findByText(
        "La verificación tardó demasiado tiempo. Vuelve a intentar.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/código:/)).toBeNull();
  });
});
