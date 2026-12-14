import { create } from "zustand";
import { calculateCartTotals, calculateLineValues } from "./calculations";
import {
  DEFAULT_CUSTOMER,
  type CartItem,
  type CartTotals,
  type CashMovement,
  type CashSession,
  type Customer,
  DOCUMENTO_POR_DEFECTO,
  type DocumentType,
  documentoHabilitado,
  type PaymentEntry,
  type PaymentMethod,
  type POSProduct,
  type SalePayload,
} from "./types";

/**
 * Qué hacer cuando se agrega un producto que ya está en la venta:
 * - `"merge"`: sumar a la cantidad de la línea existente (la última de ese código).
 * - `"new"`: agregarlo como otra línea, con su propia cantidad y precio. Algunos
 *   productos (p. ej. GEIKO en MasVital) no se venden por unidad y cada línea
 *   lleva un valor distinto, igual que en SgHermes.
 */
export type AddItemMode = "merge" | "new";

/** Producto que espera la respuesta del cajero: ¿sumar o línea nueva? */
export interface PendingDuplicate {
  product: POSProduct;
  quantity: number;
}

/**
 * Id de línea único. La primera línea de un código usa el código (así
 * quedaba antes y lo siguen usando carritos abiertos); las siguientes, un
 * sufijo `#2`, `#3`… para que cada una se edite y se borre por separado.
 */
function nuevoIdDeLinea(sku: string, cart: CartItem[]): string {
  const usados = new Set(cart.map((item) => item.id));
  if (!usados.has(sku)) return sku;
  let n = 2;
  while (usados.has(`${sku}#${n}`)) n += 1;
  return `${sku}#${n}`;
}

export interface POSState {
  // Aislamiento Multi-Tenant
  currentTenant: string;
  setTenant: (_tenant: string) => void;
  tenantCarts: Record<string, CartItem[]>;
  tenantSessions: Record<string, CashSession | null>;
  tenantCustomers: Record<string, Customer>;

  // Carrito
  cart: CartItem[];
  customer: Customer;
  documentType: DocumentType;

  // Sesión de Caja Activa
  session: CashSession | null;

  // Estado del flujo de pago
  isPaymentModalOpen: boolean;
  payments: PaymentEntry[];
  cashReceived: number;

  // Modal de búsqueda de productos
  isSearchModalOpen: boolean;
  // Texto con el que se abre el modal (lo que el cajero ya escribió en el
  // buscador del carrito), para que siga escribiendo sin perder caracteres.
  searchModalInitialQuery: string;

  // Última venta realizada y modal de recibo
  lastSale: SalePayload | null;
  isReceiptOpen: boolean;

  // Notificación de escáner
  scannedNotification: { product: POSProduct; timestamp: number } | null;

  // Producto repetido esperando que el cajero elija sumar o línea nueva.
  pendingDuplicate: PendingDuplicate | null;

  // Acciones de Carrito
  /**
   * Sin `mode`, si el producto ya está en la venta no lo agrega: deja
   * `pendingDuplicate` para que el cajero elija (ver `resolveDuplicate`).
   */
  addItem: (_product: POSProduct, _quantity?: number, _mode?: AddItemMode) => void;
  /** Respuesta del cajero al producto repetido; `null` cancela. */
  resolveDuplicate: (_mode: AddItemMode | null) => void;
  removeItem: (_itemId: string) => void;
  updateQuantity: (_itemId: string, _quantity: number) => void;
  updateDiscount: (_itemId: string, _discountPct: number) => void;
  updateUnitPrice: (_itemId: string, _valuni: number) => void;
  /**
   * El precio de un producto cambió en SgHermes después de agregarlo desde la
   * copia local del catálogo. Corrige las líneas de ese producto que siguen
   * con el precio anterior; si el cajero ya puso otro precio, no se toca.
   */
  actualizarPrecioDeCatalogo: (_sku: string, _precioAnterior: number, _precioNuevo: number) => void;
  clearCart: () => void;

  // Acciones de Cliente y Documento
  setCustomer: (_customer: Customer) => void;
  resetCustomer: () => void;
  setDocumentType: (_docType: DocumentType) => void;

  // Acciones de Sesión de Caja
  setSession: (_session: CashSession | null) => void;
  addMovementToSession: (_movement: CashMovement) => void;
  recordSaleInSession: (_total: number, _isCash: boolean) => void;

  // Acciones de Pagos
  openPaymentModal: () => void;
  closePaymentModal: () => void;
  setCashReceived: (_amount: number) => void;
  addPayment: (_method: PaymentMethod, _amount: number, _reference?: string) => void;
  removePayment: (_paymentId: string) => void;
  clearPayments: () => void;

  // Acciones de Búsqueda
  openSearchModal: (_initialQuery?: string) => void;
  closeSearchModal: () => void;

  // Recibo y Notificaciones
  setLastSale: (_sale: SalePayload | null) => void;
  openReceipt: () => void;
  closeReceipt: () => void;
  setScannedNotification: (_product: POSProduct | null) => void;

  // Helpers computados
  getTotals: () => CartTotals;
}

export const usePOSStore = create<POSState>((set, get) => ({
  currentTenant: "motoshop",
  tenantCarts: {},
  tenantSessions: {},
  tenantCustomers: {},

  cart: [],
  customer: DEFAULT_CUSTOMER,
  documentType: DOCUMENTO_POR_DEFECTO,
  session: null,

  isPaymentModalOpen: false,
  payments: [],
  cashReceived: 0,

  isSearchModalOpen: false,
  searchModalInitialQuery: "",
  lastSale: null,
  isReceiptOpen: false,
  scannedNotification: null,
  pendingDuplicate: null,

  setTenant: (tenant: string) => {
    const prevTenant = get().currentTenant;
    if (prevTenant === tenant) return;

    const currentCart = get().cart;
    const currentSession = get().session;
    const currentCustomer = get().customer;

    const updatedCarts = { ...get().tenantCarts, [prevTenant]: currentCart };
    const updatedSessions = { ...get().tenantSessions, [prevTenant]: currentSession };
    const updatedCustomers = { ...get().tenantCustomers, [prevTenant]: currentCustomer };

    set({
      currentTenant: tenant,
      tenantCarts: updatedCarts,
      tenantSessions: updatedSessions,
      tenantCustomers: updatedCustomers,
      cart: updatedCarts[tenant] ?? [],
      session: updatedSessions[tenant] ?? null,
      customer: updatedCustomers[tenant] ?? DEFAULT_CUSTOMER,
      payments: [],
      cashReceived: 0,
      isPaymentModalOpen: false,
      isSearchModalOpen: false,
      pendingDuplicate: null,
    });
  },

  addItem: (product: POSProduct, quantity = 1, mode?: AddItemMode) => {
    const safeQty = Math.max(1, quantity);
    const sameSku = get().cart.filter((item) => item.product.sku === product.sku);

    if (sameSku.length > 0 && !mode) {
      set({ pendingDuplicate: { product, quantity: safeQty } });
      return;
    }

    const existing = mode === "merge" ? sameSku[sameSku.length - 1] : undefined;

    if (existing) {
      const nextQty = existing.candet + safeQty;
      const lineVals = calculateLineValues(
        existing.valuni,
        nextQty,
        existing.discountPct,
        existing.vatPct,
        existing.ipoPct,
      );

      set((state) => {
        const nextCart = state.cart.map((item) =>
          item.id === existing.id ? { ...item, ...lineVals } : item,
        );
        return {
          cart: nextCart,
          tenantCarts: { ...state.tenantCarts, [state.currentTenant]: nextCart },
        };
      });
    } else {
      // La API serializa los Decimal como texto ("12900.0"). El carrito guarda
      // el precio de catálogo como número para mostrarlo y compararlo bien.
      const catalogProduct: POSProduct = {
        ...product,
        price: Math.max(0, Number(product.price) || 0),
      };
      const vatPct = catalogProduct.vatPct ?? 0;
      const ipoPct = catalogProduct.ipoPct ?? 0;
      const lineVals = calculateLineValues(
        catalogProduct.price,
        safeQty,
        0,
        vatPct,
        ipoPct,
      );

      const newItem: CartItem = {
        id: nuevoIdDeLinea(catalogProduct.sku, get().cart),
        product: catalogProduct,
        ...lineVals,
      };

      set((state) => {
        const nextCart = [...state.cart, newItem];
        return {
          cart: nextCart,
          tenantCarts: { ...state.tenantCarts, [state.currentTenant]: nextCart },
        };
      });
    }
  },

  resolveDuplicate: (mode: AddItemMode | null) => {
    const pending = get().pendingDuplicate;
    set({ pendingDuplicate: null });
    if (pending && mode) get().addItem(pending.product, pending.quantity, mode);
  },

  actualizarPrecioDeCatalogo: (sku: string, precioAnterior: number, precioNuevo: number) => {
    const nuevo = Math.max(0, Number(precioNuevo) || 0);
    set((state) => {
      let cambio = false;
      const nextCart = state.cart.map((item) => {
        if (
          item.product.sku !== sku ||
          item.product.price !== precioAnterior ||
          item.valuni !== precioAnterior
        ) {
          return item;
        }
        cambio = true;
        return {
          ...item,
          product: { ...item.product, price: nuevo },
          ...calculateLineValues(nuevo, item.candet, item.discountPct, item.vatPct, item.ipoPct),
        };
      });
      const pendiente = state.pendingDuplicate;
      const pendienteAlDia =
        pendiente && pendiente.product.sku === sku
          ? { ...pendiente, product: { ...pendiente.product, price: nuevo } }
          : pendiente;
      if (!cambio) return { pendingDuplicate: pendienteAlDia };
      return {
        cart: nextCart,
        tenantCarts: { ...state.tenantCarts, [state.currentTenant]: nextCart },
        pendingDuplicate: pendienteAlDia,
      };
    });
  },

  removeItem: (itemId: string) => {
    set((state) => {
      const nextCart = state.cart.filter((item) => item.id !== itemId);
      return {
        cart: nextCart,
        tenantCarts: { ...state.tenantCarts, [state.currentTenant]: nextCart },
      };
    });
  },

  updateQuantity: (itemId: string, quantity: number) => {
    if (quantity <= 0) {
      get().removeItem(itemId);
      return;
    }

    set((state) => {
      const nextCart = state.cart.map((item) => {
        if (item.id !== itemId) return item;
        const lineVals = calculateLineValues(
          item.valuni,
          quantity,
          item.discountPct,
          item.vatPct,
          item.ipoPct,
        );
        return { ...item, ...lineVals };
      });
      return {
        cart: nextCart,
        tenantCarts: { ...state.tenantCarts, [state.currentTenant]: nextCart },
      };
    });
  },

  updateDiscount: (itemId: string, discountPct: number) => {
    set((state) => {
      const nextCart = state.cart.map((item) => {
        if (item.id !== itemId) return item;
        const lineVals = calculateLineValues(
          item.valuni,
          item.candet,
          discountPct,
          item.vatPct,
          item.ipoPct,
        );
        return { ...item, ...lineVals };
      });
      return {
        cart: nextCart,
        tenantCarts: { ...state.tenantCarts, [state.currentTenant]: nextCart },
      };
    });
  },

  updateUnitPrice: (itemId: string, valuni: number) => {
    set((state) => {
      const nextCart = state.cart.map((item) => {
        if (item.id !== itemId) return item;
        const lineVals = calculateLineValues(
          valuni,
          item.candet,
          item.discountPct,
          item.vatPct,
          item.ipoPct,
        );
        return { ...item, ...lineVals };
      });
      return {
        cart: nextCart,
        tenantCarts: { ...state.tenantCarts, [state.currentTenant]: nextCart },
      };
    });
  },

  clearCart: () => {
    set((state) => ({
      cart: [],
      tenantCarts: { ...state.tenantCarts, [state.currentTenant]: [] },
      payments: [],
      cashReceived: 0,
      isPaymentModalOpen: false,
      pendingDuplicate: null,
    }));
  },

  setCustomer: (customer: Customer) => {
    set((state) => ({
      customer,
      tenantCustomers: { ...state.tenantCustomers, [state.currentTenant]: customer },
    }));
  },

  resetCustomer: () => {
    set((state) => ({
      customer: DEFAULT_CUSTOMER,
      tenantCustomers: { ...state.tenantCustomers, [state.currentTenant]: DEFAULT_CUSTOMER },
    }));
  },

  setDocumentType: (documentType: DocumentType) => {
    // Guarda en el store, no sólo en la UI: aunque algo llame al setter con
    // FACTURA_VENTA, el POS no emite electrónica hasta que esté habilitada.
    if (!documentoHabilitado(documentType)) return;
    set({ documentType });
  },

  setSession: (session: CashSession | null) => {
    set((state) => ({
      session,
      tenantSessions: { ...state.tenantSessions, [state.currentTenant]: session },
    }));
  },

  addMovementToSession: (movement: CashMovement) => {
    const current = get().session;
    if (!current) return;

    const nextMovements = [...current.movements, movement];
    const totalIngresos = nextMovements
      .filter((m) => m.type === "INGRESO")
      .reduce((sum, m) => sum + m.amount, 0);
    const totalEgresos = nextMovements
      .filter((m) => m.type === "EGRESO")
      .reduce((sum, m) => sum + m.amount, 0);

    const expectedCash =
      current.initialCash +
      current.salesSummary.totalCashSales +
      totalIngresos -
      totalEgresos;

    set({
      session: {
        ...current,
        movements: nextMovements,
        expectedCash,
        salesSummary: {
          ...current.salesSummary,
          totalIngresos,
          totalEgresos,
        },
      },
    });
  },

  recordSaleInSession: (total: number, isCash: boolean) => {
    const current = get().session;
    if (!current) return;

    const prevSummary = current.salesSummary;
    const nextSummary = {
      ...prevSummary,
      salesCount: prevSummary.salesCount + 1,
      totalSales: prevSummary.totalSales + total,
      totalCashSales: isCash
        ? prevSummary.totalCashSales + total
        : prevSummary.totalCashSales,
      totalElectronicSales: !isCash
        ? prevSummary.totalElectronicSales + total
        : prevSummary.totalElectronicSales,
    };

    const totalIngresos = current.movements
      .filter((m) => m.type === "INGRESO")
      .reduce((sum, m) => sum + m.amount, 0);
    const totalEgresos = current.movements
      .filter((m) => m.type === "EGRESO")
      .reduce((sum, m) => sum + m.amount, 0);

    const expectedCash =
      current.initialCash +
      nextSummary.totalCashSales +
      totalIngresos -
      totalEgresos;

    set({
      session: {
        ...current,
        salesSummary: nextSummary,
        expectedCash,
      },
    });
  },

  openPaymentModal: () => {
    const totals = get().getTotals();
    // Inicia efectivo recibido sugerido igual al total
    set({
      isPaymentModalOpen: true,
      cashReceived: totals.total,
    });
  },

  closePaymentModal: () => {
    set({ isPaymentModalOpen: false });
  },

  setCashReceived: (amount: number) => {
    set({ cashReceived: Math.max(0, amount) });
  },

  addPayment: (method: PaymentMethod, amount: number, reference?: string) => {
    const safeAmount = Math.max(0, amount);
    if (safeAmount <= 0) return;

    const newPayment: PaymentEntry = {
      id: `pay-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      method,
      amount: safeAmount,
      reference,
    };

    set((state) => ({
      payments: [...state.payments, newPayment],
    }));
  },

  removePayment: (paymentId: string) => {
    set((state) => ({
      payments: state.payments.filter((p) => p.id !== paymentId),
    }));
  },

  clearPayments: () => {
    set({ payments: [], cashReceived: 0 });
  },

  openSearchModal: (initialQuery?: string) => {
    // Se usa directo como `onClick`: en ese caso llega el evento, no un texto.
    const seed = typeof initialQuery === "string" ? initialQuery : "";
    set({ isSearchModalOpen: true, searchModalInitialQuery: seed });
  },

  closeSearchModal: () => {
    set({ isSearchModalOpen: false });
  },

  setLastSale: (lastSale: SalePayload | null) => {
    set({ lastSale });
  },

  openReceipt: () => {
    set({ isReceiptOpen: true });
  },

  closeReceipt: () => {
    set({ isReceiptOpen: false, lastSale: null });
  },

  setScannedNotification: (product: POSProduct | null) => {
    if (!product) {
      set({ scannedNotification: null });
      return;
    }
    set({
      scannedNotification: {
        product,
        timestamp: Date.now(),
      },
    });
  },

  getTotals: () => {
    return calculateCartTotals(get().cart);
  },
}));
