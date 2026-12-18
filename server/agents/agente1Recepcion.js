/**
 * server/agents/agente1Recepcion.js
 *
 * AGENTE 1 — MOTOR DE INTENCIÓN CONTEXTUAL (NLU), RECEPCIÓN Y DIAGNÓSTICO AUTOMOTRIZ
 * ──────────────────────────────────────────────────────────────────────────────────
 * Responsabilidades:
 *  1. Entender la INTENCIÓN REAL del cliente en el contexto de la conversación activa:
 *     - ¿Está pidiendo cotizar un repuesto nuevo?
 *     - ¿Está haciendo una pregunta puntual de Sí/No sobre el producto que YA tiene cotizado en pantalla
 *       (ej. "¿Es el par completo?", "¿Tienes más fotos?", "¿Viene con goma?", "Es para mi Changan S100 1.0")?
 *     - ¿Está indicando cómo quiere recibir su compra (ej. "Quiero para envío a región", "Vallenar", "Para retiro")?
 *     - ¿Ya compró y pide postventa/número de envío o cambiar dirección de despacho?
 *     - ¿Hace una pregunta corta de tienda (ej. "¿Es la única sucursal?") o pide hablar con un asistente humano?
 *  2. Limpiar los nombres largos del ERP (que listan 10 marcas compatibles) para mostrar solo el nombre de la pieza
 *     enfocado en el vehículo del cliente.
 */

import { obtenerContextoHoraChile } from '../services/lunaConversacional.js';
import {
  cotizarDespachoAnticipado,
  calcularPromesaRetiroYDespacho,
  TABLA_MAP_TRASLADO_OFICIAL,
  calcularDiasHabilesTrasladoBodegaCentro,
  esItemSoloBodegaCentroTraslado,
} from '../services/logisticaTarifarioService.js';
import { esItemStockPropioOlivares224, esItemSoluparts } from './agente2BuscadorErp.js';

const REGEX_URGENCIA_INMEDIATA =
  /\b(urgente|para\s+hoy|hoy\s+mismo|ahora\s+ya|lo\s+necesito\s+ya|auto\s+en\s+(?:el\s+)?taller|en\s+pana|varado|desarmado|retirar\s+ahora|inmediato|apuro|rapido|r[aá]pido)\b/i;

const REGEX_PUEDE_ESPERAR =
  /\b(puedo\s+esperar|no\s+es\s+urgente|para\s+la\s+semana|cotizando|sin\s+apuro|ma[ñn]ana|encargo)\b/i;

const COMUNAS_Y_CIUDADES_CLAVE = [
  'la florida', 'puente alto', 'macul', 'peñalolen', 'penalolen', 'la granja', 'san joaquin',
  'ñuñoa', 'nunoa', 'providencia', 'santiago', 'santiago centro', 'san miguel', 'la cisterna',
  'la reina', 'las condes', 'vitacura', 'lo barnechea', 'maipu', 'maipú', 'pudahuel',
  'estacion central', 'cerrillos', 'quilicura', 'huechuraba', 'recoleta', 'independencia',
  'conchali', 'renca', 'san bernardo', 'el bosque', 'lo espejo', 'colina', 'chicureo', 'lampa',
  'peñaflor', 'penaflor', 'talagante', 'buin', 'paine', 'melipilla',
  'valparaiso', 'viña del mar', 'vina del mar', 'quilpue', 'villa alemana', 'quillota', 'san antonio', 'los andes', 'san felipe',
  'rancagua', 'machali', 'san fernando', 'santa cruz', 'rengo',
  'talca', 'curico', 'linares', 'constitucion', 'cauquenes',
  'la serena', 'coquimbo', 'ovalle', 'illapel', 'vicuña',
  'copiapo', 'vallenar', 'chañaral', 'caldera',
  'antofagasta', 'calama', 'tocopilla', 'mejillones',
  'iquique', 'alto hospicio', 'arica',
  'concepcion', 'talcahuano', 'chillan', 'los angeles', 'coronel', 'san pedro de la paz', 'tome', 'lebu',
  'temuco', 'villarrica', 'pucon', 'angol', 'victoria',
  'valdivia', 'la union', 'rio bueno',
  'osorno', 'puerto montt', 'puerto varas', 'castro', 'ancud', 'chiloe',
  'coyhaique', 'puerto aysen', 'punta arenas', 'puerto natales',
];

/**
 * Limpia el título crudo del catálogo ERP eliminando la lista interminable de otros vehículos compatibles
 * (ej. "RODAMIENTO CAZOLETA DELANTERA POR PAR para BYD F0 / JAC J2 / ... / CHERY ARRIZO 3 / CHANGAN CS15")
 * para dejar únicamente el nombre limpio de la pieza: "RODAMIENTO CAZOLETA DELANTERA POR PAR".
 */
export function formatearNombreProductoParaVehiculoCliente(nombreCrudo = '', opciones = {}) {
  const raw = String(nombreCrudo || '').trim();
  if (!raw) return 'Repuesto Automotriz';
  const partesPara = raw.split(/\s+para\s+/i);
  const basePieza = partesPara[0].replace(/\s+/g, ' ').trim();
  if (!opciones?.incluirAplicacionMarca || partesPara.length < 2) {
    if (partesPara.length >= 2) {
      const restoSinPromos = partesPara
        .slice(1)
        .join(' ')
        .replace(/\((?:OFERTA|BODEGAZO|LIQUIDACION)[^)]*\)/gi, '')
        .toUpperCase();
      const tieneOld = /\bOLD\b/.test(restoSinPromos);
      const tieneNew = /\bNEW\b/.test(restoSinPromos);
      if (tieneOld && !tieneNew && !/\bOLD\b/i.test(basePieza)) {
        return `${basePieza} (Generación OLD)`;
      }
      if (tieneNew && !tieneOld && !/\bNEW\b/i.test(basePieza)) {
        return `${basePieza} (Generación NEW)`;
      }
    }
    return basePieza || raw;
  }
  const restoAplicacion = partesPara.slice(1).join(' / ').replace(/\s+/g, ' ').trim();
  const marcaBuscada = String(opciones.incluirAplicacionMarca || '').toUpperCase().trim();
  if (marcaBuscada && marcaBuscada !== 'MULTIMARCA') {
    const bloques = restoAplicacion
      .split(/\s*\/\s*/)
      .map((b) => b.trim())
      .filter(Boolean);
    const bloquesMarca = bloques.filter((b) =>
      new RegExp(`\\b${marcaBuscada}\\b`, 'i').test(b)
    );
    if (bloquesMarca.length > 0) {
      return `${basePieza} — Para ${bloquesMarca.join(' / ')}`;
    }
  }
  return `${basePieza} — Para ${restoAplicacion}`;
}

/**
 * Extrae urgencia y comuna/ciudad desde el mensaje del cliente o historial de sesión.
 */
export function perfilarNecesidadYComunaCliente({ textoCliente = '', sesion = {} }) {
  const lower = String(textoCliente || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  let urgencia = sesion.urgenciaCliente || 'normal';
  if (REGEX_URGENCIA_INMEDIATA.test(lower)) {
    urgencia = 'inmediata_hoy';
  } else if (REGEX_PUEDE_ESPERAR.test(lower)) {
    urgencia = 'flexible';
  }

  let comunaDetectada = sesion.comunaCliente || null;
  for (const c of COMUNAS_Y_CIUDADES_CLAVE) {
    const cNorm = c.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const rx = new RegExp(`\\b${cNorm}\\b`, 'i');
    if (rx.test(lower)) {
      const cot = cotizarDespachoAnticipado({ direccionOComuna: c });
      comunaDetectada = cot?.comunaDetectada || c.toUpperCase();
      break;
    }
  }

  return {
    urgencia,
    comunaCliente: comunaDetectada,
    horaChile: obtenerContextoHoraChile(),
  };
}

/**
 * Responde de forma directa, breve (2-3 líneas) y contextual cuando el cliente hace una pregunta
 * sobre el producto que YA tiene cotizado en `carritoCotizado` (ej. "¿Es el par completo?", "¿Tienes más fotos?",
 * "¿Es original?", "Es para mi changan s100 año 2012 1.0").
 */
export function construirRespuestaPreguntaSobreProductoCotizado({
  textoCliente = '',
  carritoCotizado = [],
  vehiculo = null,
  consultaCambioAnio = null,
  lecturaImagenIa = '',
  vehiculoExtraidoFoto = null,
  ultimaIngestaOrigenAiloo = null,
  ultimaSincronizacionCatalogo = null,
  ahoraMs = Date.now(),
  mapTraslado = TABLA_MAP_TRASLADO_OFICIAL,
}) {
  const limpio = String(textoCliente || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const vehStr = [vehiculo?.marca, vehiculo?.modelo, vehiculo?.anio, vehiculo?.motor]
    .filter(Boolean)
    .join(' ');

  const item = carritoCotizado[carritoCotizado.length - 1] || carritoCotizado[0];
  if (!item) {
    return `Cuéntame qué repuesto necesitas revisar para tu **${vehStr || 'vehículo'}** y lo vemos de inmediato.`;
  }

  const nombreFull = String(item.nombre || '').toUpperCase();
  const nombreCorto = formatearNombreProductoParaVehiculoCliente(item.nombre);
  const precioIva = Number(item.precioVentaConIva || 0).toLocaleString('es-CL');

  // 0.A Si el cliente acaba de enviar la foto del Padrón de su vehículo teniendo este repuesto cotizado en pantalla:
  if (vehiculoExtraidoFoto) {
    const detallePadron = [
      vehiculoExtraidoFoto.patente || vehiculo?.patente
        ? `Patente **${vehiculoExtraidoFoto.patente || vehiculo?.patente}**`
        : '',
      vehiculoExtraidoFoto.motor || vehiculo?.motor
        ? `Motor **${vehiculoExtraidoFoto.motor || vehiculo?.motor}**`
        : '',
      vehiculoExtraidoFoto.vin || vehiculo?.vin
        ? `Chasis/VIN **${vehiculoExtraidoFoto.vin || vehiculo?.vin}**`
        : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const autoPadron = [
      vehiculoExtraidoFoto.marca || vehiculo?.marca,
      vehiculoExtraidoFoto.modelo || vehiculo?.modelo,
      vehiculoExtraidoFoto.anio || vehiculo?.anio
        ? `(${vehiculoExtraidoFoto.anio || vehiculo?.anio})`
        : '',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      `📋 **¡Escaneé el padrón de tu vehículo!** Identifiqué tu **${autoPadron}**${
        detallePadron ? ` · ${detallePadron}` : ''
      }.\n` +
      `✅ Te confirmo que **${nombreCorto}** (\`${item.skuPublicoFrp}\` — **$${precioIva} IVA inc.**) que tenemos en pantalla es compatible con tu **${autoPadron}**.\n` +
      `👉 Puedes reservar tu unidad y comprar directo aquí: ${item.urlProductoWoo}`
    );
  }

  // 0.A2 Si el cliente envió una fotografía de la pieza / muestra física teniendo este repuesto cotizado en pantalla:
  if (lecturaImagenIa && !textoCliente.trim()) {
    return (
      `📸 **Revisé la fotografía que me enviaste (${lecturaImagenIa})** para tu **${vehStr || 'vehículo'}**.\n` +
      `En sistema tenemos cotizado **${nombreCorto}** (\`${item.skuPublicoFrp}\` — **$${precioIva} IVA inc.**).\n` +
      `👉 Puedes ver la foto de estudio y comprarlo directo en la ficha aquí: ${item.urlProductoWoo} (o dime si necesitas que validemos alguna medida específica de tu muestra con bodega).`
    );
  }

  // 0. ¿El cliente reclama por qué se le envió o repitió un repuesto o aclara que pedía otra posición (delantero vs trasero)?
  if (
    /\b(por\s+que\s+me\s+(?:volviste|mandaste|mandas|envias|enviaste)|ya\s+me\s+(?:mandaste|mostraste|cotizaste)|ese\s+es\s+(?:el\s+)?(?:trasero|delantero)|te\s+pedi\s+(?:el\s+)?(?:delantero|trasero)|no\s+es\s+ese)\b/.test(
      limpio
    )
  ) {
    return (
      `¡Toda la razón, disculpa la confusión! 🙏 Dejamos descartada esa referencia anterior.\n` +
      `Cuéntame exactamente qué pieza o lado necesitas ver ahora para tu **${vehStr || 'vehículo'}** y lo revisamos de inmediato.`
    );
  }

  // 0.B ¿El cliente cambió el año del auto (ej. de 2015 a 2017) o pregunta si el del 2015 es compatible con el 2017?
  const aniosMsg = Array.from(
    new Set((limpio.match(/\b(199\d|20[0-2]\d)\b/g) || []).map((a) => Number(a)))
  );
  if (consultaCambioAnio?.preguntaCompatibilidadEntreAnios || aniosMsg.length >= 2) {
    const anioNuevo =
      consultaCambioAnio?.anioObjetivo || aniosMsg[aniosMsg.length - 1] || vehiculo?.anio;
    const anioPrev =
      consultaCambioAnio?.anioPrevio || (aniosMsg.length >= 2 ? aniosMsg[0] : null);
    const vehBase = [vehiculo?.marca, vehiculo?.modelo].filter(Boolean).join(' ') || 'tu vehículo';

    const desde = Number(item.anioDesde || 0) || null;
    const hasta = Number(item.anioHasta || 0) || null;
    const rangoConfirmadoEnCatalogo =
      desde && hasta && anioNuevo >= desde && anioNuevo <= hasta;

    if (rangoConfirmadoEnCatalogo) {
      return (
        `¡Sí, confirmado! ✅ En catálogo el **${nombreCorto}** (\`${item.skuPublicoFrp}\` — **$${precioIva} IVA inc.**) cubre el rango **${desde} al ${hasta}**, por lo que aplica igual para tu **${vehBase} ${anioNuevo}**.\n` +
        `👉 Puedes comprarlo directo aquí: ${item.urlProductoWoo}`
      );
    }

    return (
      `⚠️ **Importante sobre el año ${anioNuevo}${anioPrev && anioPrev !== anioNuevo ? ` vs ${anioPrev}` : ''}:** El código **${nombreCorto}** (\`${item.skuPublicoFrp}\`) no tiene confirmado en catálogo que sea exactamente igual para el año **${anioNuevo}** (entre ${anioPrev || 'un año'} y ${anioNuevo} puede variar el largo, soporte o conector).\n` +
      `Para no venderte una pieza que no te sirva, envíame la **patente o VIN** de tu **${vehBase} ${anioNuevo}** (o la medida de tu muestra) y lo validamos al tiro con mostrador técnico.`
    );
  }

  // 1. ¿Pregunta por el stock / disponibilidad / cuántas unidades quedan?
  if (
    /\b(stock|disponible|disponibilidad|cuantos?\s+quedan|cuantas?\s+quedan|unidades\s+disponibles|hay\s+en\s+santiago|tienen\s+en\s+santiago)\b/.test(
      limpio
    )
  ) {
    const stockReal = Math.max(1, Number(item.stock || 1));
    const txtStock =
      stockReal === 1
        ? '1 unidad disponible (¡última unidad!)'
        : `${stockReal} unidades disponibles`;
    const skuUpper = String(item.skuPublicoFrp || item.codigo || '').toUpperCase();
    const origenLower = String(item.origen || item.origenDatos || '').toLowerCase();
    const esBodegaPropiaOLocal =
      !skuUpper.startsWith('FRP-SOL-') &&
      item.nodoAilooId !== 'soluparts' &&
      (skuUpper.startsWith('FRP-LOC-') ||
        skuUpper.startsWith('FRP-OWN-') ||
        skuUpper.startsWith('FRP-OLI-') ||
        skuUpper.startsWith('FRP-PRO-') ||
        origenLower === 'stock_propio' ||
        origenLower === 'portal_proveedor_local' ||
        origenLower === 'bodega_local');
    const nombreNormBat = String(item.nombre || '')
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    const categoriaNormBat = String(item.categoria || '')
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    const esBateriaItem =
      /\bBATERIAS?\b/.test(nombreNormBat) ||
      /\bBATERIAS?\b/.test(categoriaNormBat) ||
      /\bBAT-\d+/i.test(skuUpper);
    const esSoloTrasladoCentro = !esBateriaItem && esItemSoloBodegaCentroTraslado(item);
    const diasTrasladoItem = esSoloTrasladoCentro
      ? Number(item.diasHabilesTrasladoRetiro) ||
        calcularDiasHabilesTrasladoBodegaCentro(mapTraslado)
      : null;
    const sufijoEntregaStock = esBateriaItem
      ? '(exclusivo para retiro en Enrique Olivares 224, La Florida)'
      : esSoloTrasladoCentro && Number.isFinite(diasTrasladoItem) && diasTrasladoItem > 0
        ? `(el retiro en nuestra sucursal de La Florida, Enrique Olivares 224, toma aproximadamente ${diasTrasladoItem} ${diasTrasladoItem === 1 ? 'día hábil' : 'días hábiles'} desde tu compra, o si eliges despacho a domicilio, el repuesto llega a Santiago en aproximadamente ${diasTrasladoItem} ${diasTrasladoItem === 1 ? 'día hábil' : 'días hábiles'} desde tu compra y luego se despacha)`
        : '(retiro en Enrique Olivares 224, La Florida o despacho)';
    if (
      esBodegaPropiaOLocal &&
      !item.ultimaIngestaAiloo &&
      !item.ultimaSincronizacionCatalogo &&
      !item.ultimaIngestaOrigenAiloo
    ) {
      return (
        `📦 **¡Sí, tenemos stock disponible (bodega propia)!** Quedan **${txtStock}** de **${nombreCorto}** (\`${item.skuPublicoFrp}\` — **$${precioIva} IVA inc.**) para tu **${
          vehStr || 'vehículo'
        }** ${sufijoEntregaStock}.\n` +
        `👉 Te recomiendo comprarlo ahora directo en el link para asegurar tu unidad antes de que se agote: ${item.urlProductoWoo}`
      );
    }
    const tsOrigenIso =
      ultimaIngestaOrigenAiloo !== undefined && ultimaIngestaOrigenAiloo !== null
        ? ultimaIngestaOrigenAiloo
        : item.ultimaIngestaOrigenAiloo || null;
    const tsCopiaIso =
      ultimaSincronizacionCatalogo ||
      item.ultimaSincronizacionCatalogo ||
      item.ultimaIngestaAiloo ||
      item.updatedAt ||
      item.actualizadoEn ||
      null;
    const tieneOrigen = Boolean(tsOrigenIso && Number.isFinite(new Date(tsOrigenIso).getTime()));
    const tsRef = tieneOrigen ? tsOrigenIso : tsCopiaIso;
    const tsMs = tsRef ? new Date(tsRef).getTime() : NaN;
    if (Number.isFinite(tsMs) && tsMs > 0) {
      const diffMs = Math.max(0, ahoraMs - tsMs);
      const min = Math.max(1, Math.round(diffMs / 60000));
      const hrs = Math.max(1, Math.round(diffMs / 3600000));
      const txtEdad = min < 60 ? `${min} min` : `${hrs} h`;
      if (tieneOrigen && diffMs <= 3 * 3600000) {
        return (
          `📦 **¡Sí, tenemos stock disponible (actualizado hace ${txtEdad})!** Quedan **${txtStock}** de **${nombreCorto}** (\`${item.skuPublicoFrp}\` — **$${precioIva} IVA inc.**) para tu **${
            vehStr || 'vehículo'
          }** ${sufijoEntregaStock}.\n` +
          `👉 Te recomiendo comprarlo ahora directo en el link para asegurar tu unidad antes de que se agote: ${item.urlProductoWoo}`
        );
      }
      if (diffMs <= 12 * 3600000) {
        return (
          `📦 **Stock disponible — stock según última actualización (hace ${txtEdad}), te lo confirmamos al retirar:** figuran **${txtStock}** de **${nombreCorto}** (\`${item.skuPublicoFrp}\` — **$${precioIva} IVA inc.**) para tu **${
            vehStr || 'vehículo'
          }** ${sufijoEntregaStock}.\n` +
          `👉 Puedes revisarlo y reservarlo en el link: ${item.urlProductoWoo}`
        );
      }
      return (
        `📦 En nuestra última sincronización (**hace ${hrs} h**) figuraban **${txtStock}** de **${nombreCorto}** (\`${item.skuPublicoFrp}\` — **$${precioIva} IVA inc.**) para tu **${
          vehStr || 'vehículo'
        }**, pero como tiene más de 12 horas, **¿te parece si lo confirmamos con nuestro equipo antes de tu compra o retiro?**`
      );
    }
    return (
      `📦 En catálogo figuran **${txtStock}** de **${nombreCorto}** (\`${item.skuPublicoFrp}\` — **$${precioIva} IVA inc.**) para tu **${
        vehStr || 'vehículo'
      }** (sujeto a confirmación de stock con nuestro equipo). ¿Te parece si confirmamos disponibilidad física con nuestro equipo?`
    );
  }

  // 1.B ¿Pregunta explícitamente si el producto cotizado viene el par / juego o es individual?
  if (
    /\b(es\s+(?:el\s+|por\s+)?par|viene\s+(?:el\s+|por\s+)?par|son\s+los\s+dos|vienen?\s+los\s+dos|viene\s+completo|viene\s+con|es\s+por\s+unidad|es\s+individual|precio\s+por\s+par|precio\s+por\s+unidad)\b/.test(
      limpio
    )
  ) {
    const esPorPar = /\b(POR\s+PAR|PAR\b|JUEGO|SET|2\s+UN|KIT)\b/i.test(nombreFull);
    const esSoloRodamiento =
      /\bRODAMIENTO\s+CAZOLETA\b/i.test(nombreFull) && !/\bCAZOLETA\s+COMPLETA\b/i.test(nombreFull);

    if (esSoloRodamiento) {
      return (
        `Sí, el valor de **$${precioIva} IVA inc.** incluye el **par (2 unidades, ambos lados)**, pero ojo: este código (\`${item.skuPublicoFrp}\`) corresponde a los **rodamientos de cazoleta delantera**, no a la cazoleta de goma/metal completa.\n` +
        `¿Buscabas los rodamientos o necesitas que te busquemos la **cazoleta delantera completa** para tu **${vehStr || 'vehículo'}**?`
      );
    }

    if (esPorPar) {
      return (
        `Sí 👍 El valor de **$${precioIva} IVA inc.** (\`${item.skuPublicoFrp}\`) corresponde al **par / conjunto indicado en la publicación** (${nombreCorto}).\n` +
        `👉 Puedes comprarlo directo aquí (en la página eliges tu despacho o retiro en tienda): ${item.urlProductoWoo}`
      );
    }

    return (
      `Este código (\`${item.skuPublicoFrp}\` — **${nombreCorto}** a **$${precioIva} IVA inc.**) se vende **por unidad individual**.\n` +
      `👉 Puedes revisarlo y elegir la cantidad directo en tienda aquí: ${item.urlProductoWoo}`
    );
  }

  // 2. ¿Pide más fotos o imágenes del producto?
  if (/\b(foto|fotos|imagen|imagenes|verlo|mostrar|muestra)\b/.test(limpio)) {
    return (
      `📸 La fotografía oficial de **${nombreCorto}** (\`${item.skuPublicoFrp}\`) la puedes ver directamente en la ficha del producto aquí:\n` +
      `👉 ${item.urlProductoWoo}\n` +
      `Si necesitas verificar algún detalle o medida específica de la pieza física en bodega antes de comprar, dime cuál y lo consultamos al tiro.`
    );
  }

  // 3. ¿Pregunta por marca / origen / calidad?
  if (/\b(marca|origen|chino|coreano|japones|original|alternativo|oem|calidad|procedencia)\b/.test(limpio)) {
    return (
      `El **${nombreCorto}** (\`${item.skuPublicoFrp}\` — **$${precioIva} IVA inc.**) es marca **${
        item.fabricante || 'OEM / Alternativo certificado'
      }** compatible con tu **${vehStr || 'vehículo'}** y cuenta con 3 meses de garantía.\n` +
      `👉 Comprar directo en tienda: ${item.urlProductoWoo}`
    );
  }

  // 3.B ¿Pregunta si hay algún descuento, rebaja, oferta o último precio?
  if (
    /\b(descuento|descuentos|rebaja|ultimo\s+precio|precio\s+final|mas\s+barato|alguna\s+atencion|atencion|oferta|promocion)\b/.test(
      limpio
    )
  ) {
    return (
      `Los precios publicados ya son los finales.\n` +
      `👉 Puedes comprarlo directo aquí: ${item.urlProductoWoo}`
    );
  }

  // 4. ¿Está preguntando explícitamente si el repuesto cotizado le sirve/calza a su versión/transmisión?
  const esRechazoOCorreccion = /\b(pero\s+busco|pero\s+necesito|no\s+los|no\s+el|no\s+la|no\s+es)\b/.test(limpio);
  const marcaLower = String(vehiculo?.marca || '').toLowerCase();
  const repiteMarcaVehiculo = Boolean(marcaLower && marcaLower !== 'multimarca' && limpio.includes(marcaLower));
  if (
    !esRechazoOCorreccion &&
    (repiteMarcaVehiculo ||
      /\b(sirve|le\s+hace|calza|compatible|aplica|es\s+para\s+mi|el\s+mio\s+es|mt|at|mecanico|automatico|turin|sedan|hatchback|hb|sport|cross|max|pro|plus|luxury)\b/.test(
        limpio
      ))
  ) {
    const matchSubversion = limpio.match(
      /\b(turin|sedan|hatchback|hb|sport|cross|max|pro|plus|luxury)\b/i
    );
    if (matchSubversion) {
      const subVerUpper = matchSubversion[1].toUpperCase();
      const modelosStr = JSON.stringify(item.modelosCompatibles || '').toUpperCase();
      if (!nombreFull.includes(subVerUpper) && !modelosStr.includes(subVerUpper)) {
        return (
          `⚠️ En catálogo el **${nombreCorto}** (\`${item.skuPublicoFrp}\` — **$${precioIva} IVA inc.**) figura para **${
            vehStr || 'el modelo estándar'
          }** y no especifica explícitamente la versión **${subVerUpper}** en la ficha (entre versiones puede variar la medida o soporte).\n` +
          `Para confirmarte 100% que le sirva a tu **${vehStr} ${subVerUpper}**, envíame la **patente o VIN** (o la medida de tu muestra) y lo validamos de inmediato.`
        );
      }
    }

    return (
      `¡Sí, confirmado! ✅ El **${nombreCorto}** (\`${item.skuPublicoFrp}\` — **$${precioIva} IVA inc.**) es compatible con tu **${
        vehStr || 'vehículo'
      }**.\n` +
      `👉 Puedes comprarlo directo aquí (en la web eliges despacho o retiro y el sistema me avisa automáticamente al pagar): ${item.urlProductoWoo}`
    );
  }

  // 4.B ¿El cliente responde "No ninguna", "Ninguna duda", "Todo claro", "Gracias", "Ok" o un emoji de confirmación (👍) a nuestra pregunta "¿Tienes alguna duda sobre el repuesto?"?
  if (
    /^[👍👌✅🙌🤝🙏👏💪]+$/u.test(String(textoCliente || '').trim()) ||
    /^(?:no\s*,?\s*ninguna(?:\s+duda|\s+consulta)?|ninguna(?:\s+duda|\s+consulta)?|todo\s+claro|esta\s+claro|no\s*,?\s*todo\s+bien|no\s*,?\s*gracias|nada\s+mas|gracias|muchas\s+gracias|mil\s+gracias|ok\s+gracias|ya\s+gracias|vale\s+gracias|ok|oka|okey|vale|bueno|perfecto)\b[!.?]*$/i.test(
      limpio.trim()
    )
  ) {
    return (
      `¡Con mucho gusto! 👍 Queda tu link directo arriba (**${item.urlProductoWoo}**) por si decides reservarlo, o me avisas por aquí si necesitas calcular el envío a tu comuna.`
    );
  }

  // 5. Si el cliente escribió otra frase o consulta general mientras tenía este ítem en pantalla,
  //    NO repetir como robot "¡Sí, confirmado! ✅ El ... es compatible": mostrar todos los ítems activos del carrito y preguntarle en qué ayudarle.
  const resumenItemsCarrito =
    carritoCotizado.length > 1
      ? carritoCotizado
          .map(
            (c) =>
              `**${formatearNombreProductoParaVehiculoCliente(c.nombre)}** (\`${c.skuPublicoFrp}\` — **$${Number(
                c.precioVentaConIva || 0
              ).toLocaleString('es-CL')} IVA inc.**)`
          )
          .join(' y ')
      : `**${nombreCorto}** (\`${item.skuPublicoFrp}\` — **$${precioIva} IVA inc.**)`;

  return (
    `Tengo en pantalla tu cotización de ${resumenItemsCarrito}${
      vehStr ? ` para **${vehStr}**` : ''
    }.\n` +
    `¿Tienes alguna consulta sobre ${carritoCotizado.length > 1 ? 'estos repuestos' : 'este repuesto'} (o necesitas calcular el envío a tu comuna) o prefieres cotizar otra pieza?`
  );
}

/**
 * Genera respuestas cortas y enfocadas cuando el cliente solo saluda o falta vehículo/repuesto.
 */
export function construirRespuestaAgente1Recepcion({
  intencion,
  vehiculo,
  repuestoDetectado,
  carritoCotizado = [],
  textoCliente = '',
  minutosInactivo = 0,
  lecturaImagenIa = '',
  mapTraslado = TABLA_MAP_TRASLADO_OFICIAL,
}) {
  if (intencion === 'SALUDO_RETOMA_CON_COTIZACION_PREVIA') {
    const vehTxt = [vehiculo?.marca, vehiculo?.modelo, vehiculo?.anio]
      .filter((x) => x && x !== 'MULTIMARCA')
      .join(' ');
    const saludoRetoma =
      minutosInactivo >= 15
        ? '¡Hola, qué bueno tenerte de vuelta! 👋'
        : '¡Hola de nuevo! 👋';

    if (carritoCotizado.length > 0) {
      const nombresProductos = Array.from(
        new Set(
          carritoCotizado
            .map((it) => formatearNombreProductoParaVehiculoCliente(it.nombre))
            .filter(Boolean)
        )
      );
      const listaProdTxt =
        nombresProductos.length === 1
          ? `el **${nombresProductos[0]}**`
          : `los repuestos que vimos (**${nombresProductos.slice(0, 3).join(' / ')}**)`;
      const sufijoAuto = vehTxt ? ` para tu **${vehTxt}**` : '';

      return `${saludoRetoma} ¿Aún sigues interesado en ${listaProdTxt}${sufijoAuto} que cotizamos, o prefieres que veamos algún repuesto o vehículo nuevo?`;
    }

    if (vehTxt) {
      return `${saludoRetoma} ¿Seguimos viendo repuestos para tu **${vehTxt}** o buscas algo para otro vehículo?`;
    }

    return `${saludoRetoma} Cuéntame, ¿qué repuesto buscas hoy y para qué vehículo?`;
  }

  if (intencion === 'PREGUNTA_SOBRE_PRODUCTO_COTIZADO' && carritoCotizado.length > 0) {
    return construirRespuestaPreguntaSobreProductoCotizado({
      textoCliente,
      carritoCotizado,
      vehiculo,
    });
  }

  if (intencion === 'PIDIO_ENVIO_SIN_COMUNA') {
    const item = carritoCotizado[carritoCotizado.length - 1];
    const refProd = item
      ? `tu **${formatearNombreProductoParaVehiculoCliente(item.nombre)}** (\`${item.skuPublicoFrp}\`)`
      : 'tu repuesto';
    const promEnvSinComuna = calcularPromesaRetiroYDespacho({
      itemsCarrito: carritoCotizado,
      mapTraslado,
    });
    const tieneTrasladoCentro =
      promEnvSinComuna.tipoOrigenConsolidado === 'bodega_centro_traslado' ||
      promEnvSinComuna.tipoOrigenConsolidado === 'mixto_santiago_y_traslado';
    if (tieneTrasladoCentro) {
      return (
        `¡Claro que sí! 🚚 Despachamos a todo Santiago y regiones con estos **valores referenciales de envío**:\n` +
        `• **Santiago (RM):** entre **$3.990 y $6.990 IVA inc.** referencial.\n` +
        `• **Zona Centro (V, VI, VII y IV Región):** alrededor de **$4.990 a $7.990 IVA inc.** referencial.\n` +
        `• **Zona Sur y Norte:** alrededor de **$5.990 a $10.490 IVA inc.** referencial.\n` +
        `• **Plazo de despacho:** ${promEnvSinComuna.promesaDespachoSantiagoDetallada}\n` +
        `¿A qué **comuna o ciudad** necesitas el envío de ${refProd} para darte el valor referencial de tu localidad?`
      );
    }
    return (
      `¡Claro que sí! 🚚 Despachamos a todo Santiago y regiones con estos **valores referenciales de envío**:\n` +
      `• **Santiago (RM):** entre **$3.990 y $6.990 IVA inc.** referencial (24 a 48 hrs).\n` +
      `• **Zona Centro (V, VI, VII y IV Región):** alrededor de **$4.990 a $7.990 IVA inc.** referencial (24 a 48 hrs hábiles).\n` +
      `• **Zona Sur y Norte:** alrededor de **$5.990 a $10.490 IVA inc.** referencial (vía Starken / Blue Express).\n` +
      `¿A qué **comuna o ciudad** necesitas el envío de ${refProd} para darte el valor referencial de tu localidad?`
    );
  }

  if (intencion === 'MODIFICAR_DIRECCION_ENVIO') {
    return (
      `📦 ¡Por supuesto! Para actualizar o corregir tu **dirección de envío**, escríbeme aquí mismo:\n` +
      `1️⃣ La **nueva dirección completa y comuna/ciudad**.\n` +
      `2️⃣ Tu **RUT o número de pedido web** (si ya realizaste la compra en facilrepuestos.cl).\n` +
      `Con eso dejamos actualizado tu despacho de inmediato.`
    );
  }

  if (intencion === 'SALUDO_O_CONVERSACION_INICIAL') {
    const limpioMsg = String(textoCliente || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    if (/\b(descuento|descuentos|rebaja|rebajas|ultimo\s+precio|precio\s+final)\b/.test(limpioMsg)) {
      return 'Los precios publicados ya son los finales.';
    }
    const pideCatalogoGeneralAuto =
      /\b(mandame\s+repuestos|enviame\s+repuestos|que\s+repuestos\s+tienen|que\s+tienen\s+para|repuestos\s+para\s+es[eo]\s+auto|que\s+piezas\s+tienen|catalogo)\b/.test(
        limpioMsg
      );

    if (carritoCotizado.length > 0) {
      const ult = carritoCotizado[carritoCotizado.length - 1];
      return (
        `Seguimos atentos a tu cotización de **${formatearNombreProductoParaVehiculoCliente(ult.nombre)}** (\`${ult.skuPublicoFrp}\` — **$${Number(ult.precioVentaConIva || 0).toLocaleString('es-CL')} IVA inc.**).\n` +
        `Cuéntame si tienes alguna duda sobre el repuesto, si necesitas el valor de envío a tu comuna/región o si buscas otra pieza adicional.`
      );
    }
    if (vehiculo?.marca && vehiculo.marca !== 'MULTIMARCA') {
      const autoTxt = `${vehiculo.marca} ${vehiculo.modelo || ''} ${vehiculo.anio || ''}`.replace(/\s+/g, ' ').trim();
      if (repuestoDetectado?.resumenRepuesto) {
        return `Tengo anotado que buscas **${repuestoDetectado.resumenRepuesto}** para tu **${autoTxt}**. ¿Me indicas el **modelo exacto y año** de tu vehículo (o la **patente**) para verificar compatibilidad?`;
      }
      if (pideCatalogoGeneralAuto) {
        return (
          `Para tu **${autoTxt}** trabajamos repuestos de **carrocería** (parachoques, ópticos, máscaras, espejos, tapabarros), **frenos** (pastillas, discos), **suspensión** (amortiguadores, bandejas, cazoletas), **embrague, filtros y motor**.\n` +
          `Dime qué pieza específica necesitas cotizar y te reviso stock y precio de inmediato.`
        );
      }
      return `Tengo en pantalla tu **${autoTxt}**. Cuéntame qué repuesto específico necesitas cotizar (por ejemplo: pastillas de freno, parachoque, óptico, amortiguadores, embrague o motor) para revisarlo al tiro.`;
    }
    if (repuestoDetectado?.resumenRepuesto) {
      return `¡Hola! 👋 Tengo anotado que buscas **${repuestoDetectado.resumenRepuesto}**. ¿Me das la **patente** de tu vehículo (o marca, modelo y año) para revisarlo al tiro?`;
    }
    return '¡Hola! 👋 Soy **Repuestín** de **facilrepuestos.cl**.\nCuéntame **qué repuesto buscas** y la **patente** de tu vehículo (o marca, modelo y año) para verlo al tiro.';
  }

  if (intencion === 'SOLO_VEHICULO_SIN_REPUESTO' && vehiculo) {
    if (carritoCotizado.length > 0) {
      return construirRespuestaPreguntaSobreProductoCotizado({
        textoCliente,
        carritoCotizado,
        vehiculo,
      });
    }
    if (repuestoDetectado?.resumenRepuesto) {
      const autoTxt = `${vehiculo.marca || ''} ${vehiculo.modelo || ''} ${
        vehiculo.anio ? `(${vehiculo.anio})` : ''
      }`
        .replace(/\s+/g, ' ')
        .trim();
      return `¡Perfecto! 🚗 Registré tu **${autoTxt || 'vehículo'}** para buscar **${repuestoDetectado.resumenRepuesto}**. ¿Me indicas el **modelo exacto y año** de tu vehículo (o la **patente**) para verificar compatibilidad exacta?`;
    }
    const detallePadron = [
      vehiculo.patente ? `Patente **${vehiculo.patente}**` : '',
      vehiculo.motor ? `Motor **${vehiculo.motor}**` : '',
      vehiculo.vin ? `VIN **${vehiculo.vin}**` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    if (vehiculo.fuente === 'escaner_padron_ia' || lecturaImagenIa) {
      return (
        `📋 **¡Escaneé la imagen del documento de tu vehículo!**\n` +
        `Identifiqué: **${vehiculo.marca} ${vehiculo.modelo || ''} ${
          vehiculo.anio ? `(${vehiculo.anio})` : ''
        }**${detallePadron ? ` · ${detallePadron}` : ''}.\n` +
        `¿Me confirmas si los datos que veo están correctos y qué repuesto necesitas cotizar para este vehículo?`
      );
    }
    return `¡Perfecto! 🚗 Identifiqué tu **${vehiculo.marca} ${vehiculo.modelo || ''} ${
      vehiculo.anio ? `(${vehiculo.anio})` : ''
    }**${vehiculo.patente ? ` [Patente ${vehiculo.patente}]` : ''}.\n¿Qué repuesto necesitas cotizar para este vehículo?`;
  }

  if (intencion === 'FOTO_SIN_REPUESTO_IDENTIFICADO') {
    const vehTxt = [vehiculo?.marca, vehiculo?.modelo, vehiculo?.anio]
      .filter((x) => x && x !== 'MULTIMARCA')
      .join(' ');
    const ultCot = carritoCotizado[carritoCotizado.length - 1];
    if (ultCot) {
      const nomCot = formatearNombreProductoParaVehiculoCliente(ultCot.nombre);
      const precioCot = Number(ultCot.precioVentaConIva || 0).toLocaleString('es-CL');
      return (
        `📸 **Recibí la fotografía${lecturaImagenIa ? ` (${lecturaImagenIa})` : ''}** para tu **${
          vehTxt || 'vehículo'
        }**.\n` +
        `En pantalla tenemos cotizado **${nomCot}** (\`${ultCot.skuPublicoFrp}\` — **$${precioCot} IVA inc.** → ${ultCot.urlProductoWoo}).\n` +
        `¿Esta imagen es la muestra de tu **${nomCot}** para validar que sea idéntica, o corresponde al padrón / otro repuesto?`
      );
    }
    if (lecturaImagenIa) {
      return (
        `📸 **Analicé la foto que me enviaste y veo:** ${lecturaImagenIa}.\n` +
        (vehTxt
          ? `¿Me confirmas si ese es el dato/repuesto correcto para buscarlo para tu **${vehTxt}**?`
          : `¿Me confirmas si lo que veo es correcto y me indicas qué repuesto buscas o la **patente** de tu vehículo?`)
      );
    }
    if (vehTxt) {
      return `📸 Recibí tu imagen. Para buscarte la pieza exacta para tu **${vehTxt}** sin equivocarme, ¿me confirmas en un mensajito si es foto del repuesto o del padrón del vehículo?`;
    }
    return `📸 Recibí tu imagen. Para ayudarte al tiro y confirmar que estamos viendo lo correcto, ¿me comentas qué repuesto buscas y la **patente** de tu vehículo (o marca, modelo y año)?`;
  }

  if (intencion === 'SOLO_REPUESTO_SIN_VEHICULO') {
    const nomPieza = repuestoDetectado?.resumenRepuesto || 'ese repuesto';
    return `¡Buenísimo! Anotado **${nomPieza}**. 🔧\nPara verificar compatibilidad exacta, ¿me das la **patente** de tu vehículo (o marca, modelo y año)?`;
  }

  return null;
}
