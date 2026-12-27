"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useId, useTransition } from "react";
import { useSWRConfig } from "swr";
import {
  MAX_VENTAS_ABIERTAS,
  clienteDeVenta,
  documentoDeVenta,
  lineasDeVenta,
  usePOSStore,
} from "@/lib/pos/store";
import { nombreDeVenta } from "./VentasAbiertas";
import { BankDiagnosticoPanel } from "@/components/sales/BankDiagnosticoPanel";
import { BANK_VERIFICATION_POLL_MS, useBankVerification } from "@/lib/api/hooks";
import {
  createBankVerification,
  listBankCandidates,
  guardarVerificacionVenta,
  esEstadoFinal,
  resultadoDelJob,
  mensajeDeErrorDeVerificacion,
  type BankCandidato,
  type BankDiagnosticoCorrida,
} from "@/lib/erp/bank";
import {
  formatSpanishDayMonth,
  formatSpanishLongDate,
  formatoDuracionVerificacion,
  reviewedMovementsNote,
  etiquetaPasoProgreso,
} from "@/lib/erp/bankPresentation";
import { submitSale, saveCashSession, subirComprobanteFoto } from "@/lib/api/pos";
import { formatMoneyFull } from "@/lib/format/currency";
import {
  calculateCartTotals,
  calculateChange,
  calculateSplitPayments,
} from "@/lib/pos/calculations";
import { sanitizeBancolombiaReference } from "@/lib/pos/bancolombia";
import {
  prepararFotoComprobante,
  type ComprobanteFotoPreparada,
} from "@/lib/pos/imageCompression";
import { clienteParaVenta, type ClientePOS } from "@/lib/pos/clientes";
import { SelectorCliente } from "./SelectorCliente";
import { etiquetaTipnit } from "@/lib/erp/tiposDocumento";
import { DEFAULT_CUSTOMER, documentoHabilitado } from "@/lib/pos/types";
import type { Customer, PaymentMethod, PaymentEntry, SalePayload } from "@/lib/pos/types";
import { useToastOptional } from "@/lib/ui/Toast";

interface PaymentModalProps {
  tenant?: string;
  cashierName?: string;
  /**
   * NIT del cajero elegido en la caja (`cajero_nit`); sin él, la venta sale
   * con el usuario con sesión.
   */
  cajeroNit?: string | null;
  /** Nombre del usuario con sesión, por si la PC no aplica el cajero elegido. */
  cajeroSesion?: string;
  onSaleComplete?: (sale: SalePayload) => void;
  /**
   * Venta que cobra este diálogo. Con `ventaId` el cobro se puede minimizar:
   * mientras la caja atiende otra venta queda como una tarjeta con su estado
   * (la verificación bancaria sigue avanzando) y vuelve tal cual al abrirlo.
   * Sin `ventaId` cobra la venta visible y sólo existe mientras está abierto.
   */
  ventaId?: string;
}

/** TTL del job de verificación: pasado este tiempo no se sondea más. */
const BANK_VERIFICATION_TIMEOUT_MS = 300_000;
const BANK_VERIFICATION_FAST_POLL_MS = 600;
const BANK_VERIFICATION_FAST_POLL_WINDOW_SECONDS = 10;

/** NITs de consumidor final: el backend los oculta y no son señal de match. */
const NITS_CONSUMIDOR_FINAL = new Set(["222222222", "222222222222"]);


/** Códigos que congelan nuevos intentos: reintentar sólo suma accesos al banco. */
const CODIGOS_PAUSA_BANCARIA = new Set(["banco_pide_esperar", "acceso_en_pausa"]);

function esErrorDePausaBancaria(codigo: string | null | undefined): boolean {
  return typeof codigo === "string" && CODIGOS_PAUSA_BANCARIA.has(codigo);
}

interface MetodoPagoInfo {
  id: PaymentMethod;
  /** Nombre corto en la tarjeta de "Una forma de pago". */
  etiqueta: string;
  /** Nombre en el reparto de "Varias formas de pago". */
  nombre: string;
  /** Código de la forma de pago en sgHermes. */
  codigo: string;
  icono: string;
  /** Color del tramo en la barra de reparto. */
  barra: string;
  /** Punto de color que liga cada fila con su tramo de la barra. */
  punto: string;
  /** Texto de ayuda para la referencia del pago. */
  ayudaReferencia: string;
}

const METODOS_PAGO: readonly MetodoPagoInfo[] = [
  {
    id: "EFECTIVO",
    etiqueta: "Efectivo",
    nombre: "Efectivo",
    codigo: "F01",
    icono: "💵",
    barra: "bg-emerald-500",
    punto: "bg-emerald-500",
    ayudaReferencia: "Opcional",
  },
  {
    id: "DATAFONO",
    etiqueta: "Datáfono / Tarjeta",
    nombre: "Datáfono / Tarjeta",
    codigo: "F03",
    icono: "💳",
    barra: "bg-sky-500",
    punto: "bg-sky-500",
    ayudaReferencia: "N.º de aprobación o voucher",
  },
  {
    id: "TRANSFERENCIA",
    etiqueta: "Transferencia",
    nombre: "Transferencia / Banco",
    codigo: "F07",
    icono: "📱",
    barra: "bg-violet-500",
    punto: "bg-violet-500",
    ayudaReferencia: "Ej. Ref 0092055984",
  },
  {
    id: "CREDITO",
    etiqueta: "A Crédito",
    nombre: "Crédito / Cartera",
    codigo: "F10",
    icono: "📝",
    barra: "bg-amber-500",
    punto: "bg-amber-500",
    ayudaReferencia: "Opcional",
  },
];

const METODO_POR_ID = Object.fromEntries(
  METODOS_PAGO.map((m) => [m.id, m]),
) as Record<PaymentMethod, MetodoPagoInfo>;

function metodoPago(id: PaymentMethod): MetodoPagoInfo {
  return METODO_POR_ID[id] ?? METODO_POR_ID.EFECTIVO;
}

const formatoCantidad = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 });

export function PaymentModal({
  tenant = "motoshop",
  cashierName = "Cajero Principal",
  cajeroNit = null,
  cajeroSesion,
  onSaleComplete,
  ventaId: ventaIdFijo,
}: PaymentModalProps): JSX.Element | null {
  const { mutate } = useSWRConfig();
  const toast = useToastOptional();
  const ventaActivaId = usePOSStore((s) => s.ventaActivaId);
  // Con `ventaId` este cobro es de esa venta aunque la caja muestre otra.
  const ventaId = ventaIdFijo ?? ventaActivaId;
  const minimizable = ventaIdFijo !== undefined;
  const isPaymentModalOpen = usePOSStore((s) => s.isPaymentModalOpen);
  // En pantalla: el cobro abierto de la venta visible. Si no, está minimizado.
  const visible = isPaymentModalOpen && ventaId === ventaActivaId;
  // Un cobro con `ventaId` existe (montado) mientras está abierto.
  const cobroAbierto = minimizable || isPaymentModalOpen;
  const closePaymentModal = usePOSStore((s) => s.closePaymentModal);
  const minimizarCobro = usePOSStore((s) => s.minimizarCobro);
  const cambiarVenta = usePOSStore((s) => s.cambiarVenta);
  const cart = usePOSStore((s) => lineasDeVenta(s, ventaId));
  const customer = usePOSStore((s) => clienteDeVenta(s, ventaId));
  const numeroVenta = usePOSStore(
    (s) => s.ventas.find((v) => v.id === ventaId)?.numero ?? null,
  );
  const setClienteDeVenta = usePOSStore((s) => s.setClienteDeVenta);
  const documentType = usePOSStore((s) => documentoDeVenta(s, ventaId));
  const setDocumentType = usePOSStore((s) => s.setDocumentType);
  const session = usePOSStore((s) => s.session);
  const recordSaleInSession = usePOSStore((s) => s.recordSaleInSession);
  const setLastSale = usePOSStore((s) => s.setLastSale);
  const openReceipt = usePOSStore((s) => s.openReceipt);
  const cerrarVentaCobrada = usePOSStore((s) => s.cerrarVentaCobrada);
  const bancoEnPausa = usePOSStore((s) => Boolean(s.pausaBancaria[tenant]));
  const marcarPausaBancaria = usePOSStore((s) => s.marcarPausaBancaria);

  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cashInputRef = useRef<HTMLInputElement>(null);
  const splitAmountInputRef = useRef<HTMLInputElement>(null);

  const totals = useMemo(() => calculateCartTotals(cart), [cart]);
  const nombreVenta =
    numeroVenta !== null ? nombreDeVenta({ numero: numeroVenta, customer }) : customer.name;

  // Estado del pago
  const [selectedMethod, setSelectedMethod] = useState<PaymentMethod>("EFECTIVO");
  const [cashReceived, setCashReceived] = useState<number>(0);
  const [reference, setReference] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Modo de pago: Una forma de pago vs Varias formas de pago (sgHermes)
  const [paymentMode, setPaymentMode] = useState<"UNA_FORMA" | "VARIAS_FORMAS">("UNA_FORMA");

  // Pagos divididos / múltiples (Varias formas de pago - sgHermes)
  const [splitPayments, setSplitPayments] = useState<PaymentEntry[]>([]);
  const [newSplitMethod, setNewSplitMethod] = useState<PaymentMethod>("EFECTIVO");
  const [newSplitAmount, setNewSplitAmount] = useState<number>(totals.total);
  const [newSplitReference, setNewSplitReference] = useState("");

  // Edición rápida de cliente
  const [isEditingCustomer, setIsEditingCustomer] = useState(false);
  const [avisoCliente, setAvisoCliente] = useState<string | null>(null);

  // Foto opcional del comprobante de transferencia
  const [receiptPhoto, setReceiptPhoto] = useState<ComprobanteFotoPreparada | null>(null);
  const [isPreparingPhoto, setIsPreparingPhoto] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);

  // Verificación bancaria contra el nodo local (el scrape vive fuera del request)
  const [bankJobId, setBankJobId] = useState<string | null>(null);
  const [bankCandidateList, setBankCandidateList] = useState<BankCandidato[] | null>(null);
  const [selectedBankCandidate, setSelectedBankCandidate] = useState<BankCandidato | null>(null);
  const [bankStartError, setBankStartError] = useState<string | null>(null);
  const [bankTimedOut, setBankTimedOut] = useState(false);
  const [bankConsultedOn, setBankConsultedOn] = useState<Date | null>(null);
  const [isVerifyingBank, setIsVerifyingBank] = useState(false);
  const [verifyingAmount, setVerifyingAmount] = useState<number>(0);
  const [bankVerifyStartedAt, setBankVerifyStartedAt] = useState<number | null>(null);
  const [bankElapsedSeconds, setBankElapsedSeconds] = useState(0);
  const [bankDurationSeconds, setBankDurationSeconds] = useState<number | null>(null);
  const [lastBankDiagnostico, setLastBankDiagnostico] =
    useState<BankDiagnosticoCorrida | null>(null);
  const [lastBankFalloPrevio, setLastBankFalloPrevio] = useState<{
    error: string;
    duracionSegundos?: number;
    diagnostico?: BankDiagnosticoCorrida;
  } | null>(null);
  const bankTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const customerDirtyRef = useRef(false);
  const appliedCandidateRef = useRef<string | null>(null);
  /**
   * Cliente que había antes de que la verificación bancaria pusiera el nombre
   * del pagador. Ese nombre vale sólo para la venta verificada: al cerrar el
   * cobro (vendida o cancelada) el carrito vuelve a este cliente, para que la
   * siguiente factura con NIT 222222222 no salga a nombre del pagador.
   */
  const clienteAntesDelPagadorRef = useRef<{
    original: Customer;
    nombrePagador: string;
  } | null>(null);

  function clearReceiptPhoto(): void {
    setReceiptPhoto((prev) => {
      if (prev?.previewUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(prev.previewUrl);
      }
      return null;
    });
    if (photoInputRef.current) {
      photoInputRef.current.value = "";
    }
  }

  // Sincronizar efectivo recibido cuando se abre el modal.
  // OJO: no depende del cliente. Si dependiera, prellenar el pagador desde la
  // verificación bancaria reiniciaría el modal (y volvería a EFECTIVO).
  // Tampoco de `visible`: minimizar y volver a abrir conserva todo el cobro.
  useEffect(() => {
    if (cobroAbierto) {
      setPaymentMode("UNA_FORMA");
      // Vacío (0): el cajero escribe lo que le dieron o suma billetes sin
      // borrar nada. "Monto Exacto" pone el total.
      setCashReceived(0);
      setSelectedMethod("EFECTIVO");
      setReference("");
      setErrorMessage(null);
      setIsEditingCustomer(false);
      setAvisoCliente(null);
      clearReceiptPhoto();
      setIsPreparingPhoto(false);
      setBankJobId(null);
      setBankCandidateList(null);
      setSelectedBankCandidate(null);
      setBankStartError(null);
      setBankTimedOut(false);
      setBankConsultedOn(null);
      setIsVerifyingBank(false);
      setVerifyingAmount(0);
      setBankVerifyStartedAt(null);
      setBankElapsedSeconds(0);
      setBankDurationSeconds(null);
      setLastBankDiagnostico(null);
      setLastBankFalloPrevio(null);
      customerDirtyRef.current = false;
      appliedCandidateRef.current = null;
      setSplitPayments([]);
      setNewSplitMethod("EFECTIVO");
      setNewSplitAmount(totals.total);
      setNewSplitReference("");
    }
  }, [cobroAbierto, totals.total]);

  // Al cerrar el cobro se quita el nombre del pagador que puso el banco.
  // (Minimizarlo no: el pagador sigue siendo el de esa venta.)
  const ventaIdRef = useRef(ventaId);
  ventaIdRef.current = ventaId;
  const restaurarClienteOriginal = useCallback((): void => {
    const previo = clienteAntesDelPagadorRef.current;
    clienteAntesDelPagadorRef.current = null;
    if (!previo) return;
    const state = usePOSStore.getState();
    const actual = clienteDeVenta(state, ventaIdRef.current);
    // Si el cajero eligió otro cliente después de verificar, se respeta. Si la
    // venta ya se cobró no existe, y no hay nada que restaurar.
    if (actual.nit === previo.original.nit && actual.name === previo.nombrePagador) {
      state.setClienteDeVenta(ventaIdRef.current, previo.original);
    }
  }, []);

  useEffect(() => {
    if (cobroAbierto) return;
    restaurarClienteOriginal();
  }, [cobroAbierto, restaurarClienteOriginal]);

  // Un cobro con `ventaId` se cierra desmontándose (cancelado o cobrado).
  const minimizableRef = useRef(minimizable);
  minimizableRef.current = minimizable;
  useEffect(
    () => () => {
      if (minimizableRef.current) restaurarClienteOriginal();
    },
    [restaurarClienteOriginal],
  );

  // ── Verificación bancaria ────────────────────────────────────────────
  const { data: bankJob, error: bankJobError } = useBankVerification(bankJobId, {
    refreshInterval: bankTimedOut
      ? 0
      : bankElapsedSeconds < BANK_VERIFICATION_FAST_POLL_WINDOW_SECONDS
        ? BANK_VERIFICATION_FAST_POLL_MS
        : BANK_VERIFICATION_POLL_MS,
  });
  const activeBankJob =
    bankJob && bankJobId && bankJob.job_id === bankJobId ? bankJob : undefined;

  const aplicarCandidato = useCallback(
    (candidato: BankCandidato) => {
      setSelectedBankCandidate(candidato);
      if (candidato.referencia) {
        const refSanitizada = sanitizeBancolombiaReference(candidato.referencia);
        setReference(refSanitizada);
        setNewSplitReference(refSanitizada);
        setSplitPayments((prev) =>
          prev.map((p) =>
            p.method === "TRANSFERENCIA"
              ? { ...p, reference: refSanitizada }
              : p
          )
        );
      }
      if (!customerDirtyRef.current && candidato.pagadorNombre) {
        // El job puede terminar con el cobro minimizado: el pagador va a la
        // venta de este cobro, no a la que esté a la vista.
        const actual = clienteDeVenta(usePOSStore.getState(), ventaId);
        const previo = clienteAntesDelPagadorRef.current;
        // Si se elige otro candidato, el cliente a restaurar sigue siendo el de antes
        // de la primera verificación, no el pagador anterior.
        const original =
          previo &&
          actual.nit === previo.original.nit &&
          actual.name === previo.nombrePagador
            ? previo.original
            : actual;
        clienteAntesDelPagadorRef.current = {
          original,
          nombrePagador: candidato.pagadorNombre,
        };
        setClienteDeVenta(ventaId, { ...actual, name: candidato.pagadorNombre });
      }
    },
    [setClienteDeVenta, ventaId],
  );

  const bankResult = resultadoDelJob(activeBankJob);
  const bankCandidates =
    bankCandidateList ??
    bankResult?.candidatos ??
    (bankResult?.candidato ? [bankResult.candidato] : []);
  const resolvedCandidate =
    activeBankJob?.estado === "resuelto" && bankCandidates.length === 1
      ? bankCandidates[0]
      : null;
  const ambiguousCandidates =
    activeBankJob?.estado === "ambiguo" ? bankCandidates : [];
  const bankTerminalError =
    activeBankJob &&
    (activeBankJob.estado === "fallido" || activeBankJob.estado === "expirado")
      ? mensajeDeErrorDeVerificacion(activeBankJob)
      : null;
  const bankCooldownActive =
    bancoEnPausa || esErrorDePausaBancaria(activeBankJob?.error);
  const reviewedNote = reviewedMovementsNote(bankResult?.movimientos, bankResult?.ventana);

  useEffect(() => {
    if (esErrorDePausaBancaria(activeBankJob?.error)) {
      // La sesión del banco tiene enfriamiento. Mantén bloqueada otra consulta
      // durante esta sesión de la pantalla, incluso si se cierra y reabre el
      // cobro, y también en los demás cobros abiertos del negocio.
      marcarPausaBancaria(tenant);
    }
  }, [activeBankJob?.error, activeBankJob?.job_id, marcarPausaBancaria, tenant]);

  function clearBankTimeout(): void {
    if (bankTimeoutRef.current !== null) {
      clearTimeout(bankTimeoutRef.current);
      bankTimeoutRef.current = null;
    }
  }

  // Tope duro de 300 s: pasado el TTL del job no se sigue golpeando el nodo.
  useEffect(() => {
    if (!bankJobId || bankTimedOut) return;
    const timeout = setTimeout(() => {
      setBankTimedOut(true);
      setIsVerifyingBank(false);
    }, BANK_VERIFICATION_TIMEOUT_MS);
    bankTimeoutRef.current = timeout;
    return () => {
      clearTimeout(timeout);
      if (bankTimeoutRef.current === timeout) bankTimeoutRef.current = null;
    };
  }, [bankJobId, bankTimedOut]);

  useEffect(
    () => () => {
      if (bankTimeoutRef.current !== null) clearTimeout(bankTimeoutRef.current);
    },
    [],
  );

  // Un poll que falla se corta acá: no se sigue golpeando un job roto.
  useEffect(() => {
    if (!bankJobId || !bankJobError) return;
    const mensaje = mensajeDeErrorDeVerificacion(bankJobError);
    if (!mensaje) return;
    if (bankResult?.diagnostico) {
      setLastBankDiagnostico(bankResult.diagnostico);
    }
    setBankStartError(mensaje);
    setIsVerifyingBank(false);
    clearBankTimeout();
    setBankJobId(null);
  }, [bankJobId, bankJobError, bankResult?.diagnostico]);

  // El job avanza en segundo plano: traducimos su estado a la pantalla.
  useEffect(() => {
    if (!activeBankJob) return;

    if (activeBankJob.estado === "resuelto") {
      const candidato = activeBankJob.resultado?.candidato ?? null;
      if (candidato && appliedCandidateRef.current !== activeBankJob.job_id) {
        appliedCandidateRef.current = activeBankJob.job_id;
        aplicarCandidato(candidato);
      }
    }
    if (esEstadoFinal(activeBankJob.estado)) {
      clearBankTimeout();
      setIsVerifyingBank(false);
      const diag = resultadoDelJob(activeBankJob)?.diagnostico;
      if (diag) {
        setLastBankDiagnostico(diag);
      }
      if (typeof activeBankJob.duracion_segundos === "number") {
        setBankDurationSeconds(activeBankJob.duracion_segundos);
      } else if (bankVerifyStartedAt) {
        setBankDurationSeconds(
          Math.max(1, Math.round((Date.now() - bankVerifyStartedAt) / 1000)),
        );
      }
    }
  }, [activeBankJob, aplicarCandidato, bankVerifyStartedAt]);

  // Cronómetro en vivo mientras el banco consulta
  useEffect(() => {
    if (!isVerifyingBank || !bankVerifyStartedAt) {
      setBankElapsedSeconds(0);
      return;
    }
    const tick = () => {
      setBankElapsedSeconds(
        Math.max(0, Math.floor((Date.now() - bankVerifyStartedAt) / 1000)),
      );
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [isVerifyingBank, bankVerifyStartedAt]);

  // El candidato elegido por el operador gana; el sistema nunca elige solo.
  useEffect(() => {
    if (activeBankJob?.estado !== "ambiguo") return;
    const fromJob = activeBankJob.resultado?.candidatos ?? [];
    if (fromJob.length > 0) {
      setBankCandidateList(fromJob);
      return;
    }
    let cancelado = false;
    const valorParaCandidatos = verifyingAmount > 0 ? verifyingAmount : totals.total;
    listBankCandidates({ valor: valorParaCandidatos })
      .then((resultado) => {
        if (!cancelado) setBankCandidateList(resultado.candidatos);
      })
      .catch(() => {
        if (!cancelado) setBankCandidateList([]);
      });
    return () => {
      cancelado = true;
    };
  }, [activeBankJob?.estado, activeBankJob?.job_id, bankResult?.candidatos, totals.total, verifyingAmount]);

  async function handleVerificarTransferencia(montoManual?: number): Promise<void> {
    if (bankCooldownActive) return;
    if (bankTerminalError || bankStartError) {
      setLastBankFalloPrevio({
        error: bankTerminalError ?? bankStartError ?? "La verificación anterior falló.",
        duracionSegundos: bankDurationSeconds ?? undefined,
        diagnostico: bankResult?.diagnostico ?? lastBankDiagnostico ?? undefined,
      });
    }
    clearBankTimeout();
    setBankJobId(null);
    setBankCandidateList(null);
    setSelectedBankCandidate(null);
    setBankStartError(null);
    setBankTimedOut(false);
    setBankConsultedOn(new Date());
    setIsVerifyingBank(true);
    setBankVerifyStartedAt(Date.now());
    setBankElapsedSeconds(0);
    setBankDurationSeconds(null);
    appliedCandidateRef.current = null;
    try {
      // El cliente de la venta (tercero de SgHermes o Consumidor Final).
      const clienteVenta = clienteDeVenta(usePOSStore.getState(), ventaId);
      const nitter = clienteVenta.nit.trim();
      const nombreEsperado = clienteVenta.name.trim();

      // En pagos múltiples (sgHermes), verificar la porción total de transferencia, no el total completo de la factura
      let valorAVerificar = totals.total;
      if (typeof montoManual === "number" && montoManual > 0) {
        valorAVerificar = montoManual;
      } else if (paymentMode === "VARIAS_FORMAS") {
        const totalTransferencia = splitPayments
          .filter((p) => p.method === "TRANSFERENCIA")
          .reduce((acc, p) => acc + p.amount, 0);
        if (totalTransferencia > 0) {
          valorAVerificar = totalTransferencia;
        } else if (
          newSplitMethod === "TRANSFERENCIA" &&
          newSplitAmount > 0
        ) {
          valorAVerificar = newSplitAmount;
        }
      }

      setVerifyingAmount(valorAVerificar);

      const job = await createBankVerification({
        valor: valorAVerificar,
        nitter:
          nitter && !NITS_CONSUMIDOR_FINAL.has(nitter) ? nitter : undefined,
        nombreEsperado: nombreEsperado || undefined,
      });
      if (!job.job_id) throw new Error("La verificación no devolvió un job");
      setBankJobId(job.job_id);
    } catch (error) {
      // No ocultar el estado HTTP ni el mensaje del nodo: sin el ID del job
      // no hay una corrida que el panel del scraper pueda mostrar.
      const mensajeTraducido = mensajeDeErrorDeVerificacion(error);
      const mensaje =
        error instanceof Error && error.message.trim()
          ? error.name === "TypeError"
            ? "No se pudo conectar con el servicio de verificación. Revisa la conexión de la PC del negocio e inténtalo de nuevo."
            : error.message.trim()
          : mensajeTraducido ?? "No se pudo iniciar la verificación.";
      setBankStartError(mensaje);
      setIsVerifyingBank(false);
    }
  }

  // Manejo de diálogo nativo
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (visible) {
      if (!dialog.open) {
        dialog.showModal();
        setTimeout(() => cashInputRef.current?.focus(), 50);
      }
    } else {
      if (dialog.open) {
        dialog.close();
      }
    }
  }, [visible]);

  /** Cancela este cobro y vuelve al carrito de su venta. */
  function cerrarCobro(): void {
    closePaymentModal(ventaId);
  }

  /** Fallback light-dismiss: un clic en el fondo, fuera del diálogo. */
  function handleClickFondo(event: React.MouseEvent<HTMLDialogElement>): void {
    const dialog = event.currentTarget;
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    const isInside =
      rect.top <= event.clientY &&
      event.clientY <= rect.top + rect.height &&
      rect.left <= event.clientX &&
      event.clientX <= rect.left + rect.width;
    if (!isInside) {
      cerrarCobro();
    }
  }

  /**
   * Deja este cobro en espera (con su verificación en curso) y pasa la caja a
   * otra venta para seguir facturando.
   */
  function handleMinimizar(): void {
    if (!minimizable || isSubmitting) return;
    if (!minimizarCobro()) {
      setErrorMessage(
        `No cabe otra venta (máximo ${MAX_VENTAS_ABIERTAS} abiertas). Cobra o descarta una venta en espera.`,
      );
      return;
    }
    requestAnimationFrame(() => document.getElementById("cart-product-search")?.focus());
  }

  function handleAbrirMinimizado(): void {
    cambiarVenta(ventaId);
  }

  // Si la verificación termina con el cobro minimizado, se avisa una vez.
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const avisoFinalRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeBankJob || !esEstadoFinal(activeBankJob.estado)) return;
    if (avisoFinalRef.current === activeBankJob.job_id) return;
    avisoFinalRef.current = activeBankJob.job_id;
    if (!minimizable || visibleRef.current) return;
    const estado = activeBankJob.estado;
    if (estado === "resuelto") {
      toast?.addToast(
        `${nombreVenta}: transferencia verificada. Abre su cobro para terminar la venta.`,
        "success",
      );
    } else if (estado === "ambiguo") {
      toast?.addToast(
        `${nombreVenta}: el banco muestra varios pagos posibles. Abre su cobro y elige el correcto.`,
        "info",
      );
    } else if (estado === "sin_coincidencia") {
      toast?.addToast(`${nombreVenta}: el banco todavía no muestra ese pago.`, "info");
    } else {
      toast?.addToast(`${nombreVenta}: la verificación bancaria no terminó.`, "error");
    }
  }, [activeBankJob, minimizable, nombreVenta, toast]);

  const change =
    selectedMethod === "EFECTIVO"
      ? calculateChange(totals.total, cashReceived)
      : 0;

  const isCashComplete = selectedMethod !== "EFECTIVO" || cashReceived >= totals.total;

  const splitSummary = calculateSplitPayments(totals.total, splitPayments);
  const isMultiPaymentValid = splitSummary.isBalanced && splitPayments.length > 0;

  // Reparto entre formas de pago, en lenguaje de caja: cuánto falta o sobra.
  const faltaPorCubrir = Math.max(0, splitSummary.remainingDifference);
  const sobranteDePagos = Math.max(0, -splitSummary.remainingDifference);
  // Si sobra, la barra se escala a lo pagado para que nunca pase del 100 %.
  const baseBarraReparto = Math.max(totals.total, splitSummary.totalPaid, 1);
  const porcentajeCubierto =
    totals.total > 0
      ? Math.min(100, Math.round((splitSummary.totalPaid / totals.total) * 100))
      : 0;
  const metodoNuevoPago = metodoPago(newSplitMethod);

  function porcentajeDelTotal(valor: number): number {
    return totals.total > 0 ? Math.round((valor / totals.total) * 100) : 0;
  }

  const puedeCobrar = paymentMode === "UNA_FORMA" ? isCashComplete : isMultiPaymentValid;

  // Lo que el cajero necesita leer al lado del botón Cobrar.
  const avisoCobro: { texto: string; tono: "pendiente" | "listo" | "error" } | null =
    paymentMode === "VARIAS_FORMAS"
      ? splitPayments.length === 0
        ? { texto: "Agrega al menos un pago", tono: "pendiente" }
        : sobranteDePagos > 0
          ? { texto: `Los pagos superan el total por ${formatMoneyFull(sobranteDePagos)}`, tono: "error" }
          : faltaPorCubrir > 0
            ? { texto: `Falta asignar ${formatMoneyFull(faltaPorCubrir)}`, tono: "pendiente" }
            : { texto: `Pagos completos (${splitPayments.length})`, tono: "listo" }
      : selectedMethod === "EFECTIVO"
        ? cashReceived < totals.total
          ? { texto: `Faltan ${formatMoneyFull(totals.total - cashReceived)} de efectivo`, tono: "pendiente" }
          : change > 0
            ? { texto: `Devolver ${formatMoneyFull(change)}`, tono: "listo" }
            : null
        : null;

  function handleAddCashShortcut(amount: number): void {
    setCashReceived((prev) => (prev > 0 ? prev + amount : amount));
  }

  /** Deja el valor listo para escribir el siguiente pago sin usar el mouse. */
  function enfocarValorDelPago(): void {
    setTimeout(() => {
      const input = splitAmountInputRef.current;
      if (!input) return;
      input.focus();
      input.select();
    }, 0);
  }

  function handleAddSplitPayment(): void {
    if (newSplitAmount <= 0) {
      setErrorMessage("El valor de la forma de pago debe ser mayor a cero.");
      return;
    }
    setErrorMessage(null);
    const entry: PaymentEntry = {
      id: `split-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      method: newSplitMethod,
      amount: newSplitAmount,
      reference: sanitizeBancolombiaReference(newSplitReference) || undefined,
    };
    const nextList = [...splitPayments, entry];
    setSplitPayments(nextList);
    setNewSplitReference("");
    const nextSummary = calculateSplitPayments(totals.total, nextList);
    setNewSplitAmount(Math.max(0, nextSummary.remainingDifference));
    enfocarValorDelPago();
  }

  function handleRemoveSplitPayment(id: string): void {
    const nextList = splitPayments.filter((p) => p.id !== id);
    setSplitPayments(nextList);
    const nextSummary = calculateSplitPayments(totals.total, nextList);
    setNewSplitAmount(Math.max(0, nextSummary.remainingDifference));
    enfocarValorDelPago();
  }

  function handleSelectPaymentMode(mode: "UNA_FORMA" | "VARIAS_FORMAS"): void {
    setPaymentMode(mode);
    if (mode === "VARIAS_FORMAS") {
      if (splitPayments.length === 0) {
        setNewSplitAmount(totals.total);
      }
      enfocarValorDelPago();
    } else {
      setTimeout(() => cashInputRef.current?.focus(), 0);
    }
  }

  function handleSelectConsumidorFinal(): void {
    // Consumidor Final completo (sin el teléfono ni el tipo de documento del
    // cliente anterior).
    setClienteDeVenta(ventaId, DEFAULT_CUSTOMER);
    setAvisoCliente(null);
    setIsEditingCustomer(false);
  }

  function handleSelectCliente(cliente: ClientePOS, creado: boolean): void {
    setClienteDeVenta(ventaId, clienteParaVenta(cliente));
    setAvisoCliente(creado ? `Cliente ${cliente.nombre} creado en Terceros.` : null);
    setIsEditingCustomer(false);
  }

  async function handleSelectPhotoFile(
    event: React.ChangeEvent<HTMLInputElement>,
  ): Promise<void> {
    const file = event.target.files?.[0];
    if (!file) return;
    setIsPreparingPhoto(true);
    try {
      const preparada = await prepararFotoComprobante(file);
      setReceiptPhoto((prev) => {
        if (prev?.previewUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(prev.previewUrl);
        }
        return preparada;
      });
    } finally {
      setIsPreparingPhoto(false);
    }
  }

  function renderOptionalPhotoControl(): JSX.Element {
    return (
      <>
        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          data-testid="pos-transfer-photo-input"
          onChange={(e) => void handleSelectPhotoFile(e)}
          className="hidden"
        />
        <button
          type="button"
          onClick={() => photoInputRef.current?.click()}
          disabled={isPreparingPhoto || isSubmitting}
          className="rounded-xl border border-border bg-surface-alt px-3 py-1.5 text-xs font-bold text-text-secondary transition-colors hover:border-primary hover:text-primary disabled:opacity-60"
        >
          {isPreparingPhoto
            ? "Preparando foto…"
            : receiptPhoto
              ? "📷 Cambiar foto"
              : "📷 Tomar / subir foto (opcional)"}
        </button>
      </>
    );
  }

  function renderOptionalPhotoPreview(): JSX.Element | null {
    if (!receiptPhoto) return null;
    return (
      <div
        data-testid="pos-transfer-photo-preview"
        className="flex items-center gap-3 rounded-xl border border-border bg-surface-alt/60 p-2"
      >
        {receiptPhoto.previewUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={receiptPhoto.previewUrl}
            alt="Comprobante adjunto"
            className="h-12 w-12 rounded-lg object-cover border border-border shrink-0"
          />
        ) : (
          <span className="flex h-12 w-12 items-center justify-center rounded-lg border border-border bg-surface text-lg shrink-0">
            📷
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold text-text-primary">
            Foto adjunta (opcional)
          </p>
          <p className="text-[11px] text-text-muted">
            Se guardará al cobrar la venta.
          </p>
        </div>
        <button
          type="button"
          onClick={clearReceiptPhoto}
          className="rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-bold text-text-secondary hover:text-rose-600 transition-colors shrink-0"
        >
          Quitar
        </button>
      </div>
    );
  }

  async function handleConfirmSale(): Promise<void> {
    if (cart.length === 0) return;

    let paymentsPayload: PaymentEntry[];
    let effectiveCashReceived: number;
    let effectiveChange: number;

    if (paymentMode === "UNA_FORMA") {
      if (!isCashComplete && selectedMethod === "EFECTIVO") {
        setErrorMessage("El efectivo recibido es menor al total a pagar.");
        return;
      }
      paymentsPayload = [
        {
          id: `pay-${Date.now()}`,
          method: selectedMethod,
          amount: totals.total,
          reference: reference.trim() || undefined,
        },
      ];
      effectiveCashReceived = selectedMethod === "EFECTIVO" ? cashReceived : totals.total;
      effectiveChange = change;
    } else {
      // VARIAS FORMAS DE PAGO (sgHermes)
      if (!isMultiPaymentValid) {
        setErrorMessage(
          `La suma de las formas de pago debe ser exactamente igual al total (${formatMoneyFull(totals.total)}). Diferencia pendiente: ${formatMoneyFull(splitSummary.remainingDifference)}`,
        );
        return;
      }
      paymentsPayload = [...splitPayments];
      const cashPortion = splitPayments
        .filter((p) => p.method === "EFECTIVO")
        .reduce((sum, p) => sum + p.amount, 0);
      effectiveCashReceived = cashPortion;
      effectiveChange = 0;
    }

    setIsSubmitting(true);
    setErrorMessage(null);

    const salePayload: SalePayload = {
      // UUID v4: el backend usa `id` como clave de idempotencia y valida el
      // formato. Un `sale-...` termina en 422 y la venta se descarta.
      id:
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `sale-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      documentType,
      documentNumber: "", // Se asigna automáticamente en submitSale
      customer,
      items: [...cart],
      totals,
      payments: paymentsPayload,
      cashReceived: effectiveCashReceived,
      changeGiven: effectiveChange,
      sessionId: session?.id,
      cashier: cashierName,
      // Cajero elegido en la caja: la PC lo valida y lo deja en la factura.
      ...(cajeroNit ? { cajero_nit: cajeroNit, cajeroSesion } : {}),
      tenant,
      createdAt: new Date().toISOString(),
      status: "COMPLETED",
      // Si un admin se llevó esta venta a su caja, el servidor no la factura
      // aquí (409 venta_tomada) y el mensaje dice quién la tiene.
      venta_abierta_id: ventaId,
    };

    try {
      const result = await submitSale(salePayload);
      if (result.success) {
        const transferAmount = paymentsPayload
          .filter((payment) => payment.method === "TRANSFERENCIA")
          .reduce((sum, payment) => sum + payment.amount, 0);
        const bankState = activeBankJob?.estado;
        const candidato =
          selectedBankCandidate ??
          bankResult?.candidato ??
          bankCandidates.find((item) => item.referencia === reference) ??
          null;
        const ambiguoConfirmadoPorOperador =
          bankState === "ambiguo" && selectedBankCandidate !== null;
        const verificationState =
          bankState === "resuelto"
            ? "verificado"
            : ambiguoConfirmadoPorOperador
              ? "verificado"
              : bankState === "ambiguo"
              ? "ambiguo"
              : bankState === "sin_coincidencia"
                ? "sin_coincidencia"
                : null;
        const verificacionCorrespondeALaVenta =
          !result.offline &&
          transferAmount > 0 &&
          verifyingAmount > 0 &&
          Math.abs(transferAmount - verifyingAmount) < 0.01 &&
          Boolean(bankJobId && activeBankJob?.job_id === bankJobId && verificationState);

        if (
          verificacionCorrespondeALaVenta &&
          verificationState &&
          result.codclase &&
          result.numfven
        ) {
          const fechaVenta = new Intl.DateTimeFormat("en-CA", {
            timeZone: "America/Bogota",
          }).format(new Date());
          const duracionSegundos =
            bankDurationSeconds ??
            (bankVerifyStartedAt
              ? Math.max(1, Math.round((Date.now() - bankVerifyStartedAt) / 1000))
              : undefined);
          const guardado = await guardarVerificacionVenta({
            codClase: result.codclase,
            numDocumento: result.numfven,
            fechaVenta,
            valor: verifyingAmount,
            estado: verificationState,
            jobId: bankJobId ?? undefined,
            pagador: candidato?.pagadorNombre,
            referencia: candidato?.referencia ?? (reference.trim() || undefined),
            fechaMovimiento: candidato?.fecha,
            duracionSegundos,
          });
          if (guardado) {
            void mutate([tenant, `bank-ventas-verificadas:${fechaVenta}`]);
            toast?.addToast("La verificación bancaria quedó asociada a la factura.", "success");
          } else {
            toast?.addToast(
              "La venta se registró, pero no se pudo asociar la verificación. Puedes revisarla desde Movimientos.",
              "error",
            );
          }
        }

        if (
          !result.offline &&
          receiptPhoto &&
          result.codclase &&
          result.numfven
        ) {
          const fechaColombia = new Intl.DateTimeFormat("en-CA", {
            timeZone: "America/Bogota",
          }).format(new Date());
          await subirComprobanteFoto({
            codClase: result.codclase,
            numDocumento: result.numfven,
            fecha: fechaColombia,
            blob: receiptPhoto.blob,
            contentType: receiptPhoto.contentType,
            tenant,
          }).catch(() => false);
        }

        // Actualizar resumen en sesión de caja y persistir a almacenamiento local
        const totalCash = paymentsPayload
          .filter((p) => p.method === "EFECTIVO")
          .reduce((sum, p) => sum + p.amount, 0);
        const hasCash = totalCash > 0;

        recordSaleInSession(totalCash > 0 ? totalCash : totals.total, hasCash);
        const currentSession = usePOSStore.getState().session;
        if (currentSession) {
          await saveCashSession(currentSession);
        }

        // Almacenar última venta y abrir recibo
        setLastSale(result.sale);
        // La venta cobrada (y su cobro) sale de las abiertas; las que están en
        // espera siguen ahí y la caja queda en una venta limpia.
        cerrarVentaCobrada(ventaId);
        openReceipt();
        onSaleComplete?.(result.sale);
      } else {
        setErrorMessage(
          result.error?.includes("Token") || result.error?.includes("sesión")
            ? "Tu sesión venció y la venta NO se registró. Volvé a iniciar sesión y cobrá de nuevo."
            : (result.error ??
              "No fue posible registrar la venta. Inténtalo nuevamente."),
        );
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Error inesperado al registrar venta.",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  /** Qué pasa con el cobro minimizado, en una línea. */
  function estadoMinimizado(): {
    texto: string;
    tono: "progreso" | "listo" | "aviso" | "error" | "espera";
  } {
    if (isSubmitting) return { texto: "Registrando la venta…", tono: "progreso" };
    if (isVerifyingBank) {
      return {
        texto: `Verificando la transferencia · ${formatoDuracionVerificacion(bankElapsedSeconds) || "0 s"}`,
        tono: "progreso",
      };
    }
    if (resolvedCandidate) return { texto: "Transferencia verificada: lista para cobrar", tono: "listo" };
    if (activeBankJob?.estado === "ambiguo") {
      return { texto: "Varios pagos posibles: elige el correcto", tono: "aviso" };
    }
    if (activeBankJob?.estado === "sin_coincidencia") {
      return { texto: "El banco todavía no muestra ese pago", tono: "aviso" };
    }
    if (bankTerminalError || bankStartError || bankTimedOut) {
      return { texto: "La verificación no terminó: ábrelo para ver el motivo", tono: "error" };
    }
    const forma =
      paymentMode === "VARIAS_FORMAS" ? "Varias formas de pago" : metodoPago(selectedMethod).etiqueta;
    return { texto: `En espera · ${forma}`, tono: "espera" };
  }

  if (!visible) {
    if (!minimizable) return null;
    const estado = estadoMinimizado();
    return (
      <div
        data-testid="pos-cobro-minimizado"
        className="flex min-w-0 max-w-full items-center gap-3 rounded-2xl border border-primary/30 bg-surface py-2 pl-3 pr-2 shadow-sm"
      >
        <span
          aria-hidden="true"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} className="h-5 w-5">
            <rect x="2" y="5" width="20" height="14" rx="2" />
            <line x1="2" y1="10" x2="22" y2="10" />
          </svg>
        </span>
        <div className="min-w-0">
          <p className="truncate text-xs font-bold text-text-primary">
            Cobro de {nombreVenta} · <span className="tabular-nums">{formatMoneyFull(totals.total)}</span>
          </p>
          <p
            role="status"
            className={`flex items-center gap-1.5 truncate text-[11px] font-semibold ${
              estado.tono === "listo"
                ? "text-emerald-700"
                : estado.tono === "aviso"
                  ? "text-amber-800"
                  : estado.tono === "error"
                    ? "text-rose-700"
                    : estado.tono === "progreso"
                      ? "text-primary"
                      : "text-text-muted"
            }`}
          >
            {estado.tono === "progreso" && (
              <span aria-hidden="true" className="relative flex h-2 w-2 shrink-0">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
              </span>
            )}
            {estado.tono === "listo" && <span aria-hidden="true">✓</span>}
            <span className="truncate">{estado.texto}</span>
          </p>
        </div>
        <button
          type="button"
          onClick={handleAbrirMinimizado}
          className="shrink-0 rounded-xl bg-primary px-3 py-2 text-xs font-black text-primary-fg shadow-sm hover:bg-primary-dark active:scale-95"
        >
          Abrir cobro
        </button>
      </div>
    );
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="ops-readable app-dialog pos-payment-dialog fixed inset-0 z-50 m-auto flex max-w-none flex-col overflow-hidden bg-surface lg:h-[94vh] lg:max-h-[880px] lg:w-[90vw] lg:rounded-3xl lg:border lg:border-border text-text-primary shadow-2xl backdrop:bg-black/70 backdrop:backdrop-blur-sm p-0 animate-in fade-in zoom-in-95 duration-150"
      onCancel={(e) => {
        e.preventDefault();
        cerrarCobro();
      }}
      onClick={handleClickFondo}
      onKeyDown={(e) => {
        // F2, igual que en la caja: otra venta; ésta queda en espera.
        if (e.key === "F2" && minimizable) {
          e.preventDefault();
          handleMinimizar();
        }
      }}
    >
      {/* Cabecera: título y total en una sola franja para dejar el alto al pago */}
      <div className="pos-payment-header shrink-0 border-b border-border bg-surface px-4 pb-3 pt-2 text-text-primary lg:bg-surface-dark lg:px-6 lg:py-4 lg:text-text-inverse">
        <div className="pos-payment-header-main flex flex-wrap items-center gap-x-4 gap-y-1 lg:gap-y-3">
          <div className="pos-payment-header-icon order-1 hidden lg:flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-fg shadow-md">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} className="h-5 w-5">
              <rect x="2" y="5" width="20" height="14" rx="2" />
              <line x1="2" y1="10" x2="22" y2="10" />
            </svg>
          </div>
          <div className="order-2 min-w-0 flex-1">
            <h2 id={titleId} className="pos-payment-header-title text-lg font-black tracking-tight leading-tight lg:text-xl">
              Finalizar Venta y Cobro
            </h2>
            <p className="pos-payment-header-subtitle text-sm text-text-muted">
              {minimizable && (
                <span className="font-bold text-text-secondary lg:text-text-inverse">{nombreVenta} · </span>
              )}
              {cart.length} {cart.length === 1 ? "ítem" : "ítems"} •{" "}
              {totals.itemCount % 1 === 0 ? totals.itemCount : Number(totals.itemCount.toFixed(3))}{" "}
              {totals.itemCount === 1 ? "unidad" : "unidades/peso"}
            </p>
          </div>

          {/* Total a cobrar: siempre visible, aunque el cuerpo haga scroll */}
          <div className="pos-payment-total-card order-4 w-full rounded-2xl bg-primary/5 px-4 py-2.5 lg:order-3 lg:w-auto lg:bg-transparent lg:p-0 lg:text-right">
            <span className="pos-payment-total-label block text-xs font-bold uppercase tracking-widest text-text-muted">
              Total a Cobrar
            </span>
            <div className="pos-payment-total-amount text-4xl font-black leading-tight tracking-tight text-primary tabular-nums lg:text-5xl lg:text-text-inverse">
              {formatMoneyFull(totals.total)}
            </div>
            <div className="pos-payment-total-details flex flex-wrap gap-x-3 text-xs text-text-muted sm:justify-end lg:hidden">
              <span>Subtotal: {formatMoneyFull(totals.subtotal)}</span>
              {totals.totalDiscount > 0 && (
                <span>• Dcto: -{formatMoneyFull(totals.totalDiscount)}</span>
              )}
              {totals.totalVat > 0 && (
                <span>• IVA: +{formatMoneyFull(totals.totalVat)}</span>
              )}
            </div>
          </div>

          <div className="order-3 -mr-2 flex items-center gap-1 self-start lg:order-4 lg:mr-0 lg:self-center">
            {minimizable && (
              <button
                type="button"
                onClick={handleMinimizar}
                disabled={isSubmitting}
                className="rounded-lg p-2.5 text-text-muted disabled:opacity-40 lg:p-1.5 lg:hover:bg-surface-dark-alt lg:hover:text-text-inverse"
                aria-label="Minimizar el cobro (queda en espera)"
                title="Minimizar: el cobro queda en espera y sigues con otra venta (F2)"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-6 w-6">
                  <path d="M6 18h12" strokeLinecap="round" />
                </svg>
              </button>
            )}
            <button
              type="button"
              onClick={cerrarCobro}
              className="rounded-lg p-2.5 text-text-muted lg:p-1.5 lg:hover:bg-surface-dark-alt lg:hover:text-text-inverse"
              aria-label="Cerrar modal de cobro"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-6 w-6">
                <path d="M18 6L6 18M6 6l12 12" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      {/* Cuerpo: resumen de la venta a la izquierda, pago a la derecha */}
      <div className="pos-payment-body min-h-0 flex-1 overflow-y-auto overscroll-contain lg:grid lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)] lg:overflow-hidden">
        <aside className="pos-payment-aside flex flex-col gap-4 border-b border-border bg-surface-alt/50 p-4 sm:p-5 lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:border-b-0 lg:border-r">
        {/* Sección de Cliente y Tipo de Documento */}
        <div className="pos-payment-customer-card rounded-2xl border border-border bg-surface p-4 shadow-xs">
          <div className="flex items-center gap-2">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-4 w-4 text-text-muted">
              <path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2" />
              <circle cx="12" cy="7" r="4" />
            </svg>
            <span className="text-xs font-bold uppercase tracking-wide text-text-secondary">
              Cliente y Comprobante
            </span>
          </div>

          {!isEditingCustomer && (
            <div className="mt-2.5 min-w-0">
              <p className="truncate text-base font-black text-text-primary" title={customer.name}>
                {customer.name}
              </p>
              <p className="font-mono text-sm text-text-muted">
                {!NITS_CONSUMIDOR_FINAL.has(customer.nit.trim()) && customer.tipnit
                  ? etiquetaTipnit(customer.tipnit)
                  : "NIT"}{" "}
                {customer.nit}
              </p>
            </div>
          )}

          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={handleSelectConsumidorFinal}
              className={`rounded-xl px-2.5 py-2 text-xs font-bold transition-all ${
                NITS_CONSUMIDOR_FINAL.has(customer.nit.trim())
                  ? "bg-primary text-primary-fg shadow-xs"
                  : "bg-surface border border-border text-text-secondary hover:bg-surface-alt hover:text-text-primary"
              }`}
              title="Asignar Consumidor Final (NIT 222222222)"
            >
              Consumidor final
            </button>
            <button
              id="payment-customer-toggle"
              type="button"
              onClick={() => {
                setAvisoCliente(null);
                setIsEditingCustomer(!isEditingCustomer);
              }}
              aria-expanded={isEditingCustomer}
              aria-controls="payment-customer-panel"
              className="rounded-xl bg-surface border border-border px-2.5 py-2 text-xs font-bold text-primary hover:bg-surface-alt transition-colors"
            >
              {isEditingCustomer ? "Cerrar búsqueda" : "Cambiar cliente"}
            </button>
          </div>

          {avisoCliente && !isEditingCustomer && (
            <p role="status" className="mt-2 text-xs font-semibold text-emerald-700">
              {avisoCliente}
            </p>
          )}

          {isEditingCustomer && (
            <div className="mt-3">
              <SelectorCliente
                id="payment-customer-panel"
                idBuscador="payment-customer-search"
                onElegido={handleSelectCliente}
                onCerrar={() => {
                  setIsEditingCustomer(false);
                  document.getElementById("payment-customer-toggle")?.focus();
                }}
              />
            </div>
          )}

          <div className="mt-3">
            <label htmlFor="docTypeSelect" className="mb-1 block text-xs font-bold text-text-muted">
              Tipo de comprobante
            </label>
            <select
              id="docTypeSelect"
              value={documentType}
              title="El negocio emite sólo Ticket Tirilla POS"
              onChange={(e) => setDocumentType(e.target.value as typeof documentType)}
              className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm font-bold text-text-primary focus:border-primary focus:outline-none"
            >
              {/* Sólo Ticket Tirilla POS es seleccionable: ver DOCUMENTOS_HABILITADOS. */}
              <option value="FACTURA_VENTA" disabled={!documentoHabilitado("FACTURA_VENTA")}>
                Factura Electrónica / Venta (DIAN: no habilitada)
              </option>
              <option value="POS_TICKET" disabled={!documentoHabilitado("POS_TICKET")}>
                Ticket Tirilla POS
              </option>
              <option value="REMISION" disabled={!documentoHabilitado("REMISION")}>
                Remisión de Entrega (no habilitada)
              </option>
              <option value="COTIZACION" disabled={!documentoHabilitado("COTIZACION")}>
                Cotización (no habilitada)
              </option>
            </select>
          </div>
        </div>

        {/* Lo que se está cobrando: sólo en pantallas anchas, donde sobra alto */}
        <div className="hidden min-h-[9rem] flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-xs lg:flex">
          <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
            <span className="text-xs font-bold uppercase tracking-wide text-text-secondary">
              Productos
            </span>
            <span className="rounded-full bg-surface-alt px-2 py-0.5 text-xs font-bold text-text-muted tabular-nums">
              {cart.length}
            </span>
          </div>
          <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto">
            {cart.map((item) => (
              <li key={item.id} className="flex items-start justify-between gap-3 px-4 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-text-primary" title={item.product.name}>
                    {item.product.name}
                  </p>
                  <p className="text-xs text-text-muted tabular-nums">
                    {formatoCantidad.format(item.candet)} × {formatMoneyFull(item.valuni)}
                  </p>
                </div>
                <span className="shrink-0 text-sm font-bold text-text-primary tabular-nums">
                  {formatMoneyFull(item.totdet)}
                </span>
              </li>
            ))}
          </ul>
          <dl className="space-y-1 border-t border-border bg-surface-alt/60 px-4 py-3 text-sm">
            <div className="flex justify-between text-text-secondary">
              <dt>Subtotal</dt>
              <dd className="tabular-nums">{formatMoneyFull(totals.subtotal)}</dd>
            </div>
            {totals.totalDiscount > 0 && (
              <div className="flex justify-between text-text-secondary">
                <dt>Descuento</dt>
                <dd className="tabular-nums">-{formatMoneyFull(totals.totalDiscount)}</dd>
              </div>
            )}
            {totals.totalVat > 0 && (
              <div className="flex justify-between text-text-secondary">
                <dt>IVA</dt>
                <dd className="tabular-nums">+{formatMoneyFull(totals.totalVat)}</dd>
              </div>
            )}
            {totals.totalIpo > 0 && (
              <div className="flex justify-between text-text-secondary">
                <dt>Impoconsumo</dt>
                <dd className="tabular-nums">+{formatMoneyFull(totals.totalIpo)}</dd>
              </div>
            )}
            <div className="flex justify-between border-t border-border pt-1.5 text-base font-black text-text-primary">
              <dt>Total</dt>
              <dd className="tabular-nums">{formatMoneyFull(totals.total)}</dd>
            </div>
          </dl>
        </div>
        </aside>

        <section
          aria-label="Pago"
          className="pos-payment-main @container flex flex-col gap-4 p-4 sm:p-5 lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain"
        >
        {/* Selector de Modo: Una forma de pago vs Varias formas de pago (sgHermes) */}
        <div className="pos-payment-mode-card" role="group" aria-label="Modo de cobro">
          <span className="mb-2 block text-xs font-bold uppercase tracking-wider text-text-muted">
            Modo de cobro
          </span>
          <div className="grid grid-cols-2 gap-1.5 rounded-2xl bg-surface-alt p-1.5">
            {(
              [
                { id: "UNA_FORMA", titulo: "Una forma de pago", ayuda: "Un solo método cubre el total" },
                { id: "VARIAS_FORMAS", titulo: "Varias formas de pago", ayuda: "Divide el total entre métodos" },
              ] as const
            ).map((modo) => {
              const activo = paymentMode === modo.id;
              return (
                <button
                  key={modo.id}
                  type="button"
                  aria-pressed={activo}
                  onClick={() => handleSelectPaymentMode(modo.id)}
                  className={`flex flex-col items-center justify-center rounded-xl px-3 py-2.5 text-center transition-all ${
                    activo
                      ? "bg-primary text-primary-fg shadow-sm"
                      : "text-text-secondary hover:bg-surface hover:text-text-primary"
                  }`}
                >
                  <span className="text-sm font-black">{modo.titulo}</span>
                  <span
                    className={`hidden text-xs font-medium sm:block ${
                      activo ? "text-primary-fg/80" : "text-text-muted"
                    }`}
                  >
                    {modo.ayuda}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {paymentMode === "VARIAS_FORMAS" ? (
          /* ======================================================== */
          /* MODO VARIAS FORMAS DE PAGO (sgHermes FORMAS DE PAGO)     */
          /* ======================================================== */
          <div className="grid gap-4 @5xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] @5xl:items-start">
            {/* Reparto del total entre las formas de pago (detapago de sgHermes) */}
            <div className="overflow-hidden rounded-2xl border border-border bg-surface shadow-xs">
              <div className="space-y-3 p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-text-secondary">
                    Reparto del pago
                  </span>
                  <span className="text-xs font-semibold text-text-muted">
                    {splitPayments.length} {splitPayments.length === 1 ? "pago" : "pagos"} ·{" "}
                    {porcentajeCubierto}% cubierto
                  </span>
                </div>

                {/* Barra: cada tramo es un pago, con el color de su método */}
                <div
                  role="img"
                  aria-label={`Cubierto ${formatMoneyFull(Math.min(splitSummary.totalPaid, totals.total))} de ${formatMoneyFull(totals.total)}`}
                  className={`flex h-5 w-full overflow-hidden rounded-full bg-surface-alt ring-1 ring-inset ${
                    sobranteDePagos > 0 ? "ring-rose-400" : "ring-border"
                  }`}
                >
                  {splitPayments.map((p) => (
                    <div
                      key={p.id}
                      title={`${metodoPago(p.method).nombre}: ${formatMoneyFull(p.amount)}`}
                      className={`h-full border-r-2 border-surface last:border-r-0 ${metodoPago(p.method).barra}`}
                      style={{ width: `${(p.amount / baseBarraReparto) * 100}%` }}
                    />
                  ))}
                </div>

                <dl className="grid grid-cols-3 gap-2">
                  <div className="rounded-xl bg-surface-alt px-3 py-2">
                    <dt className="text-xs font-bold uppercase tracking-wide text-text-muted">Total</dt>
                    <dd className="text-lg font-black text-text-primary tabular-nums">
                      {formatMoneyFull(totals.total)}
                    </dd>
                  </div>
                  <div className="rounded-xl bg-surface-alt px-3 py-2">
                    <dt className="text-xs font-bold uppercase tracking-wide text-text-muted">Pagado</dt>
                    <dd className="text-lg font-black text-text-primary tabular-nums">
                      {formatMoneyFull(splitSummary.totalPaid)}
                    </dd>
                  </div>
                  <div
                    data-testid="pos-split-diferencia"
                    className={`rounded-xl border px-3 py-2 ${
                      sobranteDePagos > 0
                        ? "border-rose-500/30 bg-rose-500/10 text-rose-800"
                        : faltaPorCubrir > 0 || splitPayments.length === 0
                          ? "border-amber-500/30 bg-amber-500/10 text-amber-900"
                          : "border-emerald-500/30 bg-emerald-500/10 text-emerald-800"
                    }`}
                  >
                    <dt className="text-xs font-bold uppercase tracking-wide">
                      {sobranteDePagos > 0 ? "Sobra" : faltaPorCubrir > 0 ? "Falta" : "Diferencia"}
                    </dt>
                    <dd className="text-lg font-black tabular-nums">
                      {formatMoneyFull(sobranteDePagos > 0 ? sobranteDePagos : faltaPorCubrir)}
                    </dd>
                  </div>
                </dl>
              </div>

              {splitPayments.length === 0 ? (
                <p className="border-t border-border px-4 py-5 text-center text-sm text-text-muted">
                  Aún no hay pagos. Elige el método y el valor abajo y pulsa «Agregar pago».
                </p>
              ) : (
                <div className="overflow-x-auto border-t border-border">
                  <table className="w-full text-left text-sm">
                    <caption className="sr-only">Pagos agregados</caption>
                    <thead>
                      <tr className="bg-surface-alt/60 text-xs font-bold uppercase text-text-muted">
                        <th scope="col" className="w-10 py-2 pl-4 pr-2">#</th>
                        <th scope="col" className="px-2 py-2">Forma de pago</th>
                        <th scope="col" className="px-2 py-2">Referencia / Comprobante</th>
                        <th scope="col" className="px-2 py-2 text-right">Valor</th>
                        <th scope="col" className="w-12 py-2 pl-2 pr-4">
                          <span className="sr-only">Quitar</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {splitPayments.map((p, idx) => {
                        const metodo = metodoPago(p.method);
                        return (
                          <tr key={p.id} className="transition-colors hover:bg-surface-alt/50">
                            <td className="py-2.5 pl-4 pr-2 font-mono text-xs text-text-muted">
                              {idx + 1}
                            </td>
                            <td className="px-2 py-2.5">
                              <span className="flex items-center gap-2">
                                <span
                                  aria-hidden="true"
                                  className={`h-3 w-3 shrink-0 rounded-full ${metodo.punto}`}
                                />
                                <span className="font-bold text-text-primary">
                                  {metodo.icono} {metodo.nombre}
                                </span>
                                <span className="rounded bg-surface-alt px-1.5 py-0.5 font-mono text-[10px] font-bold text-text-muted">
                                  {metodo.codigo}
                                </span>
                              </span>
                            </td>
                            <td className="px-2 py-2.5 font-mono text-xs text-text-secondary">
                              {p.reference ? (
                                <span className="inline-flex items-center gap-1 rounded border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 font-bold text-emerald-800">
                                  ✓ {p.reference}
                                </span>
                              ) : p.method === "TRANSFERENCIA" ? (
                                <button
                                  type="button"
                                  onClick={() => void handleVerificarTransferencia(p.amount)}
                                  disabled={isVerifyingBank || bankCooldownActive}
                                  className="inline-flex items-center gap-1 rounded-lg border border-primary/40 bg-primary/10 px-2 py-1 font-sans text-xs font-bold text-primary transition-colors hover:bg-primary hover:text-primary-fg disabled:opacity-50"
                                  title="Verificar esta transferencia en Bancolombia"
                                >
                                  <span>📱</span>
                                  <span>{isVerifyingBank ? "Consultando…" : `Verificar (${formatMoneyFull(p.amount)})`}</span>
                                </button>
                              ) : (
                                "—"
                              )}
                            </td>
                            <td className="px-2 py-2.5 text-right">
                              <span className="block text-base font-black text-text-primary tabular-nums">
                                {formatMoneyFull(p.amount)}
                              </span>
                              <span className="block text-xs text-text-muted tabular-nums">
                                {porcentajeDelTotal(p.amount)}% del total
                              </span>
                            </td>
                            <td className="py-2.5 pl-2 pr-4 text-center">
                              <button
                                type="button"
                                onClick={() => handleRemoveSplitPayment(p.id)}
                                className="rounded-lg p-1.5 text-text-muted transition-colors hover:bg-rose-50 hover:text-rose-600"
                                title="Eliminar forma de pago"
                                aria-label={`Quitar pago ${idx + 1}: ${metodo.nombre} ${formatMoneyFull(p.amount)}`}
                              >
                                ✕
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Columna de acciones: siguiente pago y verificación bancaria */}
            <div className="@container min-w-0 space-y-4">
            {/* Siguiente pago: sólo mientras falte plata por cubrir */}
            {faltaPorCubrir > 0 || splitPayments.length === 0 ? (
              <div className="space-y-4 rounded-2xl border-2 border-primary/30 bg-primary/5 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-sm font-black uppercase tracking-wide text-primary">
                    <span aria-hidden="true">＋</span>
                    <span>{splitPayments.length === 0 ? "Primer pago" : "Agregar otro pago"}</span>
                  </span>
                  <span className="text-sm font-semibold text-text-secondary">
                    Falta por cubrir:{" "}
                    <strong className="font-black text-amber-800 tabular-nums">
                      {formatMoneyFull(faltaPorCubrir)}
                    </strong>
                  </span>
                </div>

                <div role="group" aria-label="Forma de pago del nuevo pago">
                  <span className="mb-1.5 block text-xs font-bold text-text-muted">Forma de pago</span>
                  <div className="grid grid-cols-2 gap-2 @3xl:grid-cols-4">
                    {METODOS_PAGO.map((m) => {
                      const elegido = newSplitMethod === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          aria-pressed={elegido}
                          onClick={() => {
                            setNewSplitMethod(m.id);
                            enfocarValorDelPago();
                          }}
                          className={`flex items-center gap-2 rounded-xl border-2 px-3 py-2.5 text-left transition-all ${
                            elegido
                              ? "border-primary bg-surface text-primary shadow-xs ring-2 ring-primary/20"
                              : "border-border bg-surface text-text-secondary hover:border-primary/50 hover:text-text-primary"
                          }`}
                        >
                          <span aria-hidden="true" className="text-xl">{m.icono}</span>
                          <span className="min-w-0">
                            <span className="block text-sm font-bold leading-tight">{m.nombre}</span>
                            <span className="block font-mono text-[10px] text-text-muted">{m.codigo}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid gap-3 @lg:grid-cols-2">
                  <div>
                    <label
                      htmlFor="newSplitAmountInput"
                      className="mb-1.5 block text-xs font-bold text-text-muted"
                    >
                      Valor a aplicar (COP)
                    </label>
                    <div className="relative">
                      <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-lg font-bold text-text-muted">
                        $
                      </span>
                      <input
                        id="newSplitAmountInput"
                        ref={splitAmountInputRef}
                        type="number"
                        step="50"
                        onWheel={(event) => event.currentTarget.blur()}
                        value={newSplitAmount || ""}
                        onChange={(e) =>
                          setNewSplitAmount(Math.max(0, parseInt(e.target.value, 10) || 0))
                        }
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleAddSplitPayment();
                          }
                        }}
                        placeholder="0"
                        className="h-12 w-full rounded-xl border border-border bg-surface px-3 pl-8 text-xl font-black text-text-primary tabular-nums focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                      />
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                      <button
                        type="button"
                        onClick={() => {
                          setNewSplitAmount(faltaPorCubrir);
                          enfocarValorDelPago();
                        }}
                        disabled={faltaPorCubrir <= 0}
                        className="text-xs font-bold text-primary hover:underline disabled:opacity-50 disabled:no-underline"
                      >
                        Cubrir saldo restante ({formatMoneyFull(faltaPorCubrir)})
                      </button>
                      {newSplitAmount > faltaPorCubrir && faltaPorCubrir > 0 && (
                        <span className="text-xs font-semibold text-amber-800">
                          Supera lo que falta por {formatMoneyFull(newSplitAmount - faltaPorCubrir)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="newSplitRefInput"
                      className="mb-1.5 block text-xs font-bold text-text-muted"
                    >
                      Referencia / Comprobante
                    </label>
                    <input
                      id="newSplitRefInput"
                      type="text"
                      value={newSplitReference}
                      onChange={(e) => setNewSplitReference(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddSplitPayment();
                        }
                      }}
                      placeholder={metodoNuevoPago.ayudaReferencia}
                      className="h-12 w-full rounded-xl border border-border bg-surface px-3 text-sm font-medium focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="hidden text-xs text-text-muted sm:inline">
                    Enter también agrega el pago.
                  </span>
                  <button
                    type="button"
                    onClick={handleAddSplitPayment}
                    className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary px-6 text-sm font-black text-primary-fg shadow-xs transition-colors hover:bg-primary-dark active:scale-95 sm:w-auto"
                  >
                    <span aria-hidden="true">+</span>
                    <span>
                      Agregar pago
                      {newSplitAmount > 0 && (
                        <span className="hidden sm:inline"> · {metodoNuevoPago.etiqueta}</span>
                      )}
                      {newSplitAmount > 0 ? ` ${formatMoneyFull(newSplitAmount)}` : ""}
                    </span>
                  </button>
                </div>
              </div>
            ) : sobranteDePagos > 0 ? (
              <div
                role="status"
                className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm font-semibold text-rose-800"
              >
                Los pagos superan el total por {formatMoneyFull(sobranteDePagos)}. Quita o
                ajusta un pago para que sumen exactamente {formatMoneyFull(totals.total)}.
              </div>
            ) : (
              <div
                role="status"
                className="flex items-center gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm font-semibold text-emerald-900"
              >
                <span
                  aria-hidden="true"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-sm font-black text-white"
                >
                  ✓
                </span>
                <span>El total quedó cubierto. Ya puedes cobrar.</span>
              </div>
            )}

            {/* Verificación bancaria para la porción de transferencia en pagos divididos */}
            {(splitPayments.some((p) => p.method === "TRANSFERENCIA") ||
              newSplitMethod === "TRANSFERENCIA") && (
              <div className="rounded-2xl border border-primary/30 bg-primary/5 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold text-primary flex items-center gap-1.5">
                    <span>📱</span>
                    <span>
                      Verificar transferencia bancaria (
                      {formatMoneyFull(
                        verifyingAmount > 0
                          ? verifyingAmount
                          : (splitPayments
                              .filter((p) => p.method === "TRANSFERENCIA")
                              .reduce((acc, p) => acc + p.amount, 0) || newSplitAmount)
                      )}
                      )
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleVerificarTransferencia()}
                      disabled={isVerifyingBank || bankCooldownActive}
                      className="rounded-xl border border-primary bg-primary px-3 py-1.5 text-xs font-black text-primary-fg hover:bg-primary-dark transition-colors disabled:cursor-wait disabled:opacity-60"
                    >
                      {isVerifyingBank ? "Consultando el banco…" : "Verificar en Bancolombia"}
                    </button>
                    {renderOptionalPhotoControl()}
                  </div>
                </div>

                {renderOptionalPhotoPreview()}

                {isVerifyingBank && (
                  <div
                    role="status"
                    className="space-y-1.5 rounded-xl border border-primary/20 bg-surface p-2.5"
                  >
                    <div className="flex items-center justify-between text-xs font-semibold text-primary">
                      <span className="flex items-center gap-2">
                        <span className="relative flex h-2 w-2">
                          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
                          <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
                        </span>
                        {etiquetaPasoProgreso(activeBankJob?.resultado?.progreso?.paso)}
                      </span>
                      <span className="font-mono text-xs font-bold text-text-muted">
                        ⏱️ {formatoDuracionVerificacion(bankElapsedSeconds) || "0 s"} · {activeBankJob?.resultado?.progreso?.pct ?? 0}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-alt">
                      <div
                        className="h-full rounded-full bg-primary transition-all duration-300"
                        style={{
                          width: `${activeBankJob?.resultado?.progreso?.pct ?? 0}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {bankStartError && (
                  <div
                    role="alert"
                    className="space-y-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs font-medium text-rose-900"
                  >
                    <p>{bankStartError}</p>
                    {bankCooldownActive ? (
                      <p className="font-semibold">
                        Se pausaron más consultas en esta pantalla. Reanuda solo
                        cuando Bancolombia permita iniciar sesión normalmente;
                        luego recarga el POS.
                      </p>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleVerificarTransferencia()}
                        className="rounded-lg border border-rose-500/40 bg-surface px-2.5 py-1 text-xs font-bold text-rose-900 hover:bg-rose-500/10"
                      >
                        Reintentar
                      </button>
                    )}
                    <BankDiagnosticoPanel
                      diagnostico={
                        bankStartError
                          ? null
                          : bankResult?.diagnostico ?? lastBankDiagnostico
                      }
                      falloPrevio={lastBankFalloPrevio}
                      falloInicio={bankStartError}
                    />
                  </div>
                )}

                {bankTimedOut && (
                  <div
                    role="alert"
                    className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs font-medium text-amber-900"
                  >
                    <p>
                      La consulta al banco superó los 5 minutos y se detuvo. No se confirmó ningún pago.
                    </p>
                    <button
                      type="button"
                      onClick={() => void handleVerificarTransferencia()}
                      className="rounded-lg border border-amber-500/40 bg-surface px-2.5 py-1 text-xs font-bold text-amber-900 hover:bg-amber-500/10"
                    >
                      Reintentar
                    </button>
                  </div>
                )}

                {activeBankJob?.estado === "esperando_otp" && (
                  <p
                    role="status"
                    className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs font-medium text-amber-900"
                  >
                    El banco pide un código: ingrésalo en la consola del nodo local
                  </p>
                )}

                {activeBankJob?.estado === "sin_coincidencia" && (
                  <div
                    role="status"
                    className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs font-medium text-amber-900"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p>
                        No entró un pago de{" "}
                        {formatMoneyFull(
                          verifyingAmount ||
                            (splitPayments.find(
                              (p) => p.method === "TRANSFERENCIA"
                            )?.amount || totals.total)
                        )}{" "}
                        hoy.
                      </p>
                      {bankDurationSeconds !== null && (
                        <span className="shrink-0 font-mono text-[11px] text-amber-800/80">
                          ⏱️ {formatoDuracionVerificacion(bankDurationSeconds)}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleVerificarTransferencia()}
                      className="rounded-lg border border-amber-500/40 bg-surface px-2.5 py-1 text-xs font-bold text-amber-900 hover:bg-amber-500/10"
                    >
                      Reintentar
                    </button>
                  </div>
                )}

                {activeBankJob?.estado === "ambiguo" && (
                  <div
                    role="status"
                    className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs font-medium text-amber-900"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p>El banco encontró varios pagos con este valor. Elige el correcto para aplicarlo:</p>
                      {bankDurationSeconds !== null && (
                        <span className="shrink-0 font-mono text-[11px] text-amber-800/80">
                          ⏱️ {formatoDuracionVerificacion(bankDurationSeconds)}
                        </span>
                      )}
                    </div>
                    {ambiguousCandidates.length > 0 ? (
                      <div className="space-y-2">
                        {ambiguousCandidates.map((candidato) => (
                          <button
                            key={candidato.id}
                            type="button"
                            onClick={() => aplicarCandidato(candidato)}
                            className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-left text-xs font-semibold text-text-secondary transition-colors hover:border-primary hover:text-primary"
                          >
                            <span className="block font-bold text-text-primary">
                              {candidato.pagadorNombre}
                            </span>
                            <span className="mt-0.5 block font-mono text-[11px]">
                              {candidato.referencia}
                            </span>
                            <span className="mt-0.5 block">
                              {formatMoneyFull(Number(candidato.valor))}
                              {candidato.fecha
                                ? ` · ${formatSpanishLongDate(candidato.fecha)}`
                                : ""}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p>No se pudieron cargar los candidatos. Reintenta la verificación.</p>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleVerificarTransferencia()}
                      className="rounded-lg border border-amber-500/40 bg-surface px-2.5 py-1 text-xs font-bold text-amber-900 hover:bg-amber-500/10"
                    >
                      Reintentar
                    </button>
                  </div>
                )}

                {bankTerminalError && (
                  <div
                    role="alert"
                    className="space-y-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs font-medium text-rose-900"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p>{bankTerminalError}</p>
                      {bankDurationSeconds !== null && (
                        <span className="shrink-0 font-mono text-[11px] text-rose-800/80">
                          ⏱️ {formatoDuracionVerificacion(bankDurationSeconds)}
                        </span>
                      )}
                    </div>
                    {bankCooldownActive ? (
                      <p className="font-semibold">
                        Se pausaron más consultas en esta pantalla. Reanuda solo
                        cuando Bancolombia permita iniciar sesión normalmente;
                        luego recarga el POS.
                      </p>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleVerificarTransferencia()}
                        className="rounded-lg border border-rose-500/40 bg-surface px-2.5 py-1 text-xs font-bold text-rose-900 hover:bg-rose-500/10"
                      >
                        Reintentar
                      </button>
                    )}
                    <BankDiagnosticoPanel
                      diagnostico={
                        bankStartError
                          ? null
                          : bankResult?.diagnostico ?? lastBankDiagnostico
                      }
                      falloPrevio={lastBankFalloPrevio}
                      falloInicio={bankStartError}
                    />
                  </div>
                )}

                {resolvedCandidate && (
                  <div
                    data-testid="bank-verification-confirmation-split"
                    className="space-y-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-600 text-xs font-black text-white"
                        >
                          ✓
                        </span>
                        <span className="text-xs font-bold text-emerald-950">
                          Transferencia confirmada y aplicada
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        {bankDurationSeconds !== null && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-600/15 px-2 py-0.5 font-mono text-[11px] font-bold text-emerald-800">
                            ⏱️ Verificado en{" "}
                            {formatoDuracionVerificacion(bankDurationSeconds)}
                          </span>
                        )}
                        <span className="font-mono text-xs font-bold text-emerald-900">
                          {resolvedCandidate.referencia}
                        </span>
                      </div>
                    </div>
                    <div className="text-xs text-emerald-900">
                      <span>Pagador: <strong>{resolvedCandidate.pagadorNombre}</strong></span>
                      {resolvedCandidate.fecha && (
                        <span> · {formatSpanishLongDate(resolvedCandidate.fecha)}</span>
                      )}
                    </div>
                    {((bankResult?.diagnostico?.intentos_previos?.length ?? 0) > 0 ||
                      lastBankFalloPrevio !== null) && (
                      <BankDiagnosticoPanel
                        diagnostico={bankResult?.diagnostico ?? lastBankDiagnostico}
                        falloPrevio={lastBankFalloPrevio}
                        label="🔍 Ver diagnóstico técnico e historial del PC"
                      />
                    )}
                  </div>
                )}
              </div>
            )}
            </div>
          </div>
        ) : (
          /* ======================================================== */
          /* MODO UNA SOLA FORMA DE PAGO (FLUJO DIRECTO)              */
          /* ======================================================== */
          <div className="grid gap-4 @5xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] @5xl:items-start">
            {/* Métodos de Pago */}
            <div className="pos-payment-methods" role="group" aria-label="Método de pago">
              <span className="mb-2 block text-xs font-bold uppercase tracking-wider text-text-muted">
                Método de Pago
              </span>
              <div className="grid grid-cols-2 gap-2.5 @xl:grid-cols-4 @5xl:grid-cols-2">
                {METODOS_PAGO.map((m) => {
                  const isSelected = selectedMethod === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => {
                        if (m.id === "EFECTIVO") {
                          // Volver a efectivo desde otro método: vacío, como al abrir.
                          if (selectedMethod !== "EFECTIVO") setCashReceived(0);
                        } else {
                          setCashReceived(totals.total);
                        }
                        setSelectedMethod(m.id);
                      }}
                      className={`pos-payment-method-option flex min-h-[5.5rem] flex-col items-center justify-center rounded-2xl border-2 p-3 text-center transition-all ${
                        isSelected
                          ? "border-primary bg-primary/10 text-primary font-bold shadow-xs ring-2 ring-primary/20"
                          : "border-border bg-surface hover:border-primary/50 hover:bg-surface-alt text-text-secondary"
                      }`}
                    >
                      <span aria-hidden="true" className="mb-1 text-2xl">{m.icono}</span>
                      <span className="text-sm font-bold leading-tight">{m.etiqueta}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Detalle del método elegido */}
            <div className="@container min-w-0 space-y-4">
            {/* Panel específico de Efectivo con atajos COP */}
            {selectedMethod === "EFECTIVO" && (
              <div className="pos-payment-cash-card grid gap-4 rounded-2xl border border-border bg-surface p-4 @xl:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-3">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="cashReceivedInput"
                    className="text-xs font-bold uppercase tracking-wide text-text-secondary"
                  >
                    Efectivo Recibido (COP)
                  </label>
                  <button
                    type="button"
                    onClick={() => setCashReceived(totals.total)}
                    className="text-xs font-bold text-primary hover:underline"
                  >
                    Monto Exacto
                  </button>
                </div>

                <div className="relative">
                  <span className="absolute left-4 top-1/2 -translate-y-1/2 text-xl font-bold text-text-muted">
                    $
                  </span>
                  <input
                    id="cashReceivedInput"
                    ref={cashInputRef}
                    type="number"
                    step="50"
                    onWheel={(event) => event.currentTarget.blur()}
                    value={cashReceived || ""}
                    onChange={(e) =>
                      setCashReceived(Math.max(0, parseInt(e.target.value, 10) || 0))
                    }
                    placeholder="0"
                    className="pos-payment-cash-input h-16 w-full rounded-xl border border-border bg-surface px-4 pl-9 text-3xl font-black text-text-primary tabular-nums focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 shadow-xs"
                  />
                </div>

                {/* Atajos de billetes colombianos */}
                <div className="pos-payment-cash-shortcuts flex flex-wrap items-center gap-2">
                  <span className="mr-1 w-full text-xs font-bold text-text-muted">Sumar billetes:</span>
                  {[10000, 20000, 50000, 100000].map((val) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => handleAddCashShortcut(val)}
                      className="rounded-lg border border-border bg-surface-alt px-3 py-2 text-sm font-black text-text-secondary tabular-nums hover:bg-surface-dark hover:text-text-inverse hover:border-surface-dark transition-colors active:scale-95"
                    >
                      +{formatMoneyFull(val)}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setCashReceived(0)}
                    className="rounded-lg border border-border bg-surface-alt px-3 py-2 text-sm font-medium text-text-muted hover:text-rose-600 transition-colors"
                  >
                    Cero
                  </button>
                </div>
                </div>

                {/* Banner de Cambio / Vueltas: el dato que el cajero mira antes de cobrar */}
                <div
                  aria-live="polite"
                  className={`pos-payment-change-panel flex flex-col justify-center gap-2 rounded-xl border p-4 ${
                    cashReceived >= totals.total
                      ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-800"
                      : "bg-amber-500/10 border-amber-500/30 text-amber-800"
                  }`}
                >
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center gap-2">
                      <span aria-hidden="true" className="text-lg">
                        {cashReceived >= totals.total ? "💵" : "⚠️"}
                      </span>
                      <span className="text-xs font-bold uppercase tracking-wider">
                        {cashReceived >= totals.total ? "Cambio a devolver" : "Faltante"}
                      </span>
                    </div>
                    <div className="pos-payment-change-amount text-4xl font-black tracking-tight tabular-nums">
                      {cashReceived >= totals.total
                        ? formatMoneyFull(change)
                        : formatMoneyFull(totals.total - cashReceived)}
                    </div>
                  </div>

                  {cashReceived > 0 && cashReceived < totals.total && (
                    <button
                      type="button"
                      onClick={() => {
                        const efectivo = cashReceived;
                        const faltante = totals.total - cashReceived;
                        setSplitPayments([
                          {
                            id: `split-cash-${Date.now()}`,
                            method: "EFECTIVO",
                            amount: efectivo,
                          },
                          {
                            id: `split-transfer-${Date.now() + 1}`,
                            method: "TRANSFERENCIA",
                            amount: faltante,
                          },
                        ]);
                        setNewSplitAmount(0);
                        setPaymentMode("VARIAS_FORMAS");
                        void handleVerificarTransferencia(faltante);
                      }}
                      className="mt-1 w-full rounded-xl border border-primary bg-primary px-3 py-2.5 text-xs font-black text-primary-fg hover:bg-primary-dark transition-all flex items-center justify-center gap-2 shadow-xs"
                    >
                      <span>📱</span>
                      <span>
                        Pagar faltante con Transferencia ({formatMoneyFull(totals.total - cashReceived)}) y verificar
                      </span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Verificación bancaria y foto opcional para Transferencia */}
            {selectedMethod === "TRANSFERENCIA" && (
              <div className="rounded-2xl border border-border bg-surface p-4 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleVerificarTransferencia()}
                    disabled={isVerifyingBank || bankCooldownActive}
                    className="rounded-xl border border-primary bg-primary/10 px-3 py-1.5 text-xs font-black text-primary transition-colors hover:bg-primary/20 disabled:cursor-wait disabled:opacity-60"
                  >
                    {isVerifyingBank ? "Consultando el banco…" : "Verificar transacción"}
                  </button>
                  {renderOptionalPhotoControl()}
                  {isVerifyingBank && bankConsultedOn && (
                    <span role="status" className="text-xs font-medium text-text-muted">
                      Hoy, {formatSpanishDayMonth(bankConsultedOn)}
                    </span>
                  )}
                </div>

                {renderOptionalPhotoPreview()}

                {/* Progreso granular del banco en tiempo real */}
                {isVerifyingBank && (
                  <div
                    role="status"
                    data-testid="pos-bank-progreso"
                    className="space-y-1.5 rounded-xl border border-primary/20 bg-primary/5 p-2.5"
                  >
                    <div className="flex items-center justify-between text-xs font-semibold text-primary">
                      <span className="flex items-center gap-2">
                        <span className="relative flex h-2 w-2">
                          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
                          <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
                        </span>
                        {etiquetaPasoProgreso(activeBankJob?.resultado?.progreso?.paso)}
                      </span>
                      <span className="font-mono text-xs font-bold text-text-muted">
                        ⏱️ {formatoDuracionVerificacion(bankElapsedSeconds) || "0 s"} · {activeBankJob?.resultado?.progreso?.pct ?? 0}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-alt">
                      <div
                        className="h-full rounded-full bg-primary transition-all duration-300"
                        style={{
                          width: `${activeBankJob?.resultado?.progreso?.pct ?? 0}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {bankStartError && (
                  <div
                    role="alert"
                    className="space-y-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs font-medium text-rose-900"
                  >
                    <p>{bankStartError}</p>
                    {bankCooldownActive ? (
                      <p className="font-semibold">
                        Se pausaron más consultas en esta pantalla. Reanuda solo
                        cuando Bancolombia permita iniciar sesión normalmente;
                        luego recarga el POS.
                      </p>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleVerificarTransferencia()}
                        className="rounded-lg border border-rose-500/40 bg-surface px-2.5 py-1 text-xs font-bold text-rose-900 hover:bg-rose-500/10"
                      >
                        Reintentar
                      </button>
                    )}
                    <BankDiagnosticoPanel
                      diagnostico={bankResult?.diagnostico ?? lastBankDiagnostico}
                      falloPrevio={lastBankFalloPrevio}
                    />
                  </div>
                )}

                {bankTimedOut && (
                  <div
                    role="alert"
                    className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs font-medium text-amber-900"
                  >
                    <p>
                      La consulta al banco superó los 5 minutos y se detuvo. No
                      se confirmó ningún pago.
                    </p>
                    <button
                      type="button"
                      onClick={() => void handleVerificarTransferencia()}
                      className="rounded-lg border border-amber-500/40 bg-surface px-2.5 py-1 text-xs font-bold text-amber-900 hover:bg-amber-500/10"
                    >
                      Reintentar
                    </button>
                  </div>
                )}

                {activeBankJob?.estado === "esperando_otp" && (
                  <p
                    role="status"
                    className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs font-medium text-amber-900"
                  >
                    El banco pide un código: ingrésalo en la consola del nodo local
                  </p>
                )}

                {activeBankJob?.estado === "sin_coincidencia" && (
                  <div
                    role="status"
                    className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs font-medium text-amber-900"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p>
                        No entró un pago de {formatMoneyFull(verifyingAmount || totals.total)} hoy.
                      </p>
                      {bankDurationSeconds !== null && (
                        <span className="shrink-0 font-mono text-[11px] text-amber-800/80">
                          ⏱️ {formatoDuracionVerificacion(bankDurationSeconds)}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleVerificarTransferencia()}
                      className="rounded-lg border border-amber-500/40 bg-surface px-2.5 py-1 text-xs font-bold text-amber-900 hover:bg-amber-500/10"
                    >
                      Reintentar
                    </button>
                  </div>
                )}

                {activeBankJob?.estado === "ambiguo" && (
                  <div
                    role="status"
                    className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs font-medium text-amber-900"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p>El banco encontró varios pagos con este valor. Elegí el correcto:</p>
                      {bankDurationSeconds !== null && (
                        <span className="shrink-0 font-mono text-[11px] text-amber-800/80">
                          ⏱️ {formatoDuracionVerificacion(bankDurationSeconds)}
                        </span>
                      )}
                    </div>
                    {ambiguousCandidates.length > 0 ? (
                      <div className="space-y-2">
                        {ambiguousCandidates.map((candidato) => (
                          <button
                            key={candidato.id}
                            type="button"
                            onClick={() => aplicarCandidato(candidato)}
                            className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-left text-xs font-semibold text-text-secondary transition-colors hover:border-primary hover:text-primary"
                          >
                            <span className="block font-bold text-text-primary">
                              {candidato.pagadorNombre}
                            </span>
                            <span className="mt-0.5 block font-mono text-[11px]">
                              {candidato.referencia}
                            </span>
                            <span className="mt-0.5 block">
                              {formatMoneyFull(Number(candidato.valor))}
                              {candidato.fecha
                                ? ` · ${formatSpanishLongDate(candidato.fecha)}`
                                : ""}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p>No se pudieron cargar los candidatos. Reintentá la verificación.</p>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleVerificarTransferencia()}
                      className="rounded-lg border border-amber-500/40 bg-surface px-2.5 py-1 text-xs font-bold text-amber-900 hover:bg-amber-500/10"
                    >
                      Reintentar
                    </button>
                  </div>
                )}

                {bankTerminalError && (
                  <div
                    role="alert"
                    className="space-y-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs font-medium text-rose-900"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p>{bankTerminalError}</p>
                      {bankDurationSeconds !== null && (
                        <span className="shrink-0 font-mono text-[11px] text-rose-800/80">
                          ⏱️ {formatoDuracionVerificacion(bankDurationSeconds)}
                        </span>
                      )}
                    </div>
                    {bankCooldownActive ? (
                      <p className="font-semibold">
                        Se pausaron más consultas en esta pantalla. Reanuda solo
                        cuando Bancolombia permita iniciar sesión normalmente;
                        luego recarga el POS.
                      </p>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleVerificarTransferencia()}
                        className="rounded-lg border border-rose-500/40 bg-surface px-2.5 py-1 text-xs font-bold text-rose-900 hover:bg-rose-500/10"
                      >
                        Reintentar
                      </button>
                    )}
                    <BankDiagnosticoPanel
                      diagnostico={bankResult?.diagnostico ?? lastBankDiagnostico}
                      falloPrevio={lastBankFalloPrevio}
                    />
                  </div>
                )}

                {resolvedCandidate && (
                  <div
                    data-testid="bank-verification-confirmation"
                    className="space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-600 text-sm font-black text-white"
                        >
                          ✓
                        </span>
                        <p className="text-sm font-bold text-emerald-900">
                          Pago confirmado
                        </p>
                      </div>
                      {bankDurationSeconds !== null && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-600/15 px-2 py-0.5 font-mono text-[11px] font-bold text-emerald-800">
                          ⏱️ Verificado en{" "}
                          {formatoDuracionVerificacion(bankDurationSeconds)}
                        </span>
                      )}
                    </div>
                    <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                      <div>
                        <dt className="font-bold uppercase tracking-wide text-emerald-800/70">
                          Pagador
                        </dt>
                        <dd className="font-semibold text-emerald-950">
                          {resolvedCandidate.pagadorNombre}
                        </dd>
                      </div>
                      {resolvedCandidate.nitter &&
                        !NITS_CONSUMIDOR_FINAL.has(resolvedCandidate.nitter) && (
                          <div>
                            <dt className="font-bold uppercase tracking-wide text-emerald-800/70">
                              NIT del cliente
                            </dt>
                            <dd className="font-mono font-semibold text-emerald-950">
                              {resolvedCandidate.nitter}
                            </dd>
                          </div>
                        )}
                      {resolvedCandidate.clienteNombre && (
                        <div>
                          <dt className="font-bold uppercase tracking-wide text-emerald-800/70">
                            Cliente
                          </dt>
                          <dd className="font-semibold text-emerald-950">
                            {resolvedCandidate.clienteNombre}
                          </dd>
                        </div>
                      )}
                      <div>
                        <dt className="font-bold uppercase tracking-wide text-emerald-800/70">
                          Valor
                        </dt>
                        <dd className="font-semibold text-emerald-950">
                          {formatMoneyFull(Number(resolvedCandidate.valor))}
                        </dd>
                      </div>
                      <div>
                        <dt className="font-bold uppercase tracking-wide text-emerald-800/70">
                          Fecha del movimiento
                        </dt>
                        <dd className="font-semibold text-emerald-950">
                          {formatSpanishLongDate(resolvedCandidate.fecha) ||
                            resolvedCandidate.fecha}
                        </dd>
                      </div>
                      <div className="sm:col-span-2">
                        <dt className="font-bold uppercase tracking-wide text-emerald-800/70">
                          Referencia bancaria
                        </dt>
                        <dd className="font-mono font-semibold text-emerald-950">
                          {resolvedCandidate.referencia}
                        </dd>
                      </div>
                    </dl>
                    {reviewedNote && (
                      <p className="text-[11px] font-medium text-emerald-800/80">
                        {reviewedNote}
                      </p>
                    )}
                    {((bankResult?.diagnostico?.intentos_previos?.length ?? 0) > 0 ||
                      lastBankFalloPrevio !== null) && (
                      <BankDiagnosticoPanel
                        diagnostico={bankResult?.diagnostico ?? lastBankDiagnostico}
                        falloPrevio={lastBankFalloPrevio}
                        label="🔍 Ver diagnóstico técnico e historial del PC"
                      />
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Campos adicionales para Datáfono */}
            {selectedMethod === "DATAFONO" && (
              <div className="space-y-2 rounded-2xl border border-border bg-surface p-4">
                <label
                  htmlFor="refInputDatafono"
                  className="block text-xs font-bold uppercase tracking-wide text-text-secondary"
                >
                  Número de Aprobación Datáfono / Voucher
                </label>
                <input
                  id="refInputDatafono"
                  type="text"
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  placeholder="Ej. Aprobación 8921 / Voucher Visa"
                  className="h-12 w-full rounded-xl border border-border bg-surface px-3 text-base font-medium focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>
            )}
            </div>
          </div>
        )}
        </section>
      </div>

      {/* Pie: errores del cobro y botones siempre a la vista */}
      <div className="pos-payment-footer shrink-0 border-t border-border bg-surface px-4 pb-[calc(var(--safe-bottom)+0.75rem)] pt-3 lg:bg-surface-alt lg:px-6 lg:py-4">
        {errorMessage && (
          <div
            role="alert"
            className="mb-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700"
          >
            {errorMessage}
          </div>
        )}
        <div className="pos-payment-footer-actions flex flex-col-reverse items-center justify-between gap-2.5 lg:flex-row lg:gap-3">
          <div className="pos-payment-footer-secundario flex w-full gap-2 lg:w-auto">
            <button
              type="button"
              onClick={cerrarCobro}
              title="Cancela este cobro y vuelve al carrito de esta venta para cambiarla"
              className="h-11 flex-1 whitespace-nowrap rounded-xl border border-border bg-surface px-3 text-sm font-bold text-text-secondary transition-colors hover:bg-surface-alt lg:h-auto lg:flex-none lg:px-5 lg:py-3"
            >
              Volver al carrito
            </button>
            {minimizable && (
              <button
                type="button"
                onClick={handleMinimizar}
                disabled={isSubmitting}
                title="El cobro queda en espera (la verificación sigue) y la caja pasa a otra venta"
                className="flex h-11 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-primary/40 bg-surface px-3 text-sm font-bold text-primary transition-colors hover:bg-primary/5 disabled:cursor-not-allowed disabled:opacity-50 lg:h-auto lg:flex-none lg:px-5 lg:py-3"
              >
                <span>
                  Minimizar<span className="sr-only lg:not-sr-only"> y atender otra venta</span>
                </span>
                <kbd className="hidden rounded border border-border bg-surface-alt px-1 font-mono text-[10px] text-text-muted lg:inline">
                  F2
                </kbd>
              </button>
            )}
          </div>

          <div className="flex w-full flex-col items-stretch gap-2 lg:w-auto lg:flex-row lg:items-center lg:gap-4">
            <span
              aria-live="polite"
              data-testid="pos-payment-aviso"
              className={`text-center text-sm font-bold empty:hidden lg:text-right ${
                avisoCobro?.tono === "error"
                  ? "text-rose-700"
                  : avisoCobro?.tono === "listo"
                    ? "text-emerald-700"
                    : "text-amber-800"
              }`}
            >
              {avisoCobro?.texto}
            </span>
            <button
              type="button"
              disabled={isSubmitting || !puedeCobrar}
              onClick={handleConfirmSale}
              className={`flex h-13 w-full items-center justify-center gap-2 rounded-2xl px-8 text-base font-black text-primary-fg transition-all lg:h-auto lg:w-auto lg:rounded-xl lg:py-3.5 lg:shadow-lg ${
                isSubmitting || !puedeCobrar
                  ? "bg-primary/50 cursor-not-allowed opacity-75"
                  : "bg-primary hover:bg-primary-dark active:scale-95"
              }`}
            >
              {isSubmitting ? (
                <span>Procesando venta...</span>
              ) : (
                <>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} className="h-5 w-5">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                  <span>Cobrar {formatMoneyFull(totals.total)}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
