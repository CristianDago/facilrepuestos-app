/**
 * server/agents/orquestadorRepuestin.js
 *
 * AGENTE 0 — ORQUESTADOR MULTI-AGENTE DE REPUESTÍN
 * ────────────────────────────────────────────────
 * Coordina a los 6 Subagentes Especializados manteniendo respuestas breves, directas y sin divagar:
 *   - Agente 1: Recepción, Patente, Urgencia y Comuna.
 *   - Agente 2: Buscador ERP y Clasificador de Stock Propio Olivares 224 vs Proveedor Externo.
 *   - Agente 3: Reglas de Proveedores y Tarifario de Despacho (Santiago y Regiones).
 *   - Agente 4: Mesa de Abastecimiento Automática (Top 3) + Publicador de Producto Temporal (TTL 4h).
 *   - Agente 5: Cajero Tienda / Validador de Pagos en WordPress (solo envía links de tienda, nunca links de pago sueltos).
 *   - Agente 6: Fusión de Pedidos Adicionales en el mismo carrito.
 */

import {
  perfilarNecesidadYComunaCliente,
  construirRespuestaAgente1Recepcion,
  construirRespuestaPreguntaSobreProductoCotizado,
  formatearNombreProductoParaVehiculoCliente,
} from './agente1Recepcion.js';
import {
  clasificarCandidatosErpPorReglaOrigen,
  resolverRutaEscalamientoAgente2,
  esItemSoluparts,
} from './agente2BuscadorErp.js';
import {
  evaluarLogisticaYDespachoAgente3,
  esItemBateriaAutomotriz,
  TABLA_MAP_TRASLADO_OFICIAL,
  calcularDiasHabilesTrasladoBodegaCentro,
  esItemSoloBodegaCentroTraslado,
} from './agente3LogisticaYProveedores.js';
import { seleccionarTop3ProveedoresMesaWsp } from './agente4MesaYPublicadorTemporal.js';
import { fusionarPedidoAdicionalEnCarrito } from './agente6PedidosAdicionales.js';

export {
  perfilarNecesidadYComunaCliente,
  construirRespuestaAgente1Recepcion,
  construirRespuestaPreguntaSobreProductoCotizado,
  formatearNombreProductoParaVehiculoCliente,
  clasificarCandidatosErpPorReglaOrigen,
  resolverRutaEscalamientoAgente2,
  esItemSoluparts,
  evaluarLogisticaYDespachoAgente3,
  esItemBateriaAutomotriz,
  TABLA_MAP_TRASLADO_OFICIAL,
  calcularDiasHabilesTrasladoBodegaCentro,
  esItemSoloBodegaCentroTraslado,
  seleccionarTop3ProveedoresMesaWsp,
  fusionarPedidoAdicionalEnCarrito,
};

/**
 * Construye la nota explícita de plazo de retiro en Enrique Olivares 224, La Florida,
 * cuando uno o más ítems tienen stock únicamente con traslado desde bodega zona centro
 * (plazo parametrizado desde `map_traslado`, sin mencionar nunca Rancagua ni sucursales externas).
 */
export function construirNotaPlazoRetiroTraslado({
  itemsEvaluar = [],
  mapTraslado = TABLA_MAP_TRASLADO_OFICIAL,
} = {}) {
  const noBaterias = (Array.isArray(itemsEvaluar) ? itemsEvaluar : []).filter(
    (it) => !esItemBateriaAutomotriz(it)
  );
  const itemsSoloTraslado = noBaterias.filter((it) => esItemSoloBodegaCentroTraslado(it));
  const itemsEnSantiago = noBaterias.filter((it) => !esItemSoloBodegaCentroTraslado(it));
  if (itemsSoloTraslado.length === 0) return '';

  const dias =
    Number(itemsSoloTraslado[0]?.diasHabilesTrasladoRetiro) ||
    calcularDiasHabilesTrasladoBodegaCentro(mapTraslado);
  if (!Number.isFinite(dias) || dias <= 0) return '';

  const txtDias = `${dias} ${dias === 1 ? 'día hábil' : 'días hábiles'}`;
  if (itemsEnSantiago.length === 0) {
    return `\n\n📍 **Plazo de retiro y despacho:** Para ${
      itemsSoloTraslado.length === 1 ? 'este repuesto' : 'estos repuestos'
    }, **el retiro en nuestra sucursal de La Florida (Enrique Olivares 224) toma aproximadamente ${txtDias} desde tu compra**; si eliges **despacho a domicilio**, **el repuesto llega a Santiago en aproximadamente ${txtDias} desde tu compra y luego se despacha**.`;
  }

  const etiquetaItem = (it) =>
    `**${formatearNombreProductoParaVehiculoCliente(it.nombre)}** (\`${it.skuPublicoFrp}\`)`;
  const listaTrasladoTxt = itemsSoloTraslado.map(etiquetaItem).join(', ');
  const listaSantiagoTxt = itemsEnSantiago.map(etiquetaItem).join(', ');
  return (
    `\n\n📍 **Plazos de retiro y despacho según producto:**\n` +
    `• Para ${listaTrasladoTxt}: **el retiro en nuestra sucursal de La Florida (Enrique Olivares 224) toma aproximadamente ${txtDias} desde tu compra**, y si eliges **despacho a domicilio**, **el repuesto llega a Santiago en aproximadamente ${txtDias} desde tu compra y luego se despacha**.\n` +
    `• Para ${listaSantiagoTxt}: **retiro en nuestra sucursal de La Florida (Enrique Olivares 224) el mismo día desde las 15:30 hrs comprando antes de las 11:30 hrs** (o desde las 15:30 hrs del siguiente día hábil), o **despacho a domicilio en 24 a 48 hrs hábiles**.`
  );
}

export const UMBRAL_FRESCURA_HASTA_3H_MS = 3 * 3600000;
export const UMBRAL_FRESCURA_HASTA_12H_MS = 12 * 3600000;

/**
 * Calcula la frescura real del stock:
 *  - Ítems de bodega propia / local (`FRP-LOC-*`, `FRP-OWN-*`, `FRP-OLI-*`, `stock_propio`): no heredan
 *    la edad de la sincronización Ailoo; muestran stock directo de bodega propia.
 *  - Ítems de Soluparts (`FRP-SOL-*`, `nodoAilooId === 'soluparts'`): la edad se mide desde
 *    `ultimaIngestaOrigenAiloo` (a nivel de nodo). Si falta `ultimaIngestaOrigenAiloo`, usa la fecha
 *    de la copia (`ultimaSincronizacionCatalogo` / `ultimaIngestaAiloo`) y se trata como tramo conservador (`entre_3_y_12h`, o `mas_12h` si supera 12 h).
 *    Si el reloj del origen está adelantado respecto a `ahoraMs` (diff < 0), la edad se acota a 0 (nunca negativa).
 */
export function calcularFrescuraStockItem(
  item = {},
  {
    ultimaIngestaOrigenAiloo = null,
    ultimaSincronizacionCatalogo = null,
    ahoraMs = Date.now(),
  } = {}
) {
  const skuUpper = String(item?.skuPublicoFrp || item?.codigo || '').toUpperCase();
  const origenLower = String(item?.origen || item?.origenDatos || '').toLowerCase();
  const esBodegaPropiaOLocal =
    !esItemSoluparts(item) &&
    (skuUpper.startsWith('FRP-LOC-') ||
      skuUpper.startsWith('FRP-OWN-') ||
      skuUpper.startsWith('FRP-OLI-') ||
      skuUpper.startsWith('FRP-PRO-') ||
      origenLower === 'stock_propio' ||
      origenLower === 'portal_proveedor_local' ||
      origenLower === 'bodega_local');

  if (
    esBodegaPropiaOLocal &&
    !item?.ultimaIngestaAiloo &&
    !item?.ultimaSincronizacionCatalogo &&
    !item?.ultimaIngestaOrigenAiloo
  ) {
    return {
      tramo: 'bodega_propia_directa',
      edadMinutos: null,
      edadHoras: null,
      requiereConfirmacionEquipo: false,
      etiquetaParentesis: 'bodega propia',
      construirLineaStock({ txtUnidades }) {
        return `  📦 **Stock disponible (bodega propia):** ${txtUnidades}\n`;
      },
    };
  }

  const tsOrigenIso =
    ultimaIngestaOrigenAiloo !== undefined && ultimaIngestaOrigenAiloo !== null
      ? ultimaIngestaOrigenAiloo
      : item?.ultimaIngestaOrigenAiloo || null;
  const tsCopiaIso =
    ultimaSincronizacionCatalogo ||
    item?.ultimaSincronizacionCatalogo ||
    item?.ultimaIngestaAiloo ||
    item?.updatedAt ||
    item?.actualizadoEn ||
    null;

  const tieneOrigenExplicito = Boolean(tsOrigenIso && Number.isFinite(new Date(tsOrigenIso).getTime()));
  const tsEfectivoIso = tieneOrigenExplicito ? tsOrigenIso : tsCopiaIso;
  const tsMs = tsEfectivoIso ? new Date(tsEfectivoIso).getTime() : NaN;

  if (!Number.isFinite(tsMs) || tsMs <= 0) {
    return {
      tramo: 'mas_12h',
      edadMinutos: null,
      edadHoras: null,
      requiereConfirmacionEquipo: true,
      etiquetaParentesis: 'sujeto a confirmación con nuestro equipo',
      construirLineaStock({ txtUnidades }) {
        return `  📦 **Disponibilidad referencial (sujeto a confirmación con nuestro equipo):** ${txtUnidades} — te lo confirmamos con nuestro equipo antes de tu compra o retiro\n`;
      },
    };
  }

  // Si el reloj del origen viene adelantado (tsMs > ahoraMs), la edad nunca puede ser negativa (se trunca a 0 ms -> 1 min)
  const diffMs = Math.max(0, ahoraMs - tsMs);
  const edadMinutos = Math.max(1, Math.round(diffMs / 60000));
  const edadHoras = Number((diffMs / 3600000).toFixed(1));
  const horasRedondeadas = Math.max(1, Math.round(diffMs / 3600000));
  const textoTiempo =
    edadMinutos < 60
      ? `hace ${edadMinutos} min`
      : `hace ${horasRedondeadas} h`;

  // Si falta ultimaIngestaOrigenAiloo en un ítem Soluparts y solo tenemos la fecha de la copia,
  // tratarlo como tramo conservador (entre_3_y_12h si <= 12 h, o mas_12h si > 12 h).
  const forzarTramoConservadorSinOrigen = esItemSoluparts(item) && !tieneOrigenExplicito;

  if (!forzarTramoConservadorSinOrigen && diffMs <= UMBRAL_FRESCURA_HASTA_3H_MS) {
    const etiquetaParentesis = `actualizado ${textoTiempo}`;
    return {
      tramo: 'hasta_3h',
      edadMinutos,
      edadHoras,
      requiereConfirmacionEquipo: false,
      etiquetaParentesis,
      construirLineaStock({ txtUnidades }) {
        return `  📦 **Stock disponible (${etiquetaParentesis}):** ${txtUnidades}\n`;
      },
    };
  }

  if (diffMs <= UMBRAL_FRESCURA_HASTA_12H_MS) {
    const etiquetaEdadConservadora =
      edadMinutos < 60 ? `hace ${edadMinutos} min` : `hace ${horasRedondeadas} h`;
    return {
      tramo: 'entre_3_y_12h',
      edadMinutos,
      edadHoras,
      requiereConfirmacionEquipo: false,
      etiquetaParentesis: `stock según última actualización (${etiquetaEdadConservadora}), te lo confirmamos al retirar`,
      construirLineaStock({ txtUnidades }) {
        return `  📦 **Stock disponible — stock según última actualización (${etiquetaEdadConservadora}), te lo confirmamos al retirar:** ${txtUnidades}\n`;
      },
    };
  }

  return {
    tramo: 'mas_12h',
    edadMinutos,
    edadHoras,
    requiereConfirmacionEquipo: true,
    etiquetaParentesis: `última actualización hace ${horasRedondeadas} h — por confirmar con nuestro equipo`,
    construirLineaStock({ txtUnidades }) {
      return `  📦 **Disponibilidad referencial (última actualización hace ${horasRedondeadas} h, sujeto a confirmación):** ${txtUnidades} — te ofrecemos confirmarlo con nuestro equipo\n`;
    },
  };
}

/**
 * Redacta la respuesta comercial concisa del Orquestador cuando el Agente 2 encuentra productos en el ERP:
 *  - Limpia el título del repuesto para mostrar solo la pieza compatible con el auto del cliente.
 *  - Entrega automáticamente el link directo en `facilrepuestos.cl` (donde WordPress calcula despacho, retiro y pago).
 *  - Si hay más de 1 producto en el carrito, incluye también el link del carro consolidado.
 *  - Cierra preguntando de forma natural si tiene alguna duda del repuesto o si quiere consultar valor referencial de envío/retiro.
 */
export function redactarCotizacionOrquestada({
  etiquetaVehiculo,
  candidatosNuevos = [],
  carritoConsolidado = [],
  esPedidoAdicional = false,
  urlCarroUnificado = null,
  notaRespuestasPrevias = '',
  notaAprendida = '',
  comunaCliente = null,
  esOpcionesPorModeloSinModeloEspecifico = false,
  marcaVehiculo = '',
  motorVehiculo = '',
  ultimaIngestaOrigenAiloo = null,
  ultimaSincronizacionCatalogo = null,
  ahoraMs = Date.now(),
  mapTraslado = TABLA_MAP_TRASLADO_OFICIAL,
}) {
  const clasificacion = clasificarCandidatosErpPorReglaOrigen(carritoConsolidado);
  const itemsMostrar = esPedidoAdicional ? clasificacion.candidatos : candidatosNuevos;

  const esVariantesMismaPieza =
    !esPedidoAdicional &&
    !esOpcionesPorModeloSinModeloEspecifico &&
    itemsMostrar.length > 1 &&
    new Set(itemsMostrar.map((c) => c.subConsultaResumen || '')).size === 1;
  const difierenPorMotorAplicacion =
    esVariantesMismaPieza &&
    itemsMostrar.some((c) => /\b[123]\.\d(?:T|L)?\b/i.test(String(c.nombre || '')));

  let algunItemDesactualizadoMas12h = false;

  const lineasProductos = itemsMostrar.map((c, idx) => {
    const nombreLimpio = formatearNombreProductoParaVehiculoCliente(c.nombre, {
      incluirAplicacionMarca:
        esOpcionesPorModeloSinModeloEspecifico || esVariantesMismaPieza
          ? marcaVehiculo || true
          : false,
    });
    const stockReal = Math.max(1, Number(c.stock || 1));
    const txtUnidades =
      stockReal === 1 ? '1 unidad disponible (¡última unidad!)' : `${stockReal} unidades disponibles`;
    const frescura = calcularFrescuraStockItem(c, {
      ultimaIngestaOrigenAiloo,
      ultimaSincronizacionCatalogo,
      ahoraMs,
    });
    if (frescura.requiereConfirmacionEquipo) {
      algunItemDesactualizadoMas12h = true;
    }
    const lineaStockZona = frescura.construirLineaStock({ txtUnidades });
    const viñeta = esVariantesMismaPieza ? `${idx + 1}) ` : '• ';
    return (
      `${viñeta}**${nombreLimpio}** (\`${c.skuPublicoFrp}\`) — **$${Number(
        c.precioVentaConIva || 0
      ).toLocaleString('es-CL')} IVA inc.**\n` +
      lineaStockZona +
      `  👉 Ver en tienda: ${c.urlProductoWoo}`
    );
  });

  const esOpcionesTapabarroGuardafango =
    itemsMostrar.length > 1 &&
    itemsMostrar.some((c) => /\bTAPABARRO\b/i.test(String(c.nombre || ''))) &&
    itemsMostrar.some((c) => /\bGUARDAFANGO\b/i.test(String(c.nombre || '')));

  const itemsBateriaMostrar = itemsMostrar.filter((c) => esItemBateriaAutomotriz(c));
  const itemsNoBateriaMostrar = itemsMostrar.filter((c) => !esItemBateriaAutomotriz(c));
  const soloBaterias = itemsBateriaMostrar.length > 0 && itemsNoBateriaMostrar.length === 0;
  const bateriaConOtrosProductos =
    itemsBateriaMostrar.length > 0 && itemsNoBateriaMostrar.length > 0;

  const bloqueCarroMultiple =
    itemsMostrar.length > 1 &&
    urlCarroUnificado &&
    !esOpcionesPorModeloSinModeloEspecifico &&
    !esOpcionesTapabarroGuardafango &&
    !esVariantesMismaPieza &&
    !bateriaConOtrosProductos
      ? `\n\n🛒 **Comprar todos juntos en un solo carro:**\n👉 ${urlCarroUnificado}`
      : '';

  let bloqueEnvioReferencial = '';
  if (comunaCliente && itemsNoBateriaMostrar.length > 0) {
    const evalLog = evaluarLogisticaYDespachoAgente3({
      items: itemsNoBateriaMostrar,
      comunaCliente,
      mapTraslado,
    });
    const cotEnv = evalLog?.cotizacionDespacho;
    const costoEnv = Number(cotEnv?.costoDespachoConIva || 0);
    if (costoEnv > 0) {
      const totalRepIva = itemsNoBateriaMostrar.reduce(
        (acc, it) => acc + Number(it.precioVentaConIva || 0),
        0
      );
      const rangoTxt = cotEnv?.rangoReferencialTexto
        ? ` (rango referencial ${cotEnv.rangoReferencialTexto})`
        : '';
      bloqueEnvioReferencial =
        `\n\n🚚 **Valor referencial de despacho a ${comunaCliente}:** **~$${costoEnv.toLocaleString('es-CL')} IVA inc.**${rangoTxt} · Entrega estimada: **${cotEnv?.tiempoEstimado || '24 a 48 hrs hábiles'}**\n` +
        `• **Total estimado referencial con envío:** **~$${(totalRepIva + costoEnv).toLocaleString('es-CL')} IVA inc.**`;
    }
  }
  if (bateriaConOtrosProductos) {
    bloqueEnvioReferencial +=
      `\n\n⚠️ **Nota importante sobre la batería:** Las **baterías se entregan exclusivamente con retiro en nuestra sucursal de Enrique Olivares 224, La Florida** (nunca por despacho); el resto de tus productos se despacha en un **pedido aparte**.`;
  }

  const pidioKitDePiezaCompleta = itemsMostrar.some(
    (c) =>
      /\bKIT\b/i.test(String(c.subConsultaResumen || '')) &&
      /\b(BOMBA|CALIPER|CREMALLERA|CILINDRO)\b/i.test(String(c.subConsultaResumen || '')) &&
      !/\bKIT\b/i.test(String(c.nombre || ''))
  );
  const pidioEmpaquetaduraSueltaYOfreceKit = itemsMostrar.some(
    (c) =>
      /\bEMPAQUETADURA\b/i.test(String(c.subConsultaResumen || '')) &&
      /\b(TAPA|VALVULA|CULATA|MULTIPLE|CARTER)\b/i.test(String(c.subConsultaResumen || '')) &&
      !/\bKIT\b/i.test(String(c.subConsultaResumen || '')) &&
      /\bKIT\s+EMPAQUETADURA\b/i.test(String(c.nombre || '')) &&
      !/\b(TAPA|VALVULA|CULATA|MULTIPLE|CARTER)\b/i.test(String(c.nombre || '').split(/\s+para\s+/i)[0])
  );
  const notaKitCompleta = pidioKitDePiezaCompleta
    ? `\n_(Nota: No trabajamos el kit de reparación interno suelto, pero sí tenemos disponible la **pieza completa nueva** llegar e instalar)_`
    : pidioEmpaquetaduraSueltaYOfreceKit
    ? `\n_(Nota: No tenemos esa empaquetadura suelta por separado, pero sí tenemos disponible el **Kit de Empaquetadura de motor completo** que la incluye)_`
    : '';

  const totalCarritoActualIva = (Array.isArray(carritoConsolidado) ? carritoConsolidado : []).reduce(
    (acc, it) => acc + Number(it.precioVentaConIva || 0) * Number(it.cantidad || 1),
    0
  );
  const cantItemsCarrito = Array.isArray(carritoConsolidado) ? carritoConsolidado.length : 0;
  const lineaTotalCarrito = esVariantesMismaPieza
    ? `\n\n🛒 **Total actual en tu carrito:** **$${totalCarritoActualIva.toLocaleString('es-CL')} IVA inc.** (${cantItemsCarrito} ${cantItemsCarrito === 1 ? 'ítem' : 'ítems'} — se agregará únicamente la opción que elijas)`
    : cantItemsCarrito > 0
    ? `\n\n🛒 **Total en tu carrito (${cantItemsCarrito} ${cantItemsCarrito === 1 ? 'ítem' : 'ítems'}):** **$${totalCarritoActualIva.toLocaleString('es-CL')} IVA inc.**`
    : '';

  const itemsEvaluarParaRetiro =
    !esVariantesMismaPieza &&
    !esOpcionesPorModeloSinModeloEspecifico &&
    Array.isArray(carritoConsolidado) &&
    carritoConsolidado.length > 1
      ? carritoConsolidado
      : itemsMostrar;
  const bloqueNotaRetiroTraslado = construirNotaPlazoRetiroTraslado({
    itemsEvaluar: itemsEvaluarParaRetiro,
    mapTraslado,
  });

  const encabezado = esPedidoAdicional
    ? `➕ ¡Sumado a tu cotización! Compatible con tu **${etiquetaVehiculo}**:`
    : esOpcionesPorModeloSinModeloEspecifico
    ? `¡Hola! 🚗 Para **${etiquetaVehiculo}** tenemos registradas las siguientes opciones según el modelo:${notaKitCompleta}`
    : esVariantesMismaPieza
    ? `¡Lo encontré! 🚗 Para tu **${etiquetaVehiculo}** tenemos registradas estas **${itemsMostrar.length} opciones/variantes**:${notaKitCompleta}`
    : algunItemDesactualizadoMas12h
    ? `¡Lo encontré en catálogo! 🚗 Tenemos registrado compatible con tu **${etiquetaVehiculo}** (sujeto a confirmación de stock con nuestro equipo):${notaKitCompleta}`
    : `¡Lo encontré! 🚗 Sí tenemos disponible compatible con tu **${etiquetaVehiculo}**:${notaKitCompleta}`;

  const preguntaFinal = esOpcionesPorModeloSinModeloEspecifico
    ? `¿Para qué **modelo exacto y año** de **${marcaVehiculo || etiquetaVehiculo}** (o **patente**) la necesitas? Si ya identificaste tu modelo en la lista, puedes comprarla directo en su link para reservar tu unidad.`
    : soloBaterias
    ? `📍 **Importante:** Las **baterías están disponibles exclusivamente para retiro en nuestra sucursal de Enrique Olivares 224, La Florida** (no realizamos despacho de baterías). Puedes reservar tu unidad directo en el link para coordinar tu retiro. ¿Tienes alguna duda sobre el repuesto?`
    : bateriaConOtrosProductos
    ? `Puedes reservar la **batería para retiro en La Florida (Enrique Olivares 224)** y comprar el resto de los productos en un **pedido aparte con despacho**. ¿Tienes alguna duda sobre los repuestos?`
    : esVariantesMismaPieza && !motorVehiculo && difierenPorMotorAplicacion
    ? `Tenemos disponibles estas **${itemsMostrar.length} opciones** según versión/motor. ¿Cuál de las opciones necesitas (ej. **"la primera"**, **"opción 2"**) o qué **cilindrada de motor** tiene tu **${etiquetaVehiculo}** para agregarla a tu carrito?`
    : esVariantesMismaPieza
    ? `Tenemos disponibles estas **${itemsMostrar.length} opciones** para tu **${etiquetaVehiculo}**. ¿Cuál de las opciones necesitas (ej. **"la primera"**, **"opción 2"** o el detalle/código de la variante) para agregarla a tu carrito?`
    : algunItemDesactualizadoMas12h
    ? `⚠️ Como la última sincronización de bodega tiene más de 12 horas, **¿te parece si confirmamos la disponibilidad física con nuestro equipo antes de que realices tu compra o retiro?**`
    : `Te recomiendo comprarlo directo en el link para reservar tu unidad y que no se agote (en la página eliges despacho o retiro previa coordinación y el sistema me avisa al instante). ¿Tienes alguna duda sobre el repuesto?`;

  return (
    `${notaRespuestasPrevias}${encabezado}\n\n` +
    `${lineasProductos.join('\n')}${lineaTotalCarrito}${bloqueCarroMultiple}${bloqueNotaRetiroTraslado}${bloqueEnvioReferencial}${notaAprendida}\n\n` +
    `${preguntaFinal}`
  );
}
