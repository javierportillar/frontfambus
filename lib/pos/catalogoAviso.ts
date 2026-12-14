/**
 * Aviso de "el catálogo de productos cambió" (producto creado o editado en
 * Maestros), para que el POS vuelva a bajar su copia del catálogo.
 *
 * Módulo aparte y sin dependencias para que Maestros lo importe sin cargar el
 * POS. Funciona entre pestañas (evento `storage`) y en la misma pestaña.
 */

const CLAVE = "motoshop:pos-catalogo-cambio";

const oyentes = new Set<() => void>();
/** Respaldo en memoria por si el navegador bloquea localStorage. */
let ultimoAvisoEnEstaPestana = 0;

/** Marca el catálogo como desactualizado en todas las pestañas abiertas. */
export function avisarCambioDeCatalogo(): void {
  if (typeof window === "undefined") return;
  ultimoAvisoEnEstaPestana = Date.now();
  try {
    window.localStorage.setItem(CLAVE, String(ultimoAvisoEnEstaPestana));
  } catch {
    // Sin localStorage: al menos se avisa en esta pestaña.
  }
  for (const oyente of oyentes) oyente();
}

/** Momento (ms) del último cambio avisado; 0 si nunca. */
export function ultimoCambioDeCatalogo(): number {
  if (typeof window === "undefined") return 0;
  let deOtraPestana = 0;
  try {
    deOtraPestana = Number(window.localStorage.getItem(CLAVE)) || 0;
  } catch {
    // Sin localStorage sólo cuentan los avisos de esta pestaña.
  }
  return Math.max(deOtraPestana, ultimoAvisoEnEstaPestana);
}

/** Llama a `oyente` cuando otra pestaña o esta avisan un cambio. */
export function escucharCambiosDeCatalogo(oyente: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const alGuardar = (e: StorageEvent): void => {
    if (e.key === CLAVE) oyente();
  };
  oyentes.add(oyente);
  window.addEventListener("storage", alGuardar);
  return () => {
    oyentes.delete(oyente);
    window.removeEventListener("storage", alGuardar);
  };
}

/** Sólo pruebas: olvida los avisos de esta pestaña. */
export function olvidarAvisosParaPruebas(): void {
  ultimoAvisoEnEstaPestana = 0;
}
