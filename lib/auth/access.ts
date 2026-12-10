import {
  isValidSupplierNit,
  purchaseDocumentHrefFromEntityId,
  supplierProfileHref,
} from "@/lib/compras/routes";

export interface AccessContext {
  role: string | null;
  enabledFeatures: readonly string[];
  allowedModules: readonly string[] | null;
  currentTenant?: string | null;
}

const ASSISTANT_DOMAIN_FEATURES: Readonly<Record<string, readonly string[]>> = {
  sales: ["ventas-summary"],
  purchases: ["ventas-summary"],
  inventory: ["inventario"],
  abc: ["abc"],
  dormant_products: ["dormidos"],
  alerts: ["alerts"],
  forecasts: ["forecast"],
  analyses: ["analisis", "forecast"],
  expenses: ["analisis"],
  expiry: ["expiry-lots"],
};

export function isSafeServerHref(href: string): boolean {
  return href.startsWith("/") && !href.startsWith("//") && !/[\\\s]/.test(href)
    && !/^(?:javascript|data|vbscript):/i.test(href);
}

export function isSafeAssistantEntityHref(
  entityType: string,
  entityId: string,
  domain: string,
  href: string,
): boolean {
  if (!isSafeServerHref(href)) return false;
  const encodedId = encodeURIComponent(entityId);
  if (entityType === "supplier" && domain === "purchases" && isValidSupplierNit(entityId)) {
    return href === supplierProfileHref(entityId) || href === `/dashboards/compras/proveedores/${encodedId}`;
  }
  const expected = entityType === "product" && domain === "inventory"
    ? `/dashboards/productos/${encodedId}`
    : entityType === "alert" && domain === "alerts"
      ? `/inventario/alertas/${encodedId}`
      : entityType === "purchase_document" && domain === "purchases"
        ? purchaseDocumentHrefFromEntityId(entityId)
        : null;
  return expected !== null && href === expected;
}

export function canAccessAssistantDomain(domain: string, context: AccessContext): boolean {
  const features = ASSISTANT_DOMAIN_FEATURES[domain];
  return Boolean(features?.some((feature) => canAccessFeature(feature, context)));
}

export type PathAccessRule =
  | { feature: string }
  | { anyOfFeatures: readonly string[] }
  | { module: string }
  | { allOfModules: readonly string[] }
  | { tenantOnly: string }
  | { adminOnly: true };

const PATH_RULES: ReadonlyArray<readonly [string, PathAccessRule]> = [
  ["/catalogo", { tenantOnly: "masvital" }],
  ["/admin/usuarios", { adminOnly: true }],
  ["/maestros/productos", { module: "erp-masters" }],
  ["/maestros/terceros", { module: "erp-masters" }],
  ["/pos/facturas", { allOfModules: ["pos", "erp-invoicing"] }],
  ["/pos/caja", { module: "erp-cash" }],
  ["/pos", { module: "erp-invoicing" }],
  ["/admin/pipeline", { feature: "pipeline-observability" }],
  ["/admin/data-catalog", { feature: "data-catalog" }],
  ["/dashboards/movimientos", { feature: "ventas-summary" }],
  ["/dashboards/clientes", { feature: "ventas-summary" }],
  ["/dashboards/ventas", { feature: "ventas-summary" }],
  ["/dashboards/compras", { feature: "ventas-summary" }],
  ["/dashboards/proveedores", { feature: "ventas-summary" }],
  ["/dashboards/inventario", { feature: "inventario" }],
  ["/dashboards/productos", { feature: "inventario" }],
  ["/dashboards/decisiones", { feature: "decisiones" }],
  ["/dashboards/analisis", { anyOfFeatures: ["analisis", "forecast"] }],
  ["/dashboards/abc", { feature: "abc" }],
  ["/dashboards/dormidos", { feature: "dormidos" }],
  ["/alerts", { feature: "alerts" }],
  ["/acciones", { feature: "acciones" }],
  ["/cohortes", { feature: "cohortes" }],
  ["/vendedores", { feature: "vendedores" }],
  ["/drift", { feature: "drift" }],
  ["/forecast", { feature: "forecast" }],
  ["/chat", { feature: "chat-ia" }],
];

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function resolvePathAccess(pathname: string): PathAccessRule | null {
  return PATH_RULES.find(([prefix]) => matchesPrefix(pathname, prefix))?.[1] ?? null;
}

export function canAccessFeature(feature: string, context: AccessContext): boolean {
  if (!context.enabledFeatures.includes(feature)) return false;
  if (context.role === "admin" || context.allowedModules === null) return true;
  return context.allowedModules.includes(feature);
}

export function canAccessModule(module: string, context: AccessContext): boolean {
  if (context.role === "admin" || context.allowedModules === null) return true;
  if (context.allowedModules.includes(module)) return true;
  // Editing a master necessarily includes access to its list and detail pages.
  return module === "erp-masters" && context.allowedModules.includes("erp-masters-write");
}

export function canAccessPath(pathname: string, context: AccessContext): boolean {
  const rule = resolvePathAccess(pathname);
  if (!rule) return true;
  if ("adminOnly" in rule) return context.role === "admin";
  if ("tenantOnly" in rule) return context.currentTenant === rule.tenantOnly;
  if ("anyOfFeatures" in rule) {
    return rule.anyOfFeatures.some((feature) => canAccessFeature(feature, context));
  }
  if ("allOfModules" in rule) {
    return rule.allOfModules.every((module) => canAccessModule(module, context));
  }
  if ("module" in rule) return canAccessModule(rule.module, context);
  return canAccessFeature(rule.feature, context);
}
