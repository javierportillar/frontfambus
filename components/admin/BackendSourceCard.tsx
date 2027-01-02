"use client";

import { useBackendStatus } from "@/lib/api/hooks";
import { useAuthStore } from "@/lib/auth/store";
import { getTenantDisplay } from "@/lib/tenant/config";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Skeleton } from "@/components/ui/Skeleton";
import {
  resolveClusterHosts,
  type BackendNodeInfo,
  type ClusterNodeStatus,
  type ClusterTenantHosts,
  type TenantHostId,
} from "@/lib/api/backendFailover";

type NodeColorTheme = "green" | "red" | "blue" | "gray" | "standby";

interface NodeVisualStyle {
  card: string;
  dot: string;
  icon: string;
  pill: string;
  statusPill: string;
}

const NODE_THEME_STYLES: Record<NodeColorTheme, NodeVisualStyle> = {
  green: {
    card: "border-green-500/80 bg-green-50/80 ring-1 ring-green-500/25 shadow-sm",
    dot: "bg-green-600",
    icon: "text-green-700",
    pill: "bg-green-600 text-white",
    statusPill: "bg-green-100 text-green-800",
  },
  red: {
    card: "border-red-500/80 bg-red-50/80 ring-1 ring-red-500/25 shadow-sm",
    dot: "bg-red-600",
    icon: "text-red-700",
    pill: "bg-red-600 text-white",
    statusPill: "bg-red-100 text-red-800",
  },
  blue: {
    card: "border-blue-500/80 bg-blue-50/80 ring-1 ring-blue-500/25 shadow-sm",
    dot: "bg-blue-600",
    icon: "text-blue-700",
    pill: "bg-blue-600 text-white",
    statusPill: "bg-blue-100 text-blue-800",
  },
  gray: {
    card: "border-neutral-300 bg-neutral-100/90 text-neutral-600",
    dot: "bg-neutral-400",
    icon: "text-neutral-400",
    pill: "bg-neutral-200 text-neutral-700",
    statusPill: "bg-neutral-200/80 text-neutral-700",
  },
  standby: {
    card: "border-border bg-surface-alt/50",
    dot: "bg-neutral-400",
    icon: "text-text-muted",
    pill: "border border-border bg-surface text-text-secondary",
    statusPill: "bg-surface-alt text-text-secondary",
  },
};

const NODE_DISPLAY_ORDER: Record<string, number> = {
  masvital: 0,
  motoshop: 1,
  render: 2,
};

function tenantLabel(id: TenantHostId): string {
  return id === "masvital" ? "MasVital" : "MotoShop";
}

function NodeIcon({ id, className }: { id: string; className: string }): JSX.Element {
  if (id === "render") {
    // Cloud icon for Render
    return (
      <svg
        className={`h-5 w-5 ${className}`}
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth={1.8}
        aria-hidden="true"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M3 15a4 4 0 004 4h10a4 4 0 003.82-5.2A4.5 4.5 0 0017 5a4.49 4.49 0 00-3.5 1.7A4 4 0 007 9a4.01 4.01 0 00-4 4c0 .34.04.67.12 1"
        />
      </svg>
    );
  }
  // Desktop/Server hardware icon for local nodes
  return (
    <svg
      className={`h-5 w-5 ${className}`}
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={1.8}
      aria-hidden="true"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M9 17v2m6-2v2M4 5h16a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1V6a1 1 0 011-1zm5 7h.01M15 12h.01"
      />
    </svg>
  );
}

interface NodePresentation {
  color: NodeColorTheme;
  styles: NodeVisualStyle;
  hostedTenants: TenantHostId[];
  topBadge: string;
  statusLabel: string;
  detailNote: string | null;
}

function resolveHostedTenantsForNode(
  node: ClusterNodeStatus,
  tenantHosts: ClusterTenantHosts,
): TenantHostId[] {
  if (node.status !== "online") return [];
  if (Array.isArray(node.hostedTenants)) return node.hostedTenants;

  const derived: TenantHostId[] = [];
  if (tenantHosts.masvital?.id === node.id) derived.push("masvital");
  if (tenantHosts.motoshop?.id === node.id) derived.push("motoshop");
  return derived;
}

function getNodePresentation(
  node: ClusterNodeStatus,
  tenantHosts: ClusterTenantHosts,
): NodePresentation {
  const hostedTenants = resolveHostedTenantsForNode(node, tenantHosts);

  if (node.status !== "online") {
    const isSuspended = node.status === "suspended";
    const code = node.statusCode ? ` [${node.statusCode}]` : " [503]";
    const topBadge = isSuspended ? `Suspendido${code}` : "Apagado";
    const ownTenant: TenantHostId | null =
      node.id === "masvital" ? "masvital" : node.id === "motoshop" ? "motoshop" : null;
    const backupHost: BackendNodeInfo | null = ownTenant ? tenantHosts[ownTenant] : null;
    const detailNote = ownTenant
      ? backupHost
        ? `${tenantLabel(ownTenant)} respaldado en ${backupHost.name}`
        : `${tenantLabel(ownTenant)} sin respaldo disponible`
      : "Sin servicios alojados";

    return {
      color: "gray",
      styles: NODE_THEME_STYLES.gray,
      hostedTenants: [],
      topBadge,
      statusLabel: isSuspended ? `Suspendido${code}` : "Apagado",
      detailNote,
    };
  }

  const hostsMasvital = hostedTenants.includes("masvital");
  const hostsMotoshop = hostedTenants.includes("motoshop");

  if (hostsMasvital && hostsMotoshop) {
    const detailNote =
      node.id === "render"
        ? "Ambos PCs locales apagados · respaldo en la nube (lecturas)"
        : node.id === "masvital"
          ? "PC MotoShop apagado · aloja MasVital y respaldo de MotoShop"
          : "PC MasVital apagado · aloja MotoShop y respaldo de MasVital";

    return {
      color: "blue",
      styles: NODE_THEME_STYLES.blue,
      hostedTenants,
      topBadge: "MotoShop + MasVital",
      statusLabel:
        node.id === "render"
          ? "Respaldo nube: ambos"
          : "Atendiendo ambos [DuckDB]",
      detailNote,
    };
  }

  if (hostsMasvital) {
    return {
      color: "green",
      styles: NODE_THEME_STYLES.green,
      hostedTenants,
      topBadge: "MasVital",
      statusLabel: "Alojando MasVital [DuckDB]",
      detailNote:
        node.id === "masvital"
          ? "Nodo propio encendido · POS, banco y analítica activos"
          : "Respaldo de lecturas para MasVital",
    };
  }

  if (hostsMotoshop) {
    return {
      color: "red",
      styles: NODE_THEME_STYLES.red,
      hostedTenants,
      topBadge: "MotoShop",
      statusLabel: "Alojando MotoShop [DuckDB]",
      detailNote:
        node.id === "motoshop"
          ? "Nodo propio encendido · POS, banco y analítica activos"
          : "Respaldo de lecturas para MotoShop",
    };
  }

  return {
    color: "standby",
    styles: NODE_THEME_STYLES.standby,
    hostedTenants: [],
    topBadge: "Standby",
    statusLabel: "En espera (Standby)",
    detailNote: "Sin tráfico asignado mientras los PCs locales respondan",
  };
}

function getTenantRouteDotColor(
  tenant: TenantHostId,
  host: BackendNodeInfo | null,
  allNodes: ReadonlyArray<ClusterNodeStatus>,
  tenantHosts: ClusterTenantHosts,
): string {
  if (!host) return "bg-neutral-400";
  const hostNode = allNodes.find((n) => n.id === host.id);
  const hosted = hostNode ? resolveHostedTenantsForNode(hostNode, tenantHosts) : [];
  if (hosted.length >= 2) return "bg-blue-600";
  return tenant === "masvital" ? "bg-green-600" : "bg-red-600";
}

function formatFreshnessDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    const d = new Date(iso);
    return d.toLocaleString("es-CO", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
  } catch {
    return iso;
  }
}

function formatLag(lagHours: number | null | undefined): string {
  if (lagHours == null) return "";
  if (lagHours < 0.1) return "hace instantes";
  if (lagHours < 1) {
    const mins = Math.round(lagHours * 60);
    return `hace ${mins} min`;
  }
  const hours = Math.floor(lagHours);
  const mins = Math.round((lagHours - hours) * 60);
  return mins > 0 ? `hace ${hours}h ${mins}m` : `hace ${hours}h`;
}

function formatUrlHost(url: string): string {
  try {
    return url.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  } catch {
    return url;
  }
}

function formatTime(iso: string | undefined): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleTimeString("es-CO", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function BackendSourceCard(): JSX.Element {
  const { data, error, isLoading, isValidating, mutate } = useBackendStatus();
  const currentTenantSlug = useAuthStore((s) => s.currentTenant) ?? data?.currentTenant ?? "motoshop";
  const tenantDisplay = getTenantDisplay(currentTenantSlug);

  if (isLoading && !data) {
    return (
      <Card variant="default" hover={false} className="border-border">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
            <div className="flex items-center gap-2">
              <Skeleton className="h-6 w-6 rounded-full" />
              <Skeleton className="h-5 w-64 rounded-md" />
            </div>
            <div className="flex items-center gap-2">
              <Skeleton className="h-6 w-20 rounded-full" />
              <Skeleton className="h-8 w-24 rounded-lg" />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="rounded-lg border border-border bg-surface-alt/60 p-3.5 space-y-2.5"
              >
                <div className="flex items-center justify-between">
                  <Skeleton className="h-4 w-28 rounded" />
                  <Skeleton className="h-4 w-12 rounded-full" />
                </div>
                <Skeleton className="h-3 w-40 rounded" />
                <div className="flex items-center justify-between pt-1">
                  <Skeleton className="h-5 w-24 rounded-full" />
                  <Skeleton className="h-3 w-12 rounded" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </Card>
    );
  }

  const activeNode = data?.activeNode;
  const rawNodes = data?.nodes ?? [];
  const nodes = [...rawNodes].sort(
    (a, b) => (NODE_DISPLAY_ORDER[a.id] ?? 99) - (NODE_DISPLAY_ORDER[b.id] ?? 99),
  );
  const tenantHosts = data?.tenantHosts ?? resolveClusterHosts(rawNodes);
  const checkedAtTime = formatTime(data?.checkedAt);
  const activeFreshness = rawNodes.find((n) => n.isActive)?.freshness;
  const activeColorDot = activeNode
    ? getTenantRouteDotColor(
        currentTenantSlug === "masvital" ? "masvital" : "motoshop",
        activeNode,
        rawNodes,
        tenantHosts,
      )
    : "bg-error";

  const hasAnyFailover =
    (tenantHosts.masvital !== null && tenantHosts.masvital.id !== "masvital") ||
    (tenantHosts.motoshop !== null && tenantHosts.motoshop.id !== "motoshop");

  return (
    <Card variant="default" hover={false} className="border-border bg-surface shadow-sm">
      <div className="space-y-4">
        {/* Top Header: Active Root Banner & Refresh Controls */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-border pb-3">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2.5">
              {activeNode ? (
                <span className="flex h-3 w-3 relative">
                  <span className={`animate-ping absolute inline-flex h-full w-full rounded-full ${activeColorDot} opacity-75`} />
                  <span className={`relative inline-flex rounded-full h-3 w-3 ${activeColorDot}`} />
                </span>
              ) : (
                <span className="inline-flex rounded-full h-3 w-3 bg-error" />
              )}

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-text-primary">
                  {activeNode ? (
                    <>
                      Conectado activamente a:{" "}
                      <span className="text-text-primary underline decoration-accent decoration-2 underline-offset-4">
                        {activeNode.name}
                      </span>
                    </>
                  ) : (
                    <span className="text-error">Sin conexión activa al cluster</span>
                  )}
                </span>

                {/* Active Tenant Badge */}
                <Badge
                  variant="default"
                  size="sm"
                  className="border border-border font-medium"
                >
                  {tenantDisplay?.name ?? currentTenantSlug}
                </Badge>

                {activeFreshness?.fileMtimeUtc && (
                  <span className="text-xs text-text-muted font-normal">
                    · Últimos datos procesados:{" "}
                    <strong className="font-mono text-text-primary">
                      {formatFreshnessDate(activeFreshness.fileMtimeUtc)}
                    </strong>{" "}
                    ({formatLag(activeFreshness.lagHours)})
                  </span>
                )}
              </div>
            </div>

            {rawNodes.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-alt px-2.5 py-0.5 text-text-secondary">
                  <span
                    className={`inline-block h-2 w-2 rounded-full ${getTenantRouteDotColor(
                      "masvital",
                      tenantHosts.masvital,
                      rawNodes,
                      tenantHosts,
                    )}`}
                  />
                  <span>
                    <strong className="text-text-primary">MasVital:</strong>{" "}
                    {tenantHosts.masvital ? tenantHosts.masvital.name : "Sin conexión"}
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-alt px-2.5 py-0.5 text-text-secondary">
                  <span
                    className={`inline-block h-2 w-2 rounded-full ${getTenantRouteDotColor(
                      "motoshop",
                      tenantHosts.motoshop,
                      rawNodes,
                      tenantHosts,
                    )}`}
                  />
                  <span>
                    <strong className="text-text-primary">MotoShop:</strong>{" "}
                    {tenantHosts.motoshop ? tenantHosts.motoshop.name : "Sin conexión"}
                  </span>
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-3 text-xs text-text-muted">
            {data?.checkedAt && (
              <span className="font-mono text-[0.6875rem]">
                Comprobado: {checkedAtTime}
              </span>
            )}
            <button
              type="button"
              onClick={() => mutate()}
              disabled={isValidating}
              title="Actualizar estado de conexión"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-alt px-2.5 py-1 text-xs font-medium text-text-primary transition-colors hover:bg-surface-alt/80 disabled:opacity-60 disabled:cursor-not-allowed"
            >
              <svg
                className={`h-3.5 w-3.5 text-text-secondary ${
                  isValidating ? "animate-spin text-accent" : ""
                }`}
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                />
              </svg>
              <span>{isValidating ? "Comprobando..." : "Actualizar"}</span>
            </button>
          </div>
        </div>

        {error && !data && (
          <div className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-xs text-warning">
            No se pudo consultar el estado del cluster en este momento. Revisa la conexión de red.
          </div>
        )}

        {/* 3-Column Cluster Nodes Grid */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {nodes.map((node) => {
            const pres = getNodePresentation(node, tenantHosts);
            const host = formatUrlHost(node.url);
            const isRender = node.id === "render";
            const freshTenantLabel =
              node.freshnessTenant === "masvital"
                ? " · MasVital"
                : node.freshnessTenant === "motoshop"
                  ? " · MotoShop"
                  : "";

            return (
              <div
                key={node.id}
                data-node-id={node.id}
                data-node-color={pres.color}
                className={`relative flex flex-col justify-between rounded-xl border p-3.5 transition-all ${pres.styles.card}`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <NodeIcon id={node.id} className={pres.styles.icon} />
                      <span className="text-sm font-semibold text-text-primary truncate">
                        {node.name}
                      </span>
                    </div>

                    <span
                      className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[0.6875rem] font-semibold ${pres.styles.pill}`}
                    >
                      {pres.topBadge}
                    </span>
                  </div>

                  <p className="font-mono text-xs text-text-muted truncate mb-1" title={node.url}>
                    {host}
                  </p>

                  <div className="mb-2 flex items-center justify-between gap-2 rounded-lg bg-surface/70 px-2 py-1.5 text-xs">
                    <span className="text-text-muted">
                      {isRender ? "Commit de la API en la nube" : "Commit de la API local"}
                    </span>
                    {node.deployedCommit ? (
                      <a
                        href={`https://github.com/javierportillar/motoshopData/commit/${node.deployedCommit}`}
                        target="_blank"
                        rel="noreferrer"
                        title={`SHA confirmado por ${isRender ? "Render" : "Guardian"}: ${node.deployedCommit}`}
                        className="font-mono font-semibold text-accent hover:underline"
                      >
                        {node.deployedCommit}
                      </a>
                    ) : (
                      <span className="text-text-muted">
                        {node.status === "online"
                          ? "Sin dato"
                          : isRender
                            ? "Nube fuera de línea"
                            : "PC fuera de línea"}
                      </span>
                    )}
                  </div>

                  {pres.detailNote && (
                    <p className="text-[0.75rem] leading-snug text-text-secondary mb-2.5">
                      {pres.detailNote}
                    </p>
                  )}

                  {/* Data Freshness Box */}
                  {node.freshness?.fileMtimeUtc && (
                    <div className="mb-3 rounded-lg border border-border/70 bg-surface/85 p-2 text-xs space-y-1">
                      <div className="flex items-center justify-between text-text-secondary">
                        <span className="text-[0.6875rem] font-medium uppercase tracking-wider text-text-muted">
                          Datos procesados{freshTenantLabel}
                        </span>
                        {node.freshness.status === "OK" ? (
                          <span className="text-[0.625rem] font-semibold text-success">Al día</span>
                        ) : node.freshness.status === "WARN" ? (
                          <span className="text-[0.625rem] font-semibold text-warning">
                            Atraso ({formatLag(node.freshness.lagHours)})
                          </span>
                        ) : (
                          <span className="text-[0.625rem] font-semibold text-error">Desactualizado</span>
                        )}
                      </div>
                      <div className="flex items-baseline justify-between font-mono text-xs text-text-primary">
                        <span>{formatFreshnessDate(node.freshness.fileMtimeUtc)}</span>
                        {node.freshness.lagHours != null && (
                          <span className="text-[0.6875rem] text-text-muted">
                            {formatLag(node.freshness.lagHours)}
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-border/60">
                  <div className="flex items-center gap-1.5">
                    <span className={`inline-block h-2.5 w-2.5 rounded-full ${pres.styles.dot}`} />
                    <span
                      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[0.6875rem] font-medium ${pres.styles.statusPill}`}
                    >
                      {pres.statusLabel}
                    </span>
                  </div>

                  <div className="text-xs text-text-muted font-mono">
                    {node.latencyMs != null ? `${node.latencyMs} ms` : "—"}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Color Legend & Honest Failover Scope Note */}
        <div className="flex flex-col gap-1.5 pt-1 text-[0.75rem] text-text-muted sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-green-600" />
              <span>Verde: solo MasVital</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-red-600" />
              <span>Rojo: solo MotoShop</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-blue-600" />
              <span>Azul: ambos en un nodo</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-neutral-400" />
              <span>Gris: apagado / sin servicios</span>
            </span>
          </div>

          {hasAnyFailover && (
            <span className="text-[0.6875rem] text-text-secondary">
              Respaldo cubre consultas/dashboards; POS y Bancolombia requieren el PC propio encendido.
            </span>
          )}
        </div>
      </div>
    </Card>
  );
}
