/**
 * server/agents/agente6PedidosAdicionales.js
 *
 * AGENTE 6 — DETECTOR DE COTIZACIÓN ADICIONAL Y FUSIÓN DE CARRITO ACTIVO
 * ──────────────────────────────────────────────────────────────────────
 * Responsabilidad única:
 *  - Detectar cuando un cliente que ya tiene productos cotizados en su sesión (`carritoCotizado`)
 *    pide un repuesto ADICIONAL (ej. "además necesito...", "y tendrás también...", "agrégale...",
 *    o simplemente nombra otra pieza distinta antes de terminar la compra).
 *  - Garantiza que NUNCA se borren los productos que ya tenía cotizados, sumando el nuevo repuesto
 *    como pedido adicional.
 */

const REGEX_INTENCION_ADICIONAL =
  /\b(adem[aá]s|tambien|tambi[eé]n|agrega|agr[eé]gale|sumale|s[uú]male|otro\s+repuesto|otra\s+pieza|aprovecho\s+de|y\s+tienes|y\s+tendr[aá]s|me\s+falta\s+tambien)\b/i;

/**
 * Evalúa si el turno actual corresponde a un pedido adicional sobre una sesión que ya tenía productos cotizados,
 * y fusiona sin duplicar los productos previos con los nuevos encontrados.
 */
export function fusionarPedidoAdicionalEnCarrito({
  textoCliente = '',
  carritoPrevio = [],
  nuevosCandidatos = [],
}) {
  const prev = Array.isArray(carritoPrevio) ? carritoPrevio : [];
  const nuevos = Array.isArray(nuevosCandidatos) ? nuevosCandidatos : [];

  const mencionaAdicionalExplicito = REGEX_INTENCION_ADICIONAL.test(String(textoCliente || ''));
  const esCorreccionOReemplazoExplicito =
    /\b(es\s+solo|solo\s+la|solo\s+el|unicamente|solamente|no\s+el\s+set|no\s+es\s+ese)\b/i.test(
      String(textoCliente || '')
    );
  const teniaCarritoPrevio = prev.length > 0;

  if (!teniaCarritoPrevio || nuevos.length === 0 || esCorreccionOReemplazoExplicito) {
    return {
      esPedidoAdicional: false,
      carritoConsolidado: nuevos.length > 0 ? nuevos.map((c) => ({ ...c, cantidad: c.cantidad || 1 })) : prev,
      itemsPreviosConservados: 0,
      itemsNuevosAgregados: nuevos.length,
    };
  }

  // Extraer la palabra clave principal de la pieza desde el nombre oficial del producto
  // para distinguir si pide OTRA pieza distinta vs si está corrigiendo el modelo/año/variante de la MISMA pieza (ej. SET PIOLA vs PIOLA, o BOMBA EMBRAGUE vs BOMBA FRENO)
  const extraerFamiliaPieza = (item = {}) => {
    const base = String(item.nombre || item.subConsultaResumen || '')
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/^(?:SET|JUEGO|KIT|PAR)\s+(?:DE\s+)?/i, '')
      .split(/\s+PARA\s+/i)[0]
      .trim();
    return base.split(/\s+/).slice(0, 2).join(' ');
  };

  const extraerSustantivoBasePieza = (item = {}) => {
    const fam = extraerFamiliaPieza(item);
    return fam.split(/\s+/)[0] || '';
  };

  const skusPrevios = new Set(prev.map((p) => p.skuPublicoFrp));
  const todosYaEstabanEnCarrito = nuevos.every((n) => skusPrevios.has(n.skuPublicoFrp));
  const prevSonDistintasPiezas = new Set(prev.map((p) => extraerFamiliaPieza(p)).filter(Boolean)).size > 1;

  // Si el cliente tenía múltiples productos DISTINTOS en su carrito (ej. Balatas + Tambor) y vuelve a mencionar uno de los mismos SKUs
  // sin pedir descartar el resto, conservar el carrito completo para no borrarle los demás ítems cotizados.
  // En cambio, si el carrito previo eran múltiples variantes de la MISMA pieza (ej. 4 opciones de piola por modelo de DFM)
  // y ahora se filtró el modelo exacto (1 sola opción), reemplazar por la opción filtrada.
  if (todosYaEstabanEnCarrito && prev.length > 1 && prevSonDistintasPiezas) {
    return {
      esPedidoAdicional: false,
      carritoConsolidado: prev.map((c) => ({ ...c, cantidad: c.cantidad || 1 })),
      itemsPreviosConservados: prev.length,
      itemsNuevosAgregados: 0,
    };
  }

  const familiasPrevias = new Set(prev.map((p) => extraerFamiliaPieza(p)).filter(Boolean));
  const sustantivosPrevios = new Set(prev.map((p) => extraerSustantivoBasePieza(p)).filter(Boolean));
  const sonSkusDistintos = nuevos.some((n) => !skusPrevios.has(n.skuPublicoFrp));
  const sonFamiliasPiezaDistintas = nuevos.some((n) => {
    const fam = extraerFamiliaPieza(n);
    return fam && !familiasPrevias.has(fam);
  });
  const comparteSustantivoBase = nuevos.every((n) => {
    const sust = extraerSustantivoBasePieza(n);
    return sust && sustantivosPrevios.has(sust);
  });

  // Verificar si el cliente está repitiendo/aclarando la misma consulta del turno anterior (ej. "kit bomba de frenos" -> "Bomba de frenos")
  const tokensConsultasPrevias = new Set(
    prev
      .flatMap((p) => String(p.subConsultaResumen || '').toUpperCase().split(/\s+/))
      .filter((t) => t.length >= 4)
  );
  const esRepeticionOAclaracionDeConsultaPrevia =
    tokensConsultasPrevias.size > 0 &&
    nuevos.every((n) => {
      const toksNuevo = String(n.subConsultaResumen || '')
        .toUpperCase()
        .split(/\s+/)
        .filter((t) => t.length >= 4);
      return toksNuevo.length > 0 && toksNuevo.every((t) => tokensConsultasPrevias.has(t));
    });

  // Solo fusionar como pedido adicional si el cliente usó conectores de adición ("además", "también", "agrégale")
  // o si efectivamente está pidiendo una familia/sustantivo de pieza distinta a la que ya tenía en el carrito.
  // Si volvió a buscar la misma pieza o corrigió el subtipo (ej. pidió "Bomba de frenos" tras recibir "Bomba embrague"), reemplaza la pieza anterior.
  if (
    !mencionaAdicionalExplicito &&
    (!sonSkusDistintos ||
      !sonFamiliasPiezaDistintas ||
      comparteSustantivoBase ||
      esRepeticionOAclaracionDeConsultaPrevia)
  ) {
    return {
      esPedidoAdicional: false,
      carritoConsolidado: nuevos.map((c) => ({ ...c, cantidad: c.cantidad || 1 })),
      itemsPreviosConservados: 0,
      itemsNuevosAgregados: nuevos.length,
    };
  }

  const mapaConsolidado = new Map();
  for (const itemPrev of prev) {
    mapaConsolidado.set(itemPrev.skuPublicoFrp, { ...itemPrev, cantidad: itemPrev.cantidad || 1 });
  }
  let agregados = 0;
  for (const itemNuevo of nuevos) {
    if (!mapaConsolidado.has(itemNuevo.skuPublicoFrp)) {
      mapaConsolidado.set(itemNuevo.skuPublicoFrp, { ...itemNuevo, cantidad: 1 });
      agregados++;
    }
  }

  return {
    esPedidoAdicional: agregados > 0,
    carritoConsolidado: Array.from(mapaConsolidado.values()),
    itemsPreviosConservados: prev.length,
    itemsNuevosAgregados: agregados,
  };
}
