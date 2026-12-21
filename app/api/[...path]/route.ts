import { NextRequest, NextResponse } from "next/server";
import {
  bankNodeBaseForLabel,
  bankNodeLabelForBase,
  fetchFromBase,
  fetchNodesFirst,
  fetchReportFromHolder,
  fetchWithFailoverDetailed,
  resolveDistinctFailoverBase,
  resolveTenantNodeBase,
} from "@/lib/api/backendFailover";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const BANK_VERIFICACIONES_PATH = "/api/erp/bank/verificaciones";
const BANK_JOB_PATH = /^\/api\/erp\/bank\/verificaciones\/[^/]+$/;
const BANK_VENTA_STAMP_PATH = /^\/api\/erp\/bank\/ventas\/[^/]+\/[^/]+\/verificacion$/;
const ERP_ANNULMENT_PATH = /^\/api\/erp\/documents\/[^/]+\/\d+\/annulment$/;
/**
 * Altas y ediciones de terceros (Maestros y la caja): escriben en el
 * `terceros` de SgHermes del negocio, así que van a su PC y nunca cascadean.
 */
const ERP_TERCERO_WRITE_PATH = /^\/api\/erp\/terceros(\/[^/]+)?$/;
const POS_CUSTOMERS_PATH = "/api/pos/customers";
/**
 * Ventas en espera compartidas entre cajas: viven en la PC del negocio (un
 * SQLite local), así que todo (leer, guardar, traer) va a su PC y nunca a la
 * nube ni a la PC del otro negocio.
 */
const POS_VENTAS_ABIERTAS_PATH = /^\/api\/pos\/ventas-abiertas(\/.*)?$/;
/**
 * Ventas cobradas que no llegaron a SgHermes. La copia está en la nube: la
 * lista y lo que deja cada caja lo atiende cualquier nodo, porque hacen falta
 * justo cuando la PC del negocio no responde. Saber cuáles ya entraron y
 * facturarlas sólo lo hace esa PC.
 */
const POS_PENDIENTES_NUBE_PATH = /^\/api\/pos\/ventas-pendientes(\/mias)?$/;
const POS_PENDIENTES_ESTADO_PATH = "/api/pos/ventas-pendientes/estado";
const POS_PENDIENTE_ENVIAR_PATH = /^\/api\/pos\/ventas-pendientes\/[^/]+\/enviar$/;
/**
 * Guardar una factura en SgHermes puede pasar de los 8 s por defecto. Cortar
 * antes dejaba pendiente en la caja una venta que sí se había guardado.
 */
const GUARDAR_VENTA_MS = 30_000;
/** Un nodo con la versión anterior no conoce la ruta: se prueba el siguiente. */
const NO_CONOCE_LA_RUTA = new Set([401, 404, 405]);
/**
 * Reportes del asistente: el archivo vive en el disco del nodo que respondió
 * el chat (Render o una PC). La lectura fija a la PC del negocio devolvía su
 * 404 aunque el archivo estuviera en Render: el Excel nunca se descargaba.
 */
const REPORT_DOWNLOAD_PATH = /^\/api\/reports\/download\/[^/]+$/;
/**
 * Internal header used by the bank client for its single unpinned fallback: the
 * proxy must pick a base distinct from the pinned node that just failed.
 */
const BANK_SKIP_NODE_HEADER = "x-bank-skip-node";

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function proxyRequest(req: NextRequest, path: string): Promise<NextResponse> {
  const url = new URL(req.url);
  const pathAndQuery = `/api/${path}${url.search}`;

  const headers = new Headers();
  const cookieHeader = req.headers.get("cookie");
  const authHeader = req.headers.get("authorization");
  if (authHeader) {
    headers.set("Authorization", authHeader);
  } else if (cookieHeader) {
    const tokenMatch = cookieHeader.match(/(?:^|;\s*)motoshop_token=([^;]*)/);
    if (tokenMatch?.[1]) {
      headers.set("Authorization", `Bearer ${decodeURIComponent(tokenMatch[1])}`);
    }
  }

  // Multi-tenant (M2 fix 2026-06-15): el proxy NO reenviaba X-Tenant al backend.
  // El cliente lo seteaba via lib/api/client.ts pero aca se descartaba al crear
  // un Headers() nuevo. Resultado: el backend nunca veia el tenant y defaulteaba
  // a motoshop, asi MasVital y MotoShop mostraban los mismos datos.
  // Fallback: cookie motoshop_tenant para SSR y edge cases.
  let tenant = req.headers.get("x-tenant");
  if (!tenant && cookieHeader) {
    const tenantMatch = cookieHeader.match(/(?:^|;\s*)motoshop_tenant=([^;]*)/);
    if (tenantMatch?.[1]) {
      tenant = decodeURIComponent(tenantMatch[1]);
    }
  }
  if (tenant) {
    headers.set("X-Tenant", tenant);
  }

  // BUG-FIX 2026-06-18: el proxy no reenviaba Content-Type/Accept del cliente.
  // El backend FastAPI/Pydantic recibia el body sin tipo declarado y lo trataba
  // como string crudo → 422 "Input should be a valid dictionary" en POST/PATCH
  // con JSON body. Fix: copiar headers relevantes del request original.
  const contentType = req.headers.get("content-type");
  if (contentType) {
    headers.set("Content-Type", contentType);
  }
  const accept = req.headers.get("accept");
  if (accept) {
    headers.set("Accept", accept);
  }

  // BUG-FIX 2026-07-11: el proxy no reenviaba Idempotency-Key. Los endpoints de
  // caducidad (POST /api/expiry/receipts y /lots/{id}/adjustments) lo requieren
  // como header (Header(alias="Idempotency-Key")); sin él FastAPI devolvía 422
  // "field required" y la recepción/ajuste fallaba desde el navegador (directo
  // al backend sí funcionaba). Fix: reenviar el header tal cual.
  // El POS manda `X-Idempotency-Key` y el resto del front `Idempotency-Key`:
  // son headers distintos, no cuestión de mayúsculas. Se aceptan los dos.
  const idempotencyKey =
    req.headers.get("idempotency-key") ?? req.headers.get("x-idempotency-key");
  if (idempotencyKey) {
    headers.set("Idempotency-Key", idempotencyKey);
  }

  // Forward conditional request headers for cache validation (304 Not Modified)
  const ifNoneMatch = req.headers.get("if-none-match");
  if (ifNoneMatch) {
    headers.set("If-None-Match", ifNoneMatch);
  }
  const ifModifiedSince = req.headers.get("if-modified-since");
  if (ifModifiedSince) {
    headers.set("If-Modified-Since", ifModifiedSince);
  }

  const init: RequestInit = {
    method: req.method,
    headers,
    signal: req.signal,
  };

  if (req.method !== "GET" && req.method !== "HEAD") {
    init.body = await req.arrayBuffer();
  }

  try {
    const pathname = pathAndQuery.split("?")[0] ?? pathAndQuery;
    const isBankCreate =
      req.method === "POST" && pathname === BANK_VERIFICACIONES_PATH;
    const isBankStamp =
      req.method === "POST" && BANK_VENTA_STAMP_PATH.test(pathname);
    const isErpAnnulment =
      req.method === "POST" && ERP_ANNULMENT_PATH.test(pathname);
    const isTerceroWrite =
      ((req.method === "POST" || req.method === "PATCH") &&
        ERP_TERCERO_WRITE_PATH.test(pathname)) ||
      (req.method === "POST" && pathname === POS_CUSTOMERS_PATH);
    const isBankJobPoll = req.method === "GET" && BANK_JOB_PATH.test(pathname);
    const esDescargaReporte =
      req.method === "GET" && REPORT_DOWNLOAD_PATH.test(pathname);
    const esEnvioPendiente = POS_PENDIENTE_ENVIAR_PATH.test(pathname);
    const esVentaPos =
      req.method === "POST" && (pathname === "/api/pos/sales" || esEnvioPendiente);
    const esPendientesNube = POS_PENDIENTES_NUBE_PATH.test(pathname);
    const esPendientesEstado = pathname === POS_PENDIENTES_ESTADO_PATH;
    const esVentaEnEspera = POS_VENTAS_ABIERTAS_PATH.test(pathname);
    // Nodo del negocio para lecturas (métricas, catálogo, listas) y para
    // crear verificaciones bancarias: Render no automatiza el banco y pagar su
    // 503 previo solo agrega latencia antes de caer al nodo local del tenant.
    const nodoBancoPropio = isBankCreate ? resolveTenantNodeBase(tenant) : null;
    const nodoLectura =
      req.method === "GET" && !isBankJobPoll && !esDescargaReporte
        ? resolveTenantNodeBase(tenant)
        : isBankCreate
          ? null
          : null;
    const pinnedBase = isBankJobPoll
      ? bankNodeBaseForLabel(req.headers.get("x-bank-node"))
      : null;
    const skipBase = isBankJobPoll
      ? bankNodeBaseForLabel(req.headers.get(BANK_SKIP_NODE_HEADER))
      : null;

    let resp: Response;
    let isFallback: boolean;
    let base: string;

    if (pinnedBase) {
      resp = await fetchFromBase(pinnedBase, pathAndQuery, init);
      isFallback = false;
      base = pinnedBase;
    } else if (skipBase) {
      const distinctBase = resolveDistinctFailoverBase(tenant, skipBase);
      if (!distinctBase) {
        // No node other than the failed pin: the client surfaces its original
        // error, so a generic 502 is the honest answer here.
        return NextResponse.json(
          { detail: "API no disponible" },
          { status: 502 },
        );
      }
      resp = await fetchFromBase(distinctBase, pathAndQuery, init);
      isFallback = true;
      base = distinctBase;
    } else if (nodoBancoPropio) {
      // Crear verificación bancaria: NUNCA debe cascadear a Render ni al PC del
      // otro negocio (devolvería `tenant_no_servido`: "Este nodo no atiende este negocio").
      let respuestaNodo: Response | null = null;
      for (let intento = 0; intento < 2; intento++) {
        try {
          respuestaNodo = await fetchFromBase(nodoBancoPropio, pathAndQuery, init);
          if (respuestaNodo.status < 500) break;
        } catch {
          respuestaNodo = null;
        }
        if (intento === 0) {
          await new Promise((listo) => setTimeout(listo, 700));
        }
      }
      if (respuestaNodo === null || respuestaNodo.status >= 500) {
        const nodoEtiqueta = bankNodeLabelForBase(nodoBancoPropio);
        return NextResponse.json(
          {
            detail: {
              error_codigo: "nodo_no_disponible",
              message:
                "La PC de este negocio no responde para verificar en Bancolombia. Reintenta en unos segundos.",
            },
          },
          {
            status: 503,
            headers: nodoEtiqueta ? { "x-bank-node": nodoEtiqueta } : undefined,
          },
        );
      }
      resp = respuestaNodo;
      isFallback = true;
      base = nodoBancoPropio;
    } else if (esPendientesNube) {
      const detailed = await fetchNodesFirst(pathAndQuery, init, {
        tenant,
        esDefinitiva: (r) => !NO_CONOCE_LA_RUTA.has(r.status),
      });
      resp = detailed.response;
      isFallback = detailed.isFallback;
      base = detailed.base;
    } else if (
      isBankStamp ||
      isErpAnnulment ||
      isTerceroWrite ||
      esVentaEnEspera ||
      esPendientesEstado
    ) {
      // Estas escrituras modifican el ERP o su registro enlazado. Deben llegar
      // al nodo propio del tenant: un failover genérico podría guardar o anular
      // el mismo número en la base de datos del otro negocio.
      const nodoPropio = resolveTenantNodeBase(tenant);
      if (!nodoPropio) {
        return NextResponse.json(
          {
            detail: {
              message: "No hay nodo configurado para este negocio",
              code: "tenant_sin_nodo",
              retryable: true,
            },
          },
          { status: 503 },
        );
      }
      try {
        resp = await fetchFromBase(
          nodoPropio,
          pathAndQuery,
          init,
          isErpAnnulment ? 30_000 : 12_000,
        );
      } catch {
        return NextResponse.json(
          {
            detail: {
              message: isErpAnnulment
                ? "La PC de este negocio no responde; no se envió la anulación a otro ERP."
                : isTerceroWrite
                  ? "La PC de este negocio no responde; el tercero no se guardó."
                  : esVentaEnEspera
                    ? "La PC de este negocio no responde; las ventas en espera no se comparten."
                    : esPendientesEstado
                      ? "La PC de este negocio no responde; no se sabe cuáles ventas ya entraron."
                      : "No se pudo guardar la verificación en la PC de este negocio.",
              code: esVentaEnEspera ? "ventas_abiertas_sin_nodo" : "nodo_no_disponible",
              retryable: true,
            },
          },
          { status: 503 },
        );
      }
      isFallback = true;
      base = nodoPropio;
    } else if (esDescargaReporte) {
      const detailed = await fetchReportFromHolder(tenant, pathAndQuery, init);
      resp = detailed.response;
      isFallback = detailed.isFallback;
      base = detailed.base;
    } else if (nodoLectura) {
      // Lecturas: primero el nodo del negocio. El primario (Render) queda como
      // ÚLTIMO recurso, no como primero: estaba caído y cada request pagaba su
      // 503 antes de llegar al nodo.
      try {
        // Dos intentos contra el nodo antes de despertar a Render. Los cortes
        // del túnel duran ~30 s y Cloudflare responde 530 mientras reconecta:
        // un reintento a los 700 ms evita que la nube arranque (y descargue
        // 21 MB) por un parpadeo.
        let respuestaNodo: Response | null = null;
        for (let intento = 0; intento < 2; intento++) {
          try {
            respuestaNodo = await fetchFromBase(nodoLectura, pathAndQuery, init);
            if (respuestaNodo.status < 500 || respuestaNodo.status === 401) break;
          } catch {
            respuestaNodo = null;
          }
          if (intento === 0) {
            await new Promise((listo) => setTimeout(listo, 700));
          }
        }
        // 401 NO es definitivo: si los backends no comparten JWT_SECRET, el
        // token puede ser válido en otro y acá ser rechazado. Se cae al cascade.
        if (
          respuestaNodo !== null &&
          respuestaNodo.status < 500 &&
          respuestaNodo.status !== 401
        ) {
          resp = respuestaNodo;
          isFallback = true;
          base = nodoLectura;
        } else {
          const detailed = await fetchWithFailoverDetailed(pathAndQuery, init);
          resp = detailed.response;
          isFallback = detailed.isFallback;
          base = detailed.base;
        }
      } catch {
        const detailed = await fetchWithFailoverDetailed(pathAndQuery, init);
        resp = detailed.response;
        isFallback = detailed.isFallback;
        base = detailed.base;
      }
    } else if (esVentaPos) {
      // Escritura no idempotente: el cascade por defecto probaba el primario
      // (otra base) y, si el nodo tardaba, el nodo del OTRO tenant. Una venta
      // de MasVital podía terminar en el ERP de MotoShop, o duplicada.
      // Se va derecho al nodo del tenant, con un solo intento.
      const nodoPropio = resolveTenantNodeBase(tenant);
      if (!nodoPropio) {
        return NextResponse.json(
          {
            detail: {
              message: "No hay nodo configurado para este negocio",
              code: "tenant_sin_nodo",
              retryable: true,
            },
          },
          { status: 503 },
        );
      }
      try {
        resp = await fetchFromBase(nodoPropio, pathAndQuery, init, GUARDAR_VENTA_MS);
      } catch {
        // JSON con retryable: el POS encola en vez de descartar la venta.
        return NextResponse.json(
          {
            detail: {
              message: "La PC del negocio no responde",
              code: "nodo_no_disponible",
              retryable: true,
            },
          },
          { status: 503 },
        );
      }
      isFallback = true;
      base = nodoPropio;
    } else {
      const detailed = await fetchWithFailoverDetailed(pathAndQuery, init);
      resp = detailed.response;
      isFallback = detailed.isFallback;
      base = detailed.base;
    }

    const nodeLabel = bankNodeLabelForBase(base);
    const respHeaders: Record<string, string> = {
      "access-control-allow-origin": "*",
      // Report the real answering node: a pinned local node must never claim
      // to be "primary".
      "x-backend-source": nodeLabel ?? (isFallback ? "fallback" : "primary"),
    };

    if (nodeLabel && (isBankCreate || isBankJobPoll)) {
      respHeaders["x-bank-node"] = nodeLabel;
    }

    const contentType = resp.headers.get("content-type");
    if (contentType) {
      respHeaders["content-type"] = contentType;
    } else if (resp.status !== 304 && resp.status !== 204) {
      respHeaders["content-type"] = "application/json";
    }

    const contentDisposition = resp.headers.get("content-disposition");
    if (contentDisposition) {
      respHeaders["content-disposition"] = contentDisposition;
    }

    const etag = resp.headers.get("etag");
    if (etag) {
      respHeaders["etag"] = etag;
    }

    const cacheControl = resp.headers.get("cache-control");
    if (isBankJobPoll || isBankCreate) {
      respHeaders["cache-control"] = "no-store, no-cache, must-revalidate";
      respHeaders["pragma"] = "no-cache";
    } else if (cacheControl) {
      respHeaders["cache-control"] = cacheControl;
    }

    const vary = resp.headers.get("vary");
    if (vary) {
      respHeaders["vary"] = vary;
    }

    if (resp.status === 304) {
      return new NextResponse(null, {
        status: 304,
        statusText: resp.statusText,
        headers: respHeaders,
      });
    }

    // Bank job creation: keep the existing JSON fields and add `nodo` so the
    // browser can pin every later poll to the node that accepted the job.
    if (isBankCreate && resp.status === 202 && nodeLabel) {
      const parsed = await resp
        .clone()
        .json()
        .catch(() => null);
      if (isJsonObject(parsed)) {
        respHeaders["content-type"] = "application/json";
        return new NextResponse(JSON.stringify({ ...parsed, nodo: nodeLabel }), {
          status: resp.status,
          statusText: resp.statusText,
          headers: respHeaders,
        });
      }
    }

    return new NextResponse(resp.body, {
      status: resp.status,
      statusText: resp.statusText,
      headers: respHeaders,
    });
  } catch (err) {
    return NextResponse.json(
      { detail: "API no disponible" },
      { status: 502 },
    );
  }
}

export async function GET(
  req: NextRequest,
  { params }: { params: { path: string[] } },
) {
  return proxyRequest(req, params.path.join("/"));
}

export async function POST(
  req: NextRequest,
  { params }: { params: { path: string[] } },
) {
  return proxyRequest(req, params.path.join("/"));
}

export async function PUT(
  req: NextRequest,
  { params }: { params: { path: string[] } },
) {
  return proxyRequest(req, params.path.join("/"));
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: { path: string[] } },
) {
  return proxyRequest(req, params.path.join("/"));
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: { path: string[] } },
) {
  return proxyRequest(req, params.path.join("/"));
}
