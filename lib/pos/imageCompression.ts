/**
 * Compresión opcional en navegador para fotos de comprobantes de transferencia.
 * Reduce fotos de cámara (3-8 MB) a JPEG ligero (~100 KB) sin bloquear en
 * entornos sin Canvas (tests jsdom o navegadores restringidos).
 */

export interface ComprobanteFotoPreparada {
  blob: Blob;
  contentType: string;
  previewUrl: string;
}

const MAX_DIMENSION = 1280;
const JPEG_QUALITY = 0.8;
const IMAGE_DECODE_TIMEOUT_MS = 2000;

function crearPreviewUrl(blob: Blob): string {
  if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    return URL.createObjectURL(blob);
  }
  return "";
}

export async function prepararFotoComprobante(
  file: File,
): Promise<ComprobanteFotoPreparada> {
  const fallbackType =
    file.type && file.type.startsWith("image/") ? file.type : "image/jpeg";

  if (
    typeof document === "undefined" ||
    typeof Image === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return {
      blob: file,
      contentType: fallbackType,
      previewUrl: crearPreviewUrl(file),
    };
  }

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return {
      blob: file,
      contentType: fallbackType,
      previewUrl: crearPreviewUrl(file),
    };
  }

  const tempUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      const timer = setTimeout(() => {
        reject(new Error("Tiempo agotado decodificando imagen"));
      }, IMAGE_DECODE_TIMEOUT_MS);
      el.onload = () => {
        clearTimeout(timer);
        resolve(el);
      };
      el.onerror = () => {
        clearTimeout(timer);
        reject(new Error("No se pudo leer la imagen"));
      };
      el.src = tempUrl;
    });

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) {
      return {
        blob: file,
        contentType: fallbackType,
        previewUrl: crearPreviewUrl(file),
      };
    }

    const scale = Math.min(1, MAX_DIMENSION / Math.max(width, height));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    canvas.width = targetW;
    canvas.height = targetH;
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const compressed = await new Promise<Blob | null>((resolve) => {
      if (typeof canvas.toBlob !== "function") {
        resolve(null);
        return;
      }
      canvas.toBlob((out) => resolve(out), "image/jpeg", JPEG_QUALITY);
    });

    const finalBlob = compressed && compressed.size > 0 ? compressed : file;
    const finalType =
      compressed && compressed.size > 0 ? "image/jpeg" : fallbackType;
    return {
      blob: finalBlob,
      contentType: finalType,
      previewUrl: crearPreviewUrl(finalBlob),
    };
  } catch {
    return {
      blob: file,
      contentType: fallbackType,
      previewUrl: crearPreviewUrl(file),
    };
  } finally {
    if (typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(tempUrl);
    }
  }
}
