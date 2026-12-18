export const PRIMARY_API_BASE =
  process.env.NEXT_PUBLIC_API_URL ?? "https://api.fragloesja.uk";

export const MOTOSHOP_LOCAL_BASE =
  process.env.MOTOSHOP_LOCAL_API_URL ?? "https://motoshop-local.fragloesja.uk";

export const MASVITAL_LOCAL_BASE =
  process.env.MASVITAL_LOCAL_API_URL ?? "https://masvital-local.fragloesja.uk";

export const FALLBACK_API_BASE =
  process.env.FALLBACK_API_URL ?? "https://local-api.fragloesja.uk";

export type BackendNodeId = "render" | "motoshop" | "masvital" | "custom";

export interface BackendNodeInfo {
  id: BackendNodeId;
  name: string;
  url: string;
  isPrimary: boolean;
}

export type NodeHealthStatus = "online" | "suspended" | "offline";

export interface NodeFreshnessInfo {
  status: "OK" | "WARN" | "STALE" | "CRITICAL" | "ERROR";
  backend: string;
  lagHours: number | null;
  fileMtimeUtc: string | null;
  fileSizeBytes?: number | null;
}

export type TenantHostId = "motoshop" | "masvital";

export interface ClusterNodeStatus extends BackendNodeInfo {
  status: NodeHealthStatus;
  statusCode: number | null;
  latencyMs: number | null;
  deployedCommit?: string | null;
  isActive: boolean;
  freshness?: NodeFreshnessInfo | null;
  freshnessTenant?: string | null;
  hostedTenants?: TenantHostId[];
}

export interface ClusterTenantHosts {
  motoshop: BackendNodeInfo | null;
  masvital: BackendNodeInfo | null;
}

export interface ClusterStatus {
  activeNode: BackendNodeInfo | null;
  currentTenant: string | null;
  nodes: ClusterNodeStatus[];
  tenantHosts?: ClusterTenantHosts;
  checkedAt: string;
}

export interface FailoverResult {
  resp: Response;
  isFallback: boolean;
  activeNode: BackendNodeInfo;
}

export function identifyNode(url: string): BackendNodeInfo {
  const normalized = url.toLowerCase();
  if (
    normalized.includes("motoshop-local") ||
    normalized.startsWith(MOTOSHOP_LOCAL_BASE.toLowerCase())
  ) {
    return {
      id: "motoshop",
      name: "PC MotoShop (Local)",
      url: MOTOSHOP_LOCAL_BASE,
      isPrimary: false,
    };
  }
  if (
    normalized.includes("masvital-local") ||
    normalized.startsWith(MASVITAL_LOCAL_BASE.toLowerCase())
  ) {
    return {
      id: "masvital",
      name: "PC MasVital (Local)",
      url: MASVITAL_LOCAL_BASE,
      isPrimary: false,
    };
  }
  if (
    normalized.includes("api.fragloesja.uk") ||
    normalized.startsWith(PRIMARY_API_BASE.toLowerCase()) ||
    normalized.includes("render")
  ) {
    return {
      id: "render",
      name: "Render (Nube)",
      url: PRIMARY_API_BASE,
      isPrimary: true,
    };
  }
  return {
    id: "custom",
    name: "Servidor Personalizado",
    url,
    isPrimary: false,
  };
}

function extractTenant(headers: HeadersInit | undefined): string | null {
  if (!headers) return null;
  if (headers instanceof Headers) {
    return headers.get("x-tenant")?.toLowerCase() ?? null;
  }
  if (Array.isArray(headers)) {
    const found = headers.find(([k]) => k.toLowerCase() === "x-tenant");
    return found ? found[1].toLowerCase() : null;
  }
  if (typeof headers === "object") {
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === "x-tenant" && typeof v === "string") {
        return v.toLowerCase();
      }
    }
  }
  return null;
}

/**
 * Nodo que sirve el ERP de un tenant, y sólo ese.
 *
 * Para escrituras no idempotentes (la venta del POS) no se puede cascadear: el
 * nodo del otro tenant tiene su PROPIA base, así que una venta de MasVital que
 * se reintenta allá queda escrita en el ERP de MotoShop. Devuelve `null` si no
 * hay un nodo propio configurado.
 */
export function resolveTenantNodeBase(tenant: string | null): string | null {
  if (tenant === "masvital") return MASVITAL_LOCAL_BASE || null;
  if (tenant === "motoshop") return MOTOSHOP_LOCAL_BASE || null;
  return null;
}

export function resolveFallbackUrls(tenant: string | null): string[] {
  const customList = process.env.FALLBACK_API_URLS
    ? process.env.FALLBACK_API_URLS.split(",").map((s) => s.trim()).filter(Boolean)
    : [];

  if (customList.length > 0) {
    return customList;
  }

  // Prioritize the tenant's own PC first, then cascade to the other PC
  const candidates: string[] = [];
  if (tenant === "masvital") {
    candidates.push(MASVITAL_LOCAL_BASE, MOTOSHOP_LOCAL_BASE, FALLBACK_API_BASE);
  } else {
    candidates.push(MOTOSHOP_LOCAL_BASE, MASVITAL_LOCAL_BASE, FALLBACK_API_BASE);
  }

  // Filter unique valid candidates distinct from primary
  const unique = new Set<string>();
  for (const url of candidates) {
    if (url && url !== PRIMARY_API_BASE) {
      unique.add(url);
    }
  }
  return Array.from(unique);
}

/** Stable labels used to pin bank verification jobs to the node that owns them. */
export type BankNodeLabel = "primary" | "motoshop-local" | "masvital-local" | "fallback";

const BANK_NODE_BASES: ReadonlyArray<{ label: BankNodeLabel; base: string }> = [
  { label: "primary", base: PRIMARY_API_BASE },
  { label: "motoshop-local", base: MOTOSHOP_LOCAL_BASE },
  { label: "masvital-local", base: MASVITAL_LOCAL_BASE },
  { label: "fallback", base: FALLBACK_API_BASE },
];

function normalizeBaseForMatch(base: string): string {
  return base.replace(/\/+$/, "").toLowerCase();
}

/** Maps an answering base URL to its stable node label, when known. */
export function bankNodeLabelForBase(base: string): BankNodeLabel | null {
  const normalized = normalizeBaseForMatch(base);
  const match = BANK_NODE_BASES.find(
    (entry) => normalizeBaseForMatch(entry.base) === normalized,
  );
  return match ? match.label : null;
}

/** Maps a node label received from the browser back to its base URL, when known. */
export function bankNodeBaseForLabel(
  label: string | null | undefined,
): string | null {
  if (!label) return null;
  const normalized = label.trim().toLowerCase();
  const match = BANK_NODE_BASES.find((entry) => entry.label === normalized);
  return match ? match.base : null;
}

/**
 * Ordered failover candidates for a tenant: primary first, then the tenant-aware
 * fallback list. Duplicates are collapsed and `skipBase` is removed, so callers
 * never re-query the node that just failed.
 */
export function resolveFailoverCandidateOrder(
  tenant: string | null,
  skipBase: string | null = null,
): string[] {
  const skip = skipBase ? normalizeBaseForMatch(skipBase) : null;
  const ordered = [PRIMARY_API_BASE, ...resolveFallbackUrls(tenant)];
  const seen = new Set<string>();
  const result: string[] = [];

  for (const base of ordered) {
    const normalized = normalizeBaseForMatch(base);
    if (skip !== null && normalized === skip) continue;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(base);
  }

  return result;
}

/**
 * First failover base distinct from `skipBase`, or `null` when no other node is
 * configured. Used for the single fallback attempt after a pinned node dies.
 */
export function resolveDistinctFailoverBase(
  tenant: string | null,
  skipBase: string | null,
): string | null {
  return resolveFailoverCandidateOrder(tenant, skipBase)[0] ?? null;
}

export interface DetailedFailoverResult {
  response: Response;
  /** Base URL (without path) that answered the request. */
  base: string;
  isFallback: boolean;
}

/**
 * Fetch from primary backend with automatic, low-latency failover across redundant
 * fallback nodes (MotoShop PC & MasVital PC).
 * If the primary is down or suspended (502/503/504), it tries candidate fallbacks in priority
 * order until one succeeds.
 *
 * Detailed variant: also reports which base URL answered, so callers can pin
 * subsequent requests (bank job polls) to that exact node.
 */
/**
 * Timeouts por tipo de request.
 *
 * - LLM: respuestas de segundos a minutos (60 s / 50 s).
 * - Venta del POS (`POST /api/pos/sales`): el insert legacy bloquea `contadores`
 *   y escribe varias tablas; con los 5 s por defecto el failover abortaba y el
 *   proxy devolvía el 503 del primario. El cajero veía "rechazó la venta (503)"
 *   y la venta quedaba sin registrar (MasVital, 2026-10-27).
 * - Resto: 8 s / 5 s.
 */
export function resolveTimeoutsForPath(
  normalizedPath: string,
  timeoutMs: number,
  fallbackTimeoutMs: number,
): { timeout: number; fallbackTimeout: number } {
  const isLlm =
    normalizedPath.startsWith("/api/llm") || normalizedPath.startsWith("/llm");
  const isPosSale = normalizedPath === "/api/pos/sales";
  const porDefecto =
    timeoutMs !== 8000 ? timeoutMs : isLlm ? 60000 : isPosSale ? 30000 : 8000;
  const porDefectoFallback =
    fallbackTimeoutMs !== 5000 ? fallbackTimeoutMs : isLlm ? 50000 : isPosSale ? 30000 : 5000;
  return { timeout: porDefecto, fallbackTimeout: porDefectoFallback };
}

export async function fetchWithFailoverDetailed(
  pathAndQuery: string,
  init: RequestInit,
  timeoutMs = 8000,
  fallbackTimeoutMs = 5000,
): Promise<DetailedFailoverResult> {
  const normalizedPath = pathAndQuery.startsWith("/")
    ? pathAndQuery
    : `/${pathAndQuery}`;
  const primaryUrl = `${PRIMARY_API_BASE}${normalizedPath}`;

  const { timeout: effectiveTimeout, fallbackTimeout: effectiveFallbackTimeout } =
    resolveTimeoutsForPath(normalizedPath, timeoutMs, fallbackTimeoutMs);

  const tenant = extractTenant(init.headers);
  const fallbackUrls = resolveFallbackUrls(tenant);

  let primaryResp: Response | null = null;
  let primaryError: unknown = null;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), effectiveTimeout);

    if (init.signal) {
      if (init.signal.aborted) {
        controller.abort();
      } else {
        init.signal.addEventListener("abort", () => controller.abort(), {
          once: true,
        });
      }
    }

    primaryResp = await fetch(primaryUrl, {
      ...init,
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    // If primary returned any 5xx error (500, 502, 503, 504, 530), trigger failover cascade
    if (fallbackUrls.length > 0 && primaryResp.status >= 500) {
      const fallbackResult = await executeFallbackCascade(
        fallbackUrls,
        normalizedPath,
        init,
        effectiveFallbackTimeout,
      );
      if (fallbackResult) {
        return fallbackResult;
      }
    }

    return {
      response: primaryResp,
      base: PRIMARY_API_BASE,
      isFallback: false,
    };
  } catch (err) {
    primaryError = err;
    if (init.signal?.aborted) {
      throw err;
    }
    if (fallbackUrls.length > 0) {
      const fallbackResult = await executeFallbackCascade(
        fallbackUrls,
        normalizedPath,
        init,
        effectiveFallbackTimeout,
      );
      if (fallbackResult) {
        return fallbackResult;
      }
    }
    throw primaryError;
  }
}

/**
 * Backwards-compatible failover entrypoint. Delegates to the detailed variant
 * and keeps the existing `FailoverResult` shape.
 */
export async function fetchWithFailover(
  pathAndQuery: string,
  init: RequestInit,
  timeoutMs = 8000,
  fallbackTimeoutMs = 5000,
): Promise<FailoverResult> {
  const detailed = await fetchWithFailoverDetailed(
    pathAndQuery,
    init,
    timeoutMs,
    fallbackTimeoutMs,
  );
  return {
    resp: detailed.response,
    isFallback: detailed.isFallback,
    activeNode: identifyNode(detailed.base),
  };
}

/**
 * Sends a request directly to a known base URL, with no failover.
 * Used for node-affinity requests (bank job polls) where a different node
 * would not know the job.
 */
export async function fetchFromBase(
  base: string,
  pathAndQuery: string,
  init: RequestInit,
  timeoutMs = 8000,
): Promise<Response> {
  const normalizedPath = pathAndQuery.startsWith("/")
    ? pathAndQuery
    : `/${pathAndQuery}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  if (init.signal) {
    if (init.signal.aborted) {
      controller.abort();
    } else {
      init.signal.addEventListener("abort", () => controller.abort(), {
        once: true,
      });
    }
  }

  try {
    return await fetch(`${base}${normalizedPath}`, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Orden "PCs primero" para la sesión (login y /auth/me): el nodo del negocio,
 * después los demás nodos del cascade y Render al FINAL.
 *
 * Render está en el plan gratis: si está dormido, cada intento esperaba 8 s
 * antes de pasar a las PCs. El 2026-12-18, por un incidente de Render ("free
 * services not spinning up"), respondía 503 a todo. Con Render primero, entrar
 * y confirmar los permisos dependía de que la PC contestara en los 5 s que le
 * quedaban, y fallaba con "Sesión sin verificar". Las PCs validan al usuario
 * contra Supabase igual que Render, así que cualquier nodo sirve para la
 * sesión. Con las PCs apagadas, el túnel responde enseguida y se llega a
 * Render casi sin demora.
 */
export function resolveNodesFirstOrder(tenant: string | null): string[] {
  const primary = normalizeBaseForMatch(PRIMARY_API_BASE);
  const propio = resolveTenantNodeBase(tenant);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const base of [...(propio ? [propio] : []), ...resolveFallbackUrls(tenant)]) {
    const normalized = normalizeBaseForMatch(base);
    if (normalized === primary || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(base);
  }
  result.push(PRIMARY_API_BASE);
  return result;
}

export interface NodesFirstOptions {
  tenant: string | null;
  /**
   * ¿Esta respuesta (< 500) cierra la búsqueda? Por defecto, sí. En /auth/me
   * un 401 no es definitivo: otro nodo puede aceptar el token.
   */
  esDefinitiva?: (resp: Response) => boolean;
  /** Tiempo máximo por nodo. */
  timeoutMs?: number;
}

/**
 * Prueba los nodos en el orden de `resolveNodesFirstOrder` hasta obtener una
 * respuesta definitiva. Un 5xx, un timeout o un host que no resuelve pasan al
 * siguiente nodo. Si ninguno responde algo definitivo, devuelve la primera
 * respuesta no definitiva (el 401 que tiene que disparar el refresh), o si no
 * el último 5xx. Si ningún nodo respondió, relanza el último error.
 */
export async function fetchNodesFirst(
  pathAndQuery: string,
  init: RequestInit,
  { tenant, esDefinitiva = () => true, timeoutMs = 8000 }: NodesFirstOptions,
): Promise<DetailedFailoverResult> {
  const primary = normalizeBaseForMatch(PRIMARY_API_BASE);
  let noDefinitiva: DetailedFailoverResult | null = null;
  let ultimo5xx: DetailedFailoverResult | null = null;
  let ultimoError: unknown = null;

  // Cuerpos que no se van a leer: se liberan para no retener la conexión.
  const descartar = (resp: Response, salvo: Response): void => {
    if (resp !== salvo) void resp.body?.cancel().catch(() => undefined);
  };

  for (const base of resolveNodesFirstOrder(tenant)) {
    if (init.signal?.aborted) {
      throw init.signal.reason ?? new DOMException("The operation was aborted", "AbortError");
    }
    let response: Response;
    try {
      response = await fetchFromBase(base, pathAndQuery, init, timeoutMs);
    } catch (error) {
      if (init.signal?.aborted) throw error;
      ultimoError = error;
      continue;
    }
    const result: DetailedFailoverResult = {
      response,
      base,
      isFallback: normalizeBaseForMatch(base) !== primary,
    };
    if (response.status < 500) {
      if (esDefinitiva(response)) {
        if (noDefinitiva) descartar(noDefinitiva.response, response);
        if (ultimo5xx) descartar(ultimo5xx.response, response);
        return result;
      }
      if (noDefinitiva) {
        descartar(response, noDefinitiva.response);
      } else {
        noDefinitiva = result;
      }
      continue;
    }
    if (ultimo5xx) descartar(ultimo5xx.response, response);
    ultimo5xx = result;
  }

  if (noDefinitiva) {
    if (ultimo5xx) descartar(ultimo5xx.response, noDefinitiva.response);
    return noDefinitiva;
  }
  if (ultimo5xx) return ultimo5xx;
  throw ultimoError ?? new Error("Ningún nodo configurado");
}

/**
 * Nodos donde buscar un reporte del asistente: primero la PC del negocio (si
 * no lo tiene, contesta 404 enseguida y no despierta a Render), después el
 * orden del cascade, que es por donde pasó el chat que lo generó.
 */
export function resolveReportHolderOrder(tenant: string | null): string[] {
  const nodo = resolveTenantNodeBase(tenant);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const base of [...(nodo ? [nodo] : []), ...resolveFailoverCandidateOrder(tenant)]) {
    const normalized = normalizeBaseForMatch(base);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(base);
  }
  return result;
}

/**
 * Descarga de un reporte del asistente. El archivo queda en el disco del nodo
 * que respondió el chat, y el chat va por el cascade (primario primero), así
 * que puede estar en Render o en una PC. Se prueba cada nodo y se sigue con el
 * próximo cuando contesta 404 (no lo tiene), 5xx o no responde. Un 401 o 403
 * es definitivo: ese nodo tiene el archivo y rechaza el acceso.
 */
export async function fetchReportFromHolder(
  tenant: string | null,
  pathAndQuery: string,
  init: RequestInit,
  timeoutMs = 15_000,
): Promise<DetailedFailoverResult> {
  let last: DetailedFailoverResult | null = null;
  let lastError: unknown = null;
  for (const base of resolveReportHolderOrder(tenant)) {
    let response: Response;
    try {
      response = await fetchFromBase(base, pathAndQuery, init, timeoutMs);
    } catch (error) {
      lastError = error;
      continue;
    }
    const result: DetailedFailoverResult = {
      response,
      base,
      isFallback: normalizeBaseForMatch(base) !== normalizeBaseForMatch(PRIMARY_API_BASE),
    };
    if (response.status !== 404 && response.status < 500) return result;
    if (last) await last.response.body?.cancel().catch(() => undefined);
    last = result;
  }
  if (last) return last;
  throw lastError ?? new Error("Ningún nodo configurado para descargar el reporte");
}

/**
 * ¿El 5xx del nodo es un error de la aplicación (JSON con `detail`) y no un
 * "nodo caído" (HTML del túnel o del primario)?
 *
 * Sin esto, el failover descartaba el 503 `erp_save_failed` del nodo —que trae
 * el motivo real— y devolvía el 503 en HTML del primario parkeado. El operador
 * veía "Service Unavailable" en vez de "el ERP no pudo guardar".
 */
async function pareceErrorDeAplicacion(resp: Response): Promise<boolean> {
  const tipo = resp.headers.get("content-type") ?? "";
  if (!tipo.includes("application/json")) return false;
  try {
    const data: unknown = await resp.clone().json();
    const detalle =
      data && typeof data === "object"
        ? (data as Record<string, unknown>).detail
        : undefined;
    return typeof detalle === "string" || (typeof detalle === "object" && detalle !== null);
  } catch {
    return false;
  }
}

/** Código con el que un nodo dice "tengo la base de OTRO negocio". */
export const TENANT_NO_SERVIDO = "tenant_no_servido";

/**
 * ¿El 5xx dice que este nodo tiene la base de otro negocio?
 *
 * Cada PC lee el ERP de SU base MySQL. Cuando el nodo de un negocio parpadea,
 * la cascada prueba la PC del otro, que antes respondía con SUS facturas,
 * productos y precios bajo el nombre equivocado (las ventas de MasVital salían
 * vacías desde la base de MotoShop, 2026-12-12). Ahora esa PC responde 503
 * `tenant_no_servido`: no es la respuesta, hay que seguir buscando.
 */
async function esTenantNoServido(resp: Response): Promise<boolean> {
  const tipo = resp.headers.get("content-type") ?? "";
  if (!tipo.includes("application/json")) return false;
  try {
    const data: unknown = await resp.clone().json();
    const detalle =
      data && typeof data === "object"
        ? (data as Record<string, unknown>).detail
        : undefined;
    if (!detalle || typeof detalle !== "object") return false;
    const campos = detalle as Record<string, unknown>;
    return (
      campos.code === TENANT_NO_SERVIDO || campos.error_codigo === TENANT_NO_SERVIDO
    );
  } catch {
    return false;
  }
}

async function executeFallbackCascade(
  fallbackUrls: string[],
  path: string,
  init: RequestInit,
  perNodeTimeoutMs = 5000,
): Promise<DetailedFailoverResult | null> {
  // Respuesta honesta de último recurso: "esta PC es de otro negocio". Sólo se
  // devuelve si ningún otro nodo atiende al negocio pedido.
  let noServido: DetailedFailoverResult | null = null;
  for (const baseUrl of fallbackUrls) {
    if (init.signal?.aborted) {
      throw init.signal.reason ?? new DOMException("The operation was aborted", "AbortError");
    }

    const targetUrl = `${baseUrl}${path}`;
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), perNodeTimeoutMs);

      if (init.signal) {
        init.signal.addEventListener("abort", () => controller.abort(), {
          once: true,
        });
      }

      const resp = await fetch(targetUrl, {
        ...init,
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      // If this node responds with valid HTTP (even 4xx client errors like 404 or 401),
      // it is considered alive and answering for the cluster.
      if (resp.status < 500) {
        return {
          response: resp,
          base: baseUrl,
          isFallback: true,
        };
      }
      // Nodo de otro negocio: no es la respuesta, se sigue con el siguiente.
      if (await esTenantNoServido(resp)) {
        noServido ??= { response: resp, base: baseUrl, isFallback: true };
        continue;
      }
      // 5xx: si trae un `detail` en JSON es un error de la aplicación y hay que
      // devolverlo tal cual (es la única explicación que va a ver el cajero).
      if (await pareceErrorDeAplicacion(resp)) {
        return { response: resp, base: baseUrl, isFallback: true };
      }
      // Si el nodo devuelve HTML (túnel caído), se prueba el siguiente.
    } catch (err) {
      if (init.signal?.aborted) {
        throw err;
      }
      // Continue to next node in the pool
    }
  }

  return noServido;
}

/**
 * Resuelve en qué nodo queda alojado realmente cada negocio según disponibilidad:
 * - Cada negocio vive en su propio PC cuando está online.
 * - Si un PC está caído/apagado, ese negocio pasa al otro PC si está online.
 * - Si ambos PCs están caídos, ambos pasan a Render como último recurso.
 */
export function resolveClusterHosts(
  nodes: ReadonlyArray<BackendNodeInfo & { status: NodeHealthStatus }>,
): ClusterTenantHosts {
  const byId = new Map(nodes.map((node) => [node.id, node]));

  const pickFirstOnline = (order: BackendNodeId[]): BackendNodeInfo | null => {
    for (const id of order) {
      const candidate = byId.get(id);
      if (candidate && candidate.status === "online") {
        return {
          id: candidate.id,
          name: candidate.name,
          url: candidate.url,
          isPrimary: candidate.isPrimary,
        };
      }
    }
    return null;
  };

  return {
    motoshop: pickFirstOnline(["motoshop", "masvital", "render"]),
    masvital: pickFirstOnline(["masvital", "motoshop", "render"]),
  };
}

interface NodeHealthProbe {
  info: BackendNodeInfo;
  status: NodeHealthStatus;
  statusCode: number | null;
  latencyMs: number | null;
  deployedCommit: string | null;
}

async function probeNodeHealth(
  baseUrl: string,
  timeoutMs: number,
): Promise<NodeHealthProbe> {
  const info = identifyNode(baseUrl);
  const targetUrl = `${baseUrl.replace(/\/$/, "")}/health`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startTime = Date.now();

  try {
    const res = await fetch(targetUrl, {
      method: "GET",
      signal: controller.signal,
      // Sin esto, Next cachea la respuesta del sondeo y el panel muestra para
      // siempre el estado/frescura de la primera vez que se consultó (se veían
      // datos del 3 de noviembre mientras los nodos tenían 13 minutos).
      cache: "no-store",
    });
    const latencyMs = Math.max(1, Date.now() - startTime);
    clearTimeout(timer);

    if (res.status < 400) {
      const health = await res.json().catch(() => null);
      const rawCommit = health?.deployed_commit;
      const deployedCommit =
        typeof rawCommit === "string" && /^[0-9a-f]{7,40}$/i.test(rawCommit)
          ? rawCommit.toLowerCase()
          : null;
      return {
        info,
        status: "online",
        statusCode: res.status,
        latencyMs,
        deployedCommit,
      };
    }
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      return {
        info,
        status: "suspended",
        statusCode: res.status,
        latencyMs,
        deployedCommit: null,
      };
    }
    return {
      info,
      status: "offline",
      statusCode: res.status,
      latencyMs,
      deployedCommit: null,
    };
  } catch {
    clearTimeout(timer);
    return {
      info,
      status: "offline",
      statusCode: null,
      latencyMs: null,
      deployedCommit: null,
    };
  }
}

async function probeNodeFreshness(
  baseUrl: string,
  tenant: string | null,
): Promise<NodeFreshnessInfo | null> {
  try {
    const tenantParam = tenant ? `?tenant=${encodeURIComponent(tenant)}` : "";
    const freshUrl = `${baseUrl.replace(/\/$/, "")}/api/health/data-freshness${tenantParam}`;
    const freshCtrl = new AbortController();
    const freshTimer = setTimeout(() => freshCtrl.abort(), 2000);
    const freshRes = await fetch(freshUrl, {
      method: "GET",
      signal: freshCtrl.signal,
      cache: "no-store",
    });
    clearTimeout(freshTimer);
    if (!freshRes.ok) return null;

    const freshJson = await freshRes.json();
    return {
      status: freshJson.status,
      backend: freshJson.backend,
      lagHours: typeof freshJson.lag_hours === "number" ? freshJson.lag_hours : null,
      fileMtimeUtc: freshJson.file_mtime_utc ?? null,
      fileSizeBytes: freshJson.file_size_bytes ?? null,
    };
  } catch {
    return null;
  }
}

const clusterStatusCache = new Map<string, { timestamp: number; data: ClusterStatus }>();
const CLUSTER_CACHE_TTL_MS = 5000;

export function clearClusterStatusCache(): void {
  clusterStatusCache.clear();
}

/**
 * Probes all candidate base nodes (Render, MotoShop PC, MasVital PC) on /health in parallel
 * to return live cluster status, latency, hosted tenants per node, and the active node for
 * the current tenant. Uses a short 5-second TTL cache to prevent probe storms.
 */
export async function checkClusterStatus(
  tenant: string | null,
  probeTimeoutMs = 3000,
  skipCache = false,
): Promise<ClusterStatus> {
  const normalizedTenant = tenant?.trim().toLowerCase() || null;
  const cacheKey = normalizedTenant ?? "_default";
  const now = Date.now();
  const cached = clusterStatusCache.get(cacheKey);

  if (!skipCache && cached && now - cached.timestamp < CLUSTER_CACHE_TTL_MS) {
    return cached.data;
  }

  const candidateBases = [
    PRIMARY_API_BASE,
    MOTOSHOP_LOCAL_BASE,
    MASVITAL_LOCAL_BASE,
  ];

  const healthProbes = await Promise.all(
    candidateBases.map((base) => probeNodeHealth(base, probeTimeoutMs)),
  );

  const tenantHosts = resolveClusterHosts(
    healthProbes.map((p) => ({ ...p.info, status: p.status })),
  );
  const activeNode =
    normalizedTenant === "masvital" ? tenantHosts.masvital : tenantHosts.motoshop;

  const nodes: ClusterNodeStatus[] = await Promise.all(
    healthProbes.map(async (p) => {
      const hostedTenants: TenantHostId[] = [];
      if (tenantHosts.masvital?.id === p.info.id) hostedTenants.push("masvital");
      if (tenantHosts.motoshop?.id === p.info.id) hostedTenants.push("motoshop");

      const isActive = activeNode !== null && p.info.id === activeNode.id;

      // Para el nodo activo de la sesión se consulta la frescura del negocio actual
      // (para el banner superior); para otro nodo local online que aloja su propio
      // negocio se consulta la frescura real de ese negocio.
      const freshnessTenant: string | null =
        p.status !== "online"
          ? null
          : isActive && normalizedTenant
            ? normalizedTenant
            : hostedTenants.length === 1
              ? (hostedTenants[0] ?? null)
              : normalizedTenant;

      const freshness =
        p.status === "online"
          ? await probeNodeFreshness(p.info.url, freshnessTenant)
          : null;

      return {
        ...p.info,
        status: p.status,
        statusCode: p.statusCode,
        latencyMs: p.latencyMs,
        deployedCommit: p.deployedCommit,
        isActive,
        freshness,
        freshnessTenant,
        hostedTenants,
      };
    }),
  );

  const result: ClusterStatus = {
    activeNode,
    currentTenant: tenant,
    nodes,
    tenantHosts,
    checkedAt: new Date(now).toISOString(),
  };

  clusterStatusCache.set(cacheKey, { timestamp: now, data: result });
  return result;
}
