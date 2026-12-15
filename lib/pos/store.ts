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
 * Una venta abierta de la caja: un borrador de factura con sus propias líneas,
 * su cliente (tercero) y su tipo de documento. El número de factura se asigna
 * sólo al cobrarla (`submitSale`), así que tener ventas en espera no gasta
 * consecutivos ni deja huecos; el inventario tampoco se descuenta hasta cobrar.
 *
 * La venta visible vive en `cart`/`customer`/`documentType` (lo que ya usan
 * todos los componentes); `ventas` guarda la foto de las demás y se pone al
 * día con la visible al cambiar de venta.
 */
export interface VentaAbierta {
  id: string;
  /** "Venta 1", "Venta 2"…: el menor número libre. */
  numero: number;
  cart: CartItem[];
  customer: Customer;
  documentType: DocumentType;
  creadaEn: number;
}

/** Más pestañas que esto ya no caben ni se distinguen en la caja. */
export const MAX_VENTAS_ABIERTAS = 6;

function idDeVenta(): string {
  return `venta-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function crearVenta(existentes: readonly VentaAbierta[]): VentaAbierta {
  const usados = new Set(existentes.map((v) => v.numero));
  let numero = 1;
  while (usados.has(numero)) numero += 1;
  return {
    id: idDeVenta(),
    numero,
    cart: [],
    customer: DEFAULT_CUSTOMER,
    documentType: DOCUMENTO_POR_DEFECTO,
    creadaEn: Date.now(),
  };
}

/** Sin productos y con Consumidor Final: no hay nada que guardar en ella. */
export function ventaVacia(venta: Pick<VentaAbierta, "cart" | "customer">): boolean {
  return venta.cart.length === 0 && venta.customer.nit === DEFAULT_CUSTOMER.nit;
}

const VENTA_INICIAL = crearVenta([]);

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
  tenantVentas: Record<string, { ventas: VentaAbierta[]; ventaActivaId: string }>;

  // Ventas abiertas (pestañas). La visible también está en cart/customer/documentType.
  ventas: VentaAbierta[];
  ventaActivaId: string;
  /** Venta que acaba de recibir productos movidos, para resaltar su pestaña. */
  ultimoDestino: { ventaId: string; en: number } | null;

  // Carrito
  cart: CartItem[];
  customer: Customer;
  documentType: DocumentType;

  // Sesión de Caja Activa
  session: CashSession | null;

  // Estado del flujo de pago
  /** El cobro de la venta visible está en pantalla. */
  isPaymentModalOpen: boolean;
  /**
   * Ventas con un cobro abierto, la visible incluida. Un cobro minimizado
   * sigue vivo (su verificación bancaria avanza) mientras la caja atiende
   * otra venta; al volver a esa venta su cobro reaparece tal cual quedó.
   */
  cobros: string[];
  /**
   * Bancolombia pidió esperar (o el nodo pausó los accesos): no se hacen más
   * consultas al banco desde la caja de ese negocio, en ningún cobro.
   */
  pausaBancaria: Record<string, boolean>;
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

  // Ventas abiertas
  /**
   * Abre una venta nueva y la deja visible. Si la visible está vacía no abre
   * otra (sería una pestaña de más); si ya hay una vacía en espera, va a esa.
   * Devuelve la venta visible, o `null` si ya hay `MAX_VENTAS_ABIERTAS`.
   */
  nuevaVenta: () => string | null;
  /** Deja visible otra venta; la que estaba queda en espera tal cual. */
  cambiarVenta: (_ventaId: string) => void;
  /** Quita una venta sin facturarla. Siempre queda al menos una. */
  descartarVenta: (_ventaId: string) => void;
  /**
   * Pasa una línea de la venta visible a otra venta (`null` = a una venta
   * nueva, que queda en espera). Con `cantidad` menor a la de la línea, la
   * divide. En el destino se suma a una línea igual (mismo código, precio y
   * descuento); si no, va como línea propia. Devuelve la venta destino.
   */
  moverLinea: (_lineaId: string, _destinoId: string | null, _cantidad?: number) => string | null;
  /**
   * Tras cobrar: la venta facturada (la visible, si no se dice otra) sale de
   * las abiertas. Si era la visible, la caja queda en una venta vacía.
   */
  cerrarVentaCobrada: (_ventaId?: string) => void;
  /** Vuelve a poner ventas guardadas (al recargar la caja). */
  restaurarVentas: (_ventas: VentaAbierta[], _ventaActivaId: string) => void;
  /**
   * Quita ventas que otra persona se llevó a su caja. Devuelve las que quitó
   * (para avisar); siempre queda al menos una venta.
   */
  quitarVentas: (_ids: readonly string[]) => VentaAbierta[];
  /**
   * Pone en esta caja una venta traída de otra y la deja visible, con el menor
   * número libre. `false` si no hay espacio (ver `puedeTraerVenta`).
   */
  agregarVentaTraida: (_venta: VentaAbierta) => boolean;

  // Acciones de Cliente y Documento
  setCustomer: (_customer: Customer) => void;
  /** El cliente de una venta dada, esté a la vista o en espera. */
  setClienteDeVenta: (_ventaId: string, _customer: Customer) => void;
  resetCustomer: () => void;
  setDocumentType: (_docType: DocumentType) => void;

  // Acciones de Sesión de Caja
  setSession: (_session: CashSession | null) => void;
  addMovementToSession: (_movement: CashMovement) => void;
  recordSaleInSession: (_total: number, _isCash: boolean) => void;

  // Acciones de Pagos
  /** Abre (o vuelve a mostrar) el cobro de la venta visible. */
  openPaymentModal: () => void;
  /** Cancela el cobro de una venta (la visible, si no se dice otra). */
  closePaymentModal: (_ventaId?: string) => void;
  /**
   * Minimiza el cobro visible: queda en espera, con su verificación en curso,
   * y la caja pasa a otra venta (una vacía o nueva). Devuelve la venta que
   * queda visible, o `null` si no hay cobro visible o no cabe otra venta.
   */
  minimizarCobro: () => string | null;
  marcarPausaBancaria: (_tenant: string) => void;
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

/**
 * ¿Cabe una venta más? Una venta vacía en espera (o la visible vacía) se
 * reutiliza, así que no cuenta.
 */
export function puedeTraerVenta(
  state: Pick<POSState, "ventas" | "ventaActivaId" | "cart" | "customer" | "documentType">,
): boolean {
  const ventas = ventasConActiva(state);
  return ventas.length < MAX_VENTAS_ABIERTAS || ventas.some((v) => ventaVacia(v));
}

/** Las ventas con la visible al día (su foto en `ventas` puede ser vieja). */
export function ventasConActiva(
  state: Pick<POSState, "ventas" | "ventaActivaId" | "cart" | "customer" | "documentType">,
): VentaAbierta[] {
  return state.ventas.map((v) =>
    v.id === state.ventaActivaId
      ? { ...v, cart: state.cart, customer: state.customer, documentType: state.documentType }
      : v,
  );
}

type VistaDeVentas = Pick<POSState, "ventas" | "ventaActivaId" | "cart" | "customer" | "documentType">;

/** Referencia fija: un selector que devuelve un `[]` nuevo re-renderiza sin fin. */
const SIN_LINEAS: CartItem[] = [];

/** Las líneas de una venta, esté a la vista (al día) o en espera. */
export function lineasDeVenta(state: VistaDeVentas, ventaId: string): CartItem[] {
  if (ventaId === state.ventaActivaId) return state.cart;
  return state.ventas.find((v) => v.id === ventaId)?.cart ?? SIN_LINEAS;
}

export function clienteDeVenta(state: VistaDeVentas, ventaId: string): Customer {
  if (ventaId === state.ventaActivaId) return state.customer;
  return state.ventas.find((v) => v.id === ventaId)?.customer ?? DEFAULT_CUSTOMER;
}

export function documentoDeVenta(state: VistaDeVentas, ventaId: string): DocumentType {
  if (ventaId === state.ventaActivaId) return state.documentType;
  return state.ventas.find((v) => v.id === ventaId)?.documentType ?? DOCUMENTO_POR_DEFECTO;
}

export const usePOSStore = create<POSState>((set, get) => {
  /**
   * Campos que dejan visible `venta` (y el espejo por negocio que ya existía).
   * Si la venta tiene un cobro abierto, su cobro vuelve a la pantalla: una
   * venta a medio cobrar no se edita por debajo del cobro.
   */
  function mostrar(
    venta: VentaAbierta,
    state: POSState,
    cobros: readonly string[] = state.cobros,
  ): Partial<POSState> {
    return {
      ventaActivaId: venta.id,
      cart: venta.cart,
      customer: venta.customer,
      documentType: venta.documentType,
      tenantCarts: { ...state.tenantCarts, [state.currentTenant]: venta.cart },
      tenantCustomers: { ...state.tenantCustomers, [state.currentTenant]: venta.customer },
      payments: [],
      cashReceived: 0,
      pendingDuplicate: null,
      isPaymentModalOpen: cobros.includes(venta.id),
    };
  }

  /** Los cobros sin el de `ventaId` (o los mismos, si no tenía). */
  function cobrosSin(ventaId: string, state: POSState): string[] {
    return state.cobros.includes(ventaId)
      ? state.cobros.filter((id) => id !== ventaId)
      : state.cobros;
  }

  return {
  currentTenant: "motoshop",
  tenantCarts: {},
  tenantSessions: {},
  tenantCustomers: {},
  tenantVentas: {},

  ventas: [VENTA_INICIAL],
  ventaActivaId: VENTA_INICIAL.id,
  ultimoDestino: null,

  cart: [],
  customer: DEFAULT_CUSTOMER,
  documentType: DOCUMENTO_POR_DEFECTO,
  session: null,

  isPaymentModalOpen: false,
  cobros: [],
  pausaBancaria: {},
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
    // Cada negocio conserva sus propias ventas abiertas.
    const updatedVentas = {
      ...get().tenantVentas,
      [prevTenant]: { ventas: ventasConActiva(get()), ventaActivaId: get().ventaActivaId },
    };
    const guardadas = updatedVentas[tenant];
    const ventas = guardadas?.ventas.length ? guardadas.ventas : [crearVenta([])];
    const activa = ventas.find((v) => v.id === guardadas?.ventaActivaId) ?? ventas[0]!;

    set({
      currentTenant: tenant,
      tenantCarts: { ...updatedCarts, [tenant]: activa.cart },
      tenantSessions: updatedSessions,
      tenantCustomers: { ...updatedCustomers, [tenant]: activa.customer },
      tenantVentas: updatedVentas,
      ventas,
      ventaActivaId: activa.id,
      ultimoDestino: null,
      cart: activa.cart,
      session: updatedSessions[tenant] ?? null,
      customer: activa.customer,
      documentType: activa.documentType,
      payments: [],
      cashReceived: 0,
      isPaymentModalOpen: false,
      // Los cobros abiertos son de la caja del negocio que se deja.
      cobros: [],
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
      cobros: cobrosSin(state.ventaActivaId, state),
      pendingDuplicate: null,
    }));
  },

  nuevaVenta: () => {
    const state = get();
    if (ventaVacia(state)) return state.ventaActivaId;
    const ventas = ventasConActiva(state);
    const enEspera = ventas.find((v) => v.id !== state.ventaActivaId && ventaVacia(v));
    if (enEspera) {
      set({ ventas, ...mostrar(enEspera, state) });
      return enEspera.id;
    }
    if (ventas.length >= MAX_VENTAS_ABIERTAS) return null;
    const nueva = crearVenta(ventas);
    set({ ventas: [...ventas, nueva], ...mostrar(nueva, state) });
    return nueva.id;
  },

  cambiarVenta: (ventaId: string) => {
    const state = get();
    if (ventaId === state.ventaActivaId) return;
    // Una venta vacía que se deja atrás se conserva (p. ej. para pasarle
    // productos al separar una cuenta); `nuevaVenta` la reutiliza, así que
    // nunca hay más de una vacía.
    const ventas = ventasConActiva(state);
    const destino = ventas.find((v) => v.id === ventaId);
    if (!destino) return;
    set({ ventas, ...mostrar(destino, state) });
  },

  descartarVenta: (ventaId: string) => {
    const state = get();
    const ventas = ventasConActiva(state);
    const indice = ventas.findIndex((v) => v.id === ventaId);
    if (indice < 0) return;
    const quedan = ventas.filter((v) => v.id !== ventaId);
    // Su cobro, si lo tenía, se cancela con ella.
    const cobros = cobrosSin(ventaId, state);
    if (quedan.length === 0) {
      const nueva = crearVenta([]);
      set({ ventas: [nueva], cobros, ...mostrar(nueva, state, cobros) });
      return;
    }
    if (ventaId !== state.ventaActivaId) {
      set({ ventas: quedan, cobros });
      return;
    }
    // La de al lado (la anterior si era la última).
    const siguiente = quedan[Math.min(indice, quedan.length - 1)]!;
    set({ ventas: quedan, cobros, ...mostrar(siguiente, state, cobros) });
  },

  moverLinea: (lineaId: string, destinoId: string | null, cantidad?: number) => {
    const state = get();
    const linea = state.cart.find((item) => item.id === lineaId);
    if (!linea) return null;
    const pedida = cantidad === undefined ? linea.candet : Number(cantidad);
    if (!Number.isFinite(pedida) || pedida <= 0) return null;
    const mover = Math.min(linea.candet, pedida);

    let ventas = ventasConActiva(state);
    let destino = destinoId ? ventas.find((v) => v.id === destinoId) : undefined;
    if (destinoId && (!destino || destinoId === state.ventaActivaId)) return null;
    // A una venta a medio cobrar no se le cambia el total por debajo del cobro.
    if (destinoId && state.cobros.includes(destinoId)) return null;
    if (!destino) {
      if (ventas.length >= MAX_VENTAS_ABIERTAS) return null;
      destino = crearVenta(ventas);
      ventas = [...ventas, destino];
    }

    // Origen: la línea baja su cantidad o sale de la venta. Se redondea a
    // milésimas: las cantidades decimales (kilos, metros) no deben quedar en
    // 0.30000000000000004.
    const resto = Math.round((linea.candet - mover) * 1000) / 1000;
    const origen =
      resto > 0
        ? state.cart.map((item) =>
            item.id === lineaId
              ? {
                  ...item,
                  ...calculateLineValues(item.valuni, resto, item.discountPct, item.vatPct, item.ipoPct),
                }
              : item,
          )
        : state.cart.filter((item) => item.id !== lineaId);

    // Destino: misma condición comercial (código, precio y descuento) se suma;
    // si no, va como línea propia (p. ej. GEIKO con otro valor).
    const igual = destino.cart.find(
      (item) =>
        item.product.sku === linea.product.sku &&
        item.valuni === linea.valuni &&
        item.discountPct === linea.discountPct,
    );
    const carritoDestino = igual
      ? destino.cart.map((item) =>
          item.id === igual.id
            ? {
                ...item,
                ...calculateLineValues(
                  item.valuni,
                  Math.round((item.candet + mover) * 1000) / 1000,
                  item.discountPct,
                  item.vatPct,
                  item.ipoPct,
                ),
              }
            : item,
        )
      : [
          ...destino.cart,
          {
            ...linea,
            id: nuevoIdDeLinea(linea.product.sku, destino.cart),
            ...calculateLineValues(linea.valuni, mover, linea.discountPct, linea.vatPct, linea.ipoPct),
          },
        ];

    const destinoFinal = destino.id;
    ventas = ventas.map((v) =>
      v.id === destinoFinal
        ? { ...v, cart: carritoDestino }
        : v.id === state.ventaActivaId
          ? { ...v, cart: origen }
          : v,
    );
    set({
      ventas,
      cart: origen,
      tenantCarts: { ...state.tenantCarts, [state.currentTenant]: origen },
      pendingDuplicate: null,
      ultimoDestino: { ventaId: destinoFinal, en: Date.now() },
    });
    return destinoFinal;
  },

  cerrarVentaCobrada: (ventaId?: string) => {
    const state = get();
    const cobrada = typeof ventaId === "string" ? ventaId : state.ventaActivaId;
    const quedan = ventasConActiva(state).filter((v) => v.id !== cobrada);
    const cobros = cobrosSin(cobrada, state);
    if (cobrada !== state.ventaActivaId) {
      // Se cobró una venta que no está a la vista: la caja sigue donde estaba.
      set({ ventas: quedan, cobros });
      return;
    }
    // La siguiente factura arranca limpia (Consumidor Final): el cliente de la
    // venta anterior no debe pasar a la siguiente por descuido.
    const vacia = quedan.find((v) => ventaVacia(v)) ?? crearVenta(quedan);
    const ventas = quedan.includes(vacia) ? quedan : [...quedan, vacia];
    set({ ventas, cobros, ...mostrar(vacia, state, cobros) });
  },

  restaurarVentas: (ventas: VentaAbierta[], ventaActivaId: string) => {
    const state = get();
    if (ventas.length === 0) return;
    const lista = ventas.slice(0, MAX_VENTAS_ABIERTAS);
    const activa = lista.find((v) => v.id === ventaActivaId) ?? lista[0]!;
    set({ ventas: lista, ...mostrar(activa, state) });
  },

  quitarVentas: (ids: readonly string[]) => {
    const state = get();
    const ventas = ventasConActiva(state);
    const quitar = new Set(ids);
    const quitadas = ventas.filter((v) => quitar.has(v.id));
    if (quitadas.length === 0) return [];
    const quedan = ventas.filter((v) => !quitar.has(v.id));
    // El cobro de una venta que se llevaron ya no tiene qué cobrar.
    const cobros = state.cobros.filter((id) => !quitar.has(id));
    if (quedan.length === 0) {
      const nueva = crearVenta([]);
      set({ ventas: [nueva], cobros, ...mostrar(nueva, state, cobros) });
      return quitadas;
    }
    if (!quitar.has(state.ventaActivaId)) {
      set({ ventas: quedan, cobros });
      return quitadas;
    }
    // La visible se fue: queda a la vista la primera de las que siguen.
    set({ ventas: quedan, cobros, ...mostrar(quedan[0]!, state, cobros) });
    return quitadas;
  },

  agregarVentaTraida: (venta: VentaAbierta) => {
    const state = get();
    const ventas = ventasConActiva(state);
    const existente = ventas.find((v) => v.id === venta.id);
    if (existente) {
      set({ ventas, ...mostrar(existente, state) });
      return true;
    }
    // Una vacía (en espera o visible) cede su lugar a la venta traída.
    const vacia = ventas.find((v) => ventaVacia(v) && !state.cobros.includes(v.id));
    const base = vacia ? ventas.filter((v) => v.id !== vacia.id) : ventas;
    if (base.length >= MAX_VENTAS_ABIERTAS) return false;
    const traida: VentaAbierta = { ...venta, numero: crearVenta(base).numero };
    set({ ventas: [...base, traida], ...mostrar(traida, state) });
    return true;
  },

  setCustomer: (customer: Customer) => {
    set((state) => ({
      customer,
      tenantCustomers: { ...state.tenantCustomers, [state.currentTenant]: customer },
    }));
  },

  setClienteDeVenta: (ventaId: string, customer: Customer) => {
    const state = get();
    if (ventaId === state.ventaActivaId) {
      state.setCustomer(customer);
      return;
    }
    // Un cobro minimizado puede poner el pagador que encontró el banco.
    if (!state.ventas.some((v) => v.id === ventaId)) return;
    set({ ventas: state.ventas.map((v) => (v.id === ventaId ? { ...v, customer } : v)) });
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
    const state = get();
    const totals = state.getTotals();
    // Inicia efectivo recibido sugerido igual al total
    set({
      isPaymentModalOpen: true,
      cashReceived: totals.total,
      cobros: state.cobros.includes(state.ventaActivaId)
        ? state.cobros
        : [...state.cobros, state.ventaActivaId],
    });
  },

  closePaymentModal: (ventaId?: string) => {
    const state = get();
    // Se usa también como `onClick`: en ese caso llega el evento, no un id.
    const cerrada = typeof ventaId === "string" ? ventaId : state.ventaActivaId;
    set({
      cobros: cobrosSin(cerrada, state),
      ...(cerrada === state.ventaActivaId ? { isPaymentModalOpen: false } : {}),
    });
  },

  minimizarCobro: () => {
    const state = get();
    const desde = state.ventaActivaId;
    if (!state.isPaymentModalOpen || !state.cobros.includes(desde)) return null;
    // Una venta vacía en espera o una nueva (mostrarla oculta el cobro).
    const nueva = state.nuevaVenta();
    if (nueva && nueva !== desde) return nueva;
    // Caja llena: a una venta en espera que no se esté cobrando.
    const otra = ventasConActiva(state).find(
      (v) => v.id !== desde && !state.cobros.includes(v.id),
    );
    if (!otra) return null;
    get().cambiarVenta(otra.id);
    return otra.id;
  },

  marcarPausaBancaria: (tenant: string) => {
    const state = get();
    if (state.pausaBancaria[tenant]) return;
    set({ pausaBancaria: { ...state.pausaBancaria, [tenant]: true } });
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
  };
});
