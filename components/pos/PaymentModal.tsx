"use client";

import { useCallback, useEffect, useRef, useState, useId, useTransition } from "react";
import { useSWRConfig } from "swr";
import { usePOSStore } from "@/lib/pos/store";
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
  calculateChange,
  calculateSplitPayments,
} from "@/lib/pos/calculations";
import { sanitizeBancolombiaReference } from "@/lib/pos/bancolombia";
import {
  prepararFotoComprobante,
  type ComprobanteFotoPreparada,
} from "@/lib/pos/imageCompression";
import { listTerceros } from "@/lib/erp/client";
import type { Tercero } from "@/lib/erp/types";
import type { PaymentMethod, PaymentEntry, SalePayload } from "@/lib/pos/types";
import { useToastOptional } from "@/lib/ui/Toast";

interface PaymentModalProps {
  tenant?: string;
  cashierName?: string;
  onSaleComplete?: (sale: SalePayload) => void;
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

export function PaymentModal({
  tenant = "motoshop",
  cashierName = "Cajero Principal",
  onSaleComplete,
}: PaymentModalProps): JSX.Element | null {
  const { mutate } = useSWRConfig();
  const toast = useToastOptional();
  const isPaymentModalOpen = usePOSStore((s) => s.isPaymentModalOpen);
  const closePaymentModal = usePOSStore((s) => s.closePaymentModal);
  const cart = usePOSStore((s) => s.cart);
  const customer = usePOSStore((s) => s.customer);
  const setCustomer = usePOSStore((s) => s.setCustomer);
  const documentType = usePOSStore((s) => s.documentType);
  const setDocumentType = usePOSStore((s) => s.setDocumentType);
  const session = usePOSStore((s) => s.session);
  const recordSaleInSession = usePOSStore((s) => s.recordSaleInSession);
  const setLastSale = usePOSStore((s) => s.setLastSale);
  const openReceipt = usePOSStore((s) => s.openReceipt);
  const clearCart = usePOSStore((s) => s.clearCart);
  const getTotals = usePOSStore((s) => s.getTotals);

  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cashInputRef = useRef<HTMLInputElement>(null);

  const totals = getTotals();

  // Estado del pago
  const [selectedMethod, setSelectedMethod] = useState<PaymentMethod>("EFECTIVO");
  const [cashReceived, setCashReceived] = useState<number>(totals.total);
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
  const [customerNit, setCustomerNit] = useState(customer.nit);
  const [customerName, setCustomerName] = useState(customer.name);
  const [customerSearchQuery, setCustomerSearchQuery] = useState("");
  const [customerSearchResults, setCustomerSearchResults] = useState<Tercero[]>([]);
  const [isSearchingCustomer, setIsSearchingCustomer] = useState(false);
  const [showManualCustomerInput, setShowManualCustomerInput] = useState(false);

  // Foto opcional del comprobante de transferencia
  const [receiptPhoto, setReceiptPhoto] = useState<ComprobanteFotoPreparada | null>(null);
  const [isPreparingPhoto, setIsPreparingPhoto] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);

  // Verificación bancaria contra el nodo local (el scrape vive fuera del request)
  const [bankJobId, setBankJobId] = useState<string | null>(null);
  const [bankCandidateList, setBankCandidateList] = useState<BankCandidato[] | null>(null);
  const [selectedBankCandidate, setSelectedBankCandidate] = useState<BankCandidato | null>(null);
  const [bankStartError, setBankStartError] = useState<string | null>(null);
  const [bankCooldownBlocked, setBankCooldownBlocked] = useState(false);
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
  useEffect(() => {
    if (isPaymentModalOpen) {
      const clienteActual = usePOSStore.getState().customer;
      setPaymentMode("UNA_FORMA");
      setCashReceived(totals.total);
      setSelectedMethod("EFECTIVO");
      setReference("");
      setErrorMessage(null);
      setIsEditingCustomer(false);
      setShowManualCustomerInput(false);
      setCustomerSearchQuery("");
      setCustomerSearchResults([]);
      setCustomerNit(clienteActual.nit);
      setCustomerName(clienteActual.name);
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
  }, [isPaymentModalOpen, totals.total]);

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
        setCustomer({ ...customer, name: candidato.pagadorNombre });
        setCustomerName(candidato.pagadorNombre);
      }
    },
    [customer, setCustomer],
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
    bankCooldownBlocked || esErrorDePausaBancaria(activeBankJob?.error);
  const reviewedNote = reviewedMovementsNote(bankResult?.movimientos, bankResult?.ventana);

  useEffect(() => {
    if (esErrorDePausaBancaria(activeBankJob?.error)) {
      // La sesión del banco tiene enfriamiento. Mantén bloqueada otra consulta
      // durante esta sesión de la pantalla, incluso si se cierra y reabre el modal.
      setBankCooldownBlocked(true);
    }
  }, [activeBankJob?.error, activeBankJob?.job_id]);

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
      const nitter = customerNit.trim();
      const nombreEsperado = customerName.trim();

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

  // Búsqueda en vivo de clientes por NIT o Nombre
  useEffect(() => {
    const query = customerSearchQuery.trim();
    if (query.length < 2) {
      setCustomerSearchResults([]);
      setIsSearchingCustomer(false);
      return;
    }

    let active = true;
    setIsSearchingCustomer(true);
    const timer = setTimeout(async () => {
      try {
        const results = await listTerceros({ search: query, limit: 6 });
        if (active) {
          setCustomerSearchResults(results ?? []);
        }
      } catch {
        if (active) setCustomerSearchResults([]);
      } finally {
        if (active) setIsSearchingCustomer(false);
      }
    }, 250);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [customerSearchQuery]);

  // Manejo de diálogo nativo
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isPaymentModalOpen) {
      if (!dialog.open) {
        dialog.showModal();
        setTimeout(() => cashInputRef.current?.focus(), 50);
      }
    } else {
      if (dialog.open) {
        dialog.close();
      }
    }
  }, [isPaymentModalOpen]);

  // Fallback light-dismiss
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    function handleClickOutside(event: MouseEvent): void {
      if (!dialog || event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const isInside =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!isInside) {
        closePaymentModal();
      }
    }

    dialog.addEventListener("click", handleClickOutside);
    return () => dialog.removeEventListener("click", handleClickOutside);
  }, [closePaymentModal]);

  const change =
    selectedMethod === "EFECTIVO"
      ? calculateChange(totals.total, cashReceived)
      : 0;

  const isCashComplete = selectedMethod !== "EFECTIVO" || cashReceived >= totals.total;

  const splitSummary = calculateSplitPayments(totals.total, splitPayments);
  const isMultiPaymentValid = splitSummary.isBalanced && splitPayments.length > 0;

  function handleAddCashShortcut(amount: number): void {
    setCashReceived((prev) => (prev > 0 ? prev + amount : amount));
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
  }

  function handleRemoveSplitPayment(id: string): void {
    const nextList = splitPayments.filter((p) => p.id !== id);
    setSplitPayments(nextList);
    const nextSummary = calculateSplitPayments(totals.total, nextList);
    setNewSplitAmount(Math.max(0, nextSummary.remainingDifference));
  }

  function handleSelectConsumidorFinal(): void {
    const finalCustomer = {
      ...customer,
      nit: "222222222",
      name: "CONSUMIDOR FINAL",
    };
    setCustomer(finalCustomer);
    setCustomerNit("222222222");
    setCustomerName("CONSUMIDOR FINAL");
    setCustomerSearchQuery("");
    setCustomerSearchResults([]);
    setIsEditingCustomer(false);
    setShowManualCustomerInput(false);
  }

  function handleSelectTercero(t: Tercero): void {
    const displayName =
      t.razsoc?.trim() ||
      [t.nomter, t.nomter2, t.apeter, t.apeter2].filter(Boolean).join(" ").trim() ||
      t.nomcom?.trim() ||
      "Cliente";
    const selected = {
      ...customer,
      nit: t.nitter,
      name: displayName,
      phone: t.telter || t.movter || customer.phone,
      address: t.dirter || customer.address,
    };
    setCustomer(selected);
    setCustomerNit(t.nitter);
    setCustomerName(displayName);
    setCustomerSearchQuery("");
    setCustomerSearchResults([]);
    setIsEditingCustomer(false);
    setShowManualCustomerInput(false);
  }

  function handleSaveCustomer(): void {
    setCustomer({
      ...customer,
      nit: customerNit.trim() || "222222222",
      name: customerName.trim() || "Consumidor Final",
    });
    setIsEditingCustomer(false);
    setShowManualCustomerInput(false);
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
      tenant,
      createdAt: new Date().toISOString(),
      status: "COMPLETED",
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
        closePaymentModal();
        clearCart();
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

  if (!isPaymentModalOpen) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="ops-readable pos-payment-dialog fixed inset-0 z-50 m-auto flex h-[92vh] max-h-[760px] w-[95vw] max-w-2xl flex-col overflow-hidden rounded-3xl border border-border bg-surface text-text-primary shadow-2xl backdrop:bg-black/70 backdrop:backdrop-blur-sm p-0 animate-in fade-in zoom-in-95 duration-150"
      onCancel={(e) => {
        e.preventDefault();
        closePaymentModal();
      }}
    >
      {/* Cabecera de Cobro */}
      <div className="pos-payment-header shrink-0 border-b border-border bg-surface-dark px-6 py-4 text-text-inverse">
        <div className="pos-payment-header-main flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="pos-payment-header-icon flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-primary-fg shadow-md">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} className="h-5 w-5">
                <rect x="2" y="5" width="20" height="14" rx="2" />
                <line x1="2" y1="10" x2="22" y2="10" />
              </svg>
            </div>
            <div>
              <h2 id={titleId} className="pos-payment-header-title text-lg font-black tracking-tight text-text-inverse leading-tight">
                Finalizar Venta y Cobro
              </h2>
              <p className="pos-payment-header-subtitle text-xs text-text-muted">
                {cart.length} ítems • {totals.itemCount % 1 === 0 ? totals.itemCount : Number(totals.itemCount.toFixed(3))} {totals.itemCount === 1 ? "unidad" : "unidades/peso"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={closePaymentModal}
            className="rounded-lg p-1.5 text-text-muted hover:bg-surface-dark-alt hover:text-text-inverse"
            aria-label="Cerrar modal de cobro"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-5 w-5">
              <path d="M18 6L6 18M6 6l12 12" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        {/* Display Gigante del Total a Pagar */}
        <div className="pos-payment-total-card mt-4 rounded-2xl border border-surface-dark-alt bg-surface-dark-alt/80 p-4 text-center">
          <span className="pos-payment-total-label text-xs font-bold uppercase tracking-widest text-text-muted">
            Total a Cobrar
          </span>
          <div className="pos-payment-total-amount mt-0.5 text-4xl font-black tracking-tight text-primary">
            {formatMoneyFull(totals.total)}
          </div>
          <div className="pos-payment-total-details mt-1 flex items-center justify-center gap-3 text-xs text-text-muted">
            <span>Subtotal: {formatMoneyFull(totals.subtotal)}</span>
            {totals.totalDiscount > 0 && (
              <span>• Dcto: -{formatMoneyFull(totals.totalDiscount)}</span>
            )}
            {totals.totalVat > 0 && (
              <span>• IVA: +{formatMoneyFull(totals.totalVat)}</span>
            )}
          </div>
        </div>
      </div>

      {/* Cuerpo del formulario con scroll */}
      <div className="pos-payment-body min-h-0 flex flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-6 py-4">
        {errorMessage && (
          <div className="rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs font-semibold text-rose-700">
            {errorMessage}
          </div>
        )}

        {/* Sección de Cliente y Tipo de Documento */}
        <div className="pos-payment-customer-card rounded-2xl border border-border bg-surface-alt/70 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-4 w-4 text-text-muted">
                <path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2" />
                <circle cx="12" cy="7" r="4" />
              </svg>
              <span className="text-xs font-bold uppercase tracking-wide text-text-secondary">
                Cliente y Comprobante
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleSelectConsumidorFinal}
                className={`rounded-lg px-2.5 py-1 text-xs font-bold transition-all ${
                  customer.nit === "222222222"
                    ? "bg-primary text-primary-fg shadow-xs"
                    : "bg-surface border border-border text-text-secondary hover:bg-surface-alt hover:text-text-primary"
                }`}
                title="Asignar Consumidor Final (NIT 222222222)"
              >
                👤 Consumidor Final
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsEditingCustomer(!isEditingCustomer);
                  setShowManualCustomerInput(false);
                }}
                className="rounded-lg bg-surface border border-border px-2.5 py-1 text-xs font-bold text-primary hover:bg-surface-alt transition-colors"
              >
                {isEditingCustomer ? "Cerrar" : "🔍 Buscar / Cambiar"}
              </button>
            </div>
          </div>

          {isEditingCustomer ? (
            <div className="mt-3 space-y-2.5">
              {/* Buscador de terceros en vivo */}
              <div>
                <label className="text-[11px] font-bold text-text-muted block mb-1">
                  Buscar por Cédula, NIT o Nombre
                </label>
                <div className="relative">
                  <input
                    type="text"
                    value={customerSearchQuery}
                    onChange={(e) => setCustomerSearchQuery(e.target.value)}
                    placeholder="Escribe el nombre o documento..."
                    className="w-full rounded-xl border border-border bg-surface px-3 py-2 pl-8 text-xs font-medium focus:border-primary focus:outline-none"
                    autoFocus
                  />
                  <span className="absolute left-2.5 top-2.5 text-xs text-text-muted">
                    🔍
                  </span>
                  {isSearchingCustomer && (
                    <span className="absolute right-3 top-2.5 text-xs font-bold text-primary animate-pulse">
                      Buscando...
                    </span>
                  )}
                </div>
              </div>

              {/* Lista de resultados de búsqueda */}
              {customerSearchResults.length > 0 && (
                <div className="max-h-36 overflow-y-auto rounded-xl border border-border bg-surface divide-y divide-border shadow-xs">
                  {customerSearchResults.map((t) => {
                    const name =
                      t.razsoc?.trim() ||
                      [t.nomter, t.nomter2, t.apeter, t.apeter2].filter(Boolean).join(" ").trim() ||
                      t.nomcom?.trim() ||
                      "Cliente";
                    return (
                      <button
                        key={t.nitter}
                        type="button"
                        onClick={() => handleSelectTercero(t)}
                        className="w-full text-left px-3 py-2 hover:bg-primary/10 transition-colors flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-text-primary truncate">{name}</p>
                          <p className="text-[10px] font-mono text-text-muted">NIT: {t.nitter}</p>
                        </div>
                        <span className="shrink-0 text-[10px] font-bold text-primary">
                          Seleccionar ↵
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {customerSearchQuery.trim().length >= 2 && !isSearchingCustomer && customerSearchResults.length === 0 && (
                <p className="text-[11px] text-text-muted italic px-1">
                  No se encontraron terceros registrados con ese criterio.
                </p>
              )}

              {/* Opción de ingreso manual */}
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setShowManualCustomerInput(!showManualCustomerInput)}
                  className="text-[11px] font-bold text-text-secondary hover:text-primary transition-colors flex items-center gap-1"
                >
                  <span>{showManualCustomerInput ? "▼" : "▶"}</span>
                  <span>O ingresar manualmente (nuevo cliente sin registrar)</span>
                </button>

                {showManualCustomerInput && (
                  <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2 p-2.5 rounded-xl border border-border bg-surface">
                    <div>
                      <label className="text-[11px] font-bold text-text-muted">NIT / Cédula</label>
                      <input
                        type="text"
                        value={customerNit}
                        onChange={(e) => setCustomerNit(e.target.value)}
                        placeholder="222222222"
                        className="w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium focus:border-primary focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-text-muted">Nombre o Razón Social</label>
                      <input
                        type="text"
                        value={customerName}
                        onChange={(e) => setCustomerName(e.target.value)}
                        placeholder="Consumidor Final"
                        className="w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium focus:border-primary focus:outline-none"
                      />
                    </div>
                    <div className="sm:col-span-2 flex justify-end gap-2 mt-1">
                      <button
                        type="button"
                        onClick={handleSaveCustomer}
                        className="rounded-lg bg-primary px-3 py-1 text-xs font-bold text-primary-fg"
                      >
                        Aplicar Datos
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="mt-2 flex flex-wrap items-center justify-between text-xs gap-2">
              <div>
                <span className="font-bold text-text-primary">{customer.name}</span>{" "}
                <span className="font-mono text-text-muted">({customer.nit})</span>
              </div>
              <div className="flex items-center gap-2">
                <label htmlFor="docTypeSelect" className="sr-only">Tipo de comprobante</label>
                <select
                  id="docTypeSelect"
                  value={documentType}
                  title="Facturación electrónica deshabilitada: el negocio emite sólo POS"
                  onChange={(e) => setDocumentType(e.target.value as typeof documentType)}
                  className="rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-bold text-text-secondary focus:border-primary focus:outline-none"
                >
                  {/* Deshabilitada a propósito: sólo POS hasta que Hermes
                      habilite la DIAN. */}
                  <option value="FACTURA_VENTA" disabled>
                    Factura Electrónica / Venta (DIAN: no habilitada)
                  </option>
                  <option value="POS_TICKET">Ticket Tirilla POS</option>
                  <option value="REMISION">Remisión de Entrega</option>
                  <option value="COTIZACION">Cotización</option>
                </select>
              </div>
            </div>
          )}
        </div>

        {/* Selector de Modo: Una forma de pago vs Varias formas de pago (sgHermes) */}
        <div className="pos-payment-mode-card flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-surface-alt/70 p-2.5">
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-text-secondary">
              Modo de Cobro:
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPaymentMode("UNA_FORMA")}
              className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition-all ${
                paymentMode === "UNA_FORMA"
                  ? "bg-primary text-primary-fg shadow-xs"
                  : "bg-surface border border-border text-text-muted hover:text-text-primary"
              }`}
            >
              <span>🔘</span>
              <span>Una forma de pago</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setPaymentMode("VARIAS_FORMAS");
                if (splitPayments.length === 0) {
                  setNewSplitAmount(totals.total);
                }
              }}
              className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition-all ${
                paymentMode === "VARIAS_FORMAS"
                  ? "bg-primary text-primary-fg shadow-xs"
                  : "bg-surface border border-border text-text-muted hover:text-text-primary"
              }`}
            >
              <span>📑</span>
              <span>Varias formas de pago (sgHermes)</span>
            </button>
          </div>
        </div>

        {paymentMode === "VARIAS_FORMAS" ? (
          /* ======================================================== */
          /* MODO VARIAS FORMAS DE PAGO (sgHermes FORMAS DE PAGO)     */
          /* ======================================================== */
          <div className="space-y-3.5">
            {/* Formulario de agregar pago parcial */}
            <div className="rounded-2xl border border-primary/30 bg-primary/5 p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span className="text-xs font-bold uppercase tracking-wider text-primary flex items-center gap-1.5">
                  <span>➕</span>
                  <span>Añadir Forma de Pago</span>
                </span>
                <span className="text-[11px] font-semibold text-text-muted">
                  Saldo pendiente por cubrir:{" "}
                  <strong
                    className={
                      splitSummary.remainingDifference > 0
                        ? "text-amber-800 font-bold"
                        : "text-emerald-800 font-bold"
                    }
                  >
                    {formatMoneyFull(Math.max(0, splitSummary.remainingDifference))}
                  </strong>
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                {/* Selector de Método */}
                <div className="sm:col-span-4">
                  <label
                    htmlFor="newSplitMethodSelect"
                    className="text-[11px] font-bold text-text-muted block mb-1"
                  >
                    Forma de Pago
                  </label>
                  <select
                    id="newSplitMethodSelect"
                    value={newSplitMethod}
                    onChange={(e) => setNewSplitMethod(e.target.value as PaymentMethod)}
                    className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-xs font-bold text-text-primary focus:border-primary focus:outline-none"
                  >
                    <option value="EFECTIVO">💵 EFECTIVO (F01)</option>
                    <option value="TRANSFERENCIA">📱 TRANSFERENCIA / BANCO (F07)</option>
                    <option value="DATAFONO">💳 DATÁFONO / TARJETA (F03)</option>
                    <option value="CREDITO">📝 CRÉDITO / CARTERA (F10)</option>
                  </select>
                </div>

                {/* Monto a abonar */}
                <div className="sm:col-span-4">
                  <label
                    htmlFor="newSplitAmountInput"
                    className="text-[11px] font-bold text-text-muted block mb-1"
                  >
                    Valor a Aplicar (COP)
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-2 text-xs font-bold text-text-muted">
                      $
                    </span>
                    <input
                      id="newSplitAmountInput"
                      type="number"
                      step="50"
                      onWheel={(event) => event.currentTarget.blur()}
                      value={newSplitAmount || ""}
                      onChange={(e) =>
                        setNewSplitAmount(Math.max(0, parseInt(e.target.value, 10) || 0))
                      }
                      placeholder="0"
                      className="w-full rounded-xl border border-border bg-surface px-3 py-2 pl-7 text-xs font-black text-text-primary focus:border-primary focus:outline-none tabular-nums"
                    />
                  </div>
                </div>

                {/* Referencia o Comprobante */}
                <div className="sm:col-span-4">
                  <label
                    htmlFor="newSplitRefInput"
                    className="text-[11px] font-bold text-text-muted block mb-1"
                  >
                    Referencia / Comprobante
                  </label>
                  <input
                    id="newSplitRefInput"
                    type="text"
                    value={newSplitReference}
                    onChange={(e) => setNewSplitReference(e.target.value)}
                    placeholder="Ej. Ref 0092055984"
                    className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-xs font-medium focus:border-primary focus:outline-none"
                  />
                </div>
              </div>

              {/* Botón de añadir y atajo para saldo restante */}
              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() =>
                    setNewSplitAmount(Math.max(0, splitSummary.remainingDifference))
                  }
                  disabled={splitSummary.remainingDifference <= 0}
                  className="text-[11px] font-bold text-primary hover:underline disabled:opacity-50 disabled:no-underline"
                >
                  Cubrir saldo restante ({formatMoneyFull(Math.max(0, splitSummary.remainingDifference))})
                </button>

                <button
                  type="button"
                  onClick={handleAddSplitPayment}
                  className="rounded-xl bg-primary px-4 py-2 text-xs font-black text-primary-fg hover:bg-primary-dark transition-colors shadow-xs active:scale-95 flex items-center gap-1.5"
                >
                  <span>+</span>
                  <span>Agregar Pago</span>
                </button>
              </div>
            </div>

            {/* Tabla de pagos agregados (sgHermes) */}
            <div className="rounded-2xl border border-border bg-surface overflow-hidden shadow-xs">
              <div className="bg-surface-alt px-3.5 py-2 border-b border-border flex items-center justify-between text-xs">
                <span className="font-bold uppercase tracking-wider text-text-secondary">
                  Detalles de pago ({splitPayments.length}{" "}
                  {splitPayments.length === 1 ? "forma" : "formas"})
                </span>
                <span className="text-[11px] text-text-muted font-mono">
                  Paridad tabla `detapago`
                </span>
              </div>

              {splitPayments.length === 0 ? (
                <div className="p-6 text-center text-xs text-text-muted">
                  No has agregado formas de pago todavía. Selecciona una forma arriba y pulsa
                  &quot;Agregar Pago&quot;.
                </div>
              ) : (
                <div className="divide-y divide-border overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="bg-surface-alt/50 text-[11px] font-bold text-text-muted uppercase">
                        <th className="py-2 px-3">Item</th>
                        <th className="py-2 px-3">Forma de Pago</th>
                        <th className="py-2 px-3 text-right">Valor</th>
                        <th className="py-2 px-3">Referencia / Comprobante</th>
                        <th className="py-2 px-3 text-center">Acción</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {splitPayments.map((p, idx) => (
                        <tr key={p.id} className="hover:bg-surface-alt/50 transition-colors">
                          <td className="py-2 px-3 font-mono text-[11px] text-text-muted">
                            {idx}
                          </td>
                          <td className="py-2 px-3 font-bold text-text-primary">
                            {p.method === "EFECTIVO" && "💵 EFECTIVO"}
                            {p.method === "TRANSFERENCIA" && "📱 CONSIGNACION BANCO"}
                            {p.method === "DATAFONO" && "💳 TARJETA / DATAFONO"}
                            {p.method === "CREDITO" && "📝 CUENTAS X COBRAR"}
                          </td>
                          <td className="py-2 px-3 text-right font-black text-text-primary tabular-nums">
                            {formatMoneyFull(p.amount)}
                          </td>
                          <td className="py-2 px-3 font-mono text-[11px] text-text-secondary">
                            {p.reference ? (
                              <span className="inline-flex items-center gap-1 rounded bg-emerald-500/10 px-2 py-0.5 font-bold text-emerald-800 border border-emerald-500/20">
                                ✓ {p.reference}
                              </span>
                            ) : p.method === "TRANSFERENCIA" ? (
                              <button
                                type="button"
                                onClick={() => void handleVerificarTransferencia(p.amount)}
                                disabled={isVerifyingBank || bankCooldownActive}
                                className="inline-flex items-center gap-1 rounded-lg border border-primary/40 bg-primary/10 px-2 py-1 text-[11px] font-bold text-primary hover:bg-primary hover:text-primary-fg transition-colors disabled:opacity-50"
                                title="Verificar esta transferencia en Bancolombia"
                              >
                                <span>📱</span>
                                <span>{isVerifyingBank ? "Consultando…" : `Verificar (${formatMoneyFull(p.amount)})`}</span>
                              </button>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="py-2 px-3 text-center">
                            <button
                              type="button"
                              onClick={() => handleRemoveSplitPayment(p.id)}
                              className="rounded-lg p-1 text-text-muted hover:bg-rose-50 hover:text-rose-600 transition-colors"
                              title="Eliminar forma de pago"
                              aria-label="Eliminar"
                            >
                              ✕
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Barra de Totales y Diferencia (idéntica a la ventana de sgHermes) */}
              <div className="bg-surface-dark text-text-inverse px-4 py-3 border-t border-border grid grid-cols-3 gap-2 text-center items-center">
                <div>
                  <span className="text-[10px] uppercase font-bold tracking-wider text-text-muted block">
                    Total
                  </span>
                  <span className="text-sm font-black text-text-inverse tabular-nums">
                    {formatMoneyFull(totals.total)}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] uppercase font-bold tracking-wider text-text-muted block">
                    Debe sumar
                  </span>
                  <span className="text-sm font-black text-primary tabular-nums">
                    {formatMoneyFull(splitSummary.totalPaid)}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] uppercase font-bold tracking-wider text-text-muted block">
                    Diferencia
                  </span>
                  <span
                    className={`inline-block px-2.5 py-0.5 rounded-lg text-sm font-black tabular-nums ${
                      splitSummary.isBalanced && splitPayments.length > 0
                        ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30"
                        : "bg-rose-500/20 text-rose-400 border border-rose-500/30"
                    }`}
                  >
                    {formatMoneyFull(splitSummary.remainingDifference)}
                  </span>
                </div>
              </div>
            </div>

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
        ) : (
          /* ======================================================== */
          /* MODO UNA SOLA FORMA DE PAGO (FLUJO DIRECTO)              */
          /* ======================================================== */
          <>
            {/* Métodos de Pago */}
            <div className="pos-payment-methods">
              <label className="block text-xs font-bold uppercase tracking-wider text-text-muted mb-2">
                Método de Pago
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {(
                  [
                    { id: "EFECTIVO", label: "Efectivo", icon: "💵" },
                    { id: "DATAFONO", label: "Datáfono / Tarjeta", icon: "💳" },
                    { id: "TRANSFERENCIA", label: "Transferencia", icon: "📱" },
                    { id: "CREDITO", label: "A Crédito", icon: "📝" },
                  ] as const
                ).map((m) => {
                  const isSelected = selectedMethod === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setSelectedMethod(m.id);
                        if (m.id !== "EFECTIVO") {
                          setCashReceived(totals.total);
                        }
                      }}
                      className={`pos-payment-method-option flex flex-col items-center justify-center rounded-2xl border p-3 text-center transition-all ${
                        isSelected
                          ? "border-primary bg-primary/10 text-primary font-bold shadow-xs ring-2 ring-primary/20"
                          : "border-border bg-surface hover:bg-surface-alt text-text-secondary"
                      }`}
                    >
                      <span className="text-xl mb-1">{m.icon}</span>
                      <span className="text-xs font-semibold leading-tight">{m.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Panel específico de Efectivo con atajos COP */}
            {selectedMethod === "EFECTIVO" && (
              <div className="pos-payment-cash-card flex flex-col gap-3 rounded-2xl border border-border bg-surface p-4">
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
                  <span className="absolute left-3.5 top-3 text-base font-bold text-text-muted">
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
                    className="w-full rounded-xl border border-border bg-surface px-4 py-2.5 pl-8 text-xl font-black text-text-primary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 shadow-xs"
                  />
                </div>

                {/* Atajos de billetes colombianos */}
                <div className="pos-payment-cash-shortcuts flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-[11px] font-bold text-text-muted mr-1">Billetes:</span>
                  {[10000, 20000, 50000, 100000].map((val) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => handleAddCashShortcut(val)}
                      className="rounded-lg border border-border bg-surface-alt px-2.5 py-1 text-xs font-black text-text-secondary hover:bg-surface-dark hover:text-text-inverse hover:border-surface-dark transition-colors active:scale-95"
                    >
                      +{formatMoneyFull(val)}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setCashReceived(0)}
                    className="rounded-lg border border-border bg-surface-alt px-2 py-1 text-xs font-medium text-text-muted hover:text-rose-600 transition-colors"
                  >
                    Cero
                  </button>
                </div>

                {/* Banner de Cambio / Vueltas */}
                <div
                  className={`pos-payment-change-panel flex flex-col gap-2 rounded-xl border p-3 ${
                    cashReceived >= totals.total
                      ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-800"
                      : "bg-amber-500/10 border-amber-500/30 text-amber-800"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="text-lg">
                        {cashReceived >= totals.total ? "💵" : "⚠️"}
                      </span>
                      <span className="text-xs font-bold uppercase tracking-wider">
                        {cashReceived >= totals.total ? "Cambio a devolver:" : "Faltante:"}
                      </span>
                    </div>
                    <div className="text-xl font-black">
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
                      className="mt-1 w-full rounded-xl border border-primary bg-primary px-3 py-2 text-xs font-black text-primary-fg hover:bg-primary-dark transition-all flex items-center justify-center gap-2 shadow-xs"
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
              <div className="rounded-2xl border border-border bg-surface p-4 space-y-2">
                <label
                  htmlFor="refInputDatafono"
                  className="text-xs font-bold uppercase tracking-wide text-text-secondary"
                >
                  Número de Aprobación Datáfono / Voucher
                </label>
                <input
                  id="refInputDatafono"
                  type="text"
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  placeholder="Ej. Aprobación 8921 / Voucher Visa"
                  className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium focus:border-primary focus:outline-none"
                />
              </div>
            )}
          </>
        )}
      </div>

      {/* Footer de Acciones */}
      <div className="pos-payment-footer shrink-0 border-t border-border bg-surface-alt px-6 py-4 flex flex-col sm:flex-row items-center justify-between gap-3">
        <button
          type="button"
          onClick={closePaymentModal}
          className="w-full sm:w-auto rounded-xl border border-border bg-surface px-5 py-2.5 text-sm font-bold text-text-secondary hover:bg-surface-alt transition-colors"
        >
          Cancelar / Seguir vendiendo
        </button>

        <button
          type="button"
          disabled={isSubmitting || (paymentMode === "UNA_FORMA" ? !isCashComplete : !isMultiPaymentValid)}
          onClick={handleConfirmSale}
          className={`w-full sm:w-auto flex items-center justify-center gap-2 rounded-xl px-7 py-3 text-sm font-black text-primary-fg shadow-lg transition-all ${
            isSubmitting || (paymentMode === "UNA_FORMA" ? !isCashComplete : !isMultiPaymentValid)
              ? "bg-primary/50 cursor-not-allowed opacity-75"
              : "bg-primary hover:bg-primary-dark active:scale-95"
          }`}
        >
          {isSubmitting ? (
            <span>Procesando venta...</span>
          ) : (
            <>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} className="h-4 w-4">
                <polyline points="20 6 9 17 4 12" />
              </svg>
              <span>Cobrar {formatMoneyFull(totals.total)}</span>
            </>
          )}
        </button>
      </div>
    </dialog>
  );
}
