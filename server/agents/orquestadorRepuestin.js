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
  seleccionarTop3ProveedoresMesaWsp,
  fusionarPedidoAdicionalEnCarrito,
};

/**
 * Calcula la frescura real del stock a partir de la última sincronización exitosa
 * (`ultimaSincronizacionCatalogo` del nodo o `ultimaIngestaAiloo` del ítem):
 *  - Ítems de bodega propia / local (`FRP-LOC-*`, `FRP-OWN-*`, `FRP-OLI-*`, `stock_propio`): no heredan
 *    la edad de la sincronización Ailoo; si no traen timestamp de sincronización Ailoo, muestran stock directo de bodega propia.
 *  - Hasta 3 h: `actualizado hace X min` (o `actualizado hace X h`).
 *  - Entre 3 y 12 h: `stock según última actualización (hace X h), te lo confirmamos al retirar`.
 *  - Más de 12 h (o sin timestamp válido en ítem Ailoo): no afirma el stock como seguro (`sujeto a confirmación con nuestro equipo`)
 *    y activa `requiereConfirmacionEquipo = true`.
 */
export function calcularFrescuraStockItem(
  item = {},
  { ultimaSincronizacionCatalogo = null, ahoraMs = Date.now() } = {}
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
    !item?.ultimaSincronizacionCatalogo
  ) {
    return {
      tramo: 'bodega_propia_directa',
      edadMinutos: null,
      edadHoras: null,
      requiereConfirmacionEquipo: false,
      etiquetaParentesis: 'bodega propia',
      construirLineaStock({ etiquetaZona, txtUnidades, detalleExtra = '' }) {
        const sufijo = detalleExtra ? ` ${detalleExtra}` : '';
        return `  📦 **Stock en ${etiquetaZona} (bodega propia):** ${txtUnidades}${sufijo}\n`;
      },
    };
  }

  const tsIso = esItemSoluparts(item)
    ? ultimaSincronizacionCatalogo ||
      item?.ultimaSincronizacionCatalogo ||
      item?.ultimaIngestaAiloo ||
      item?.updatedAt ||
      item?.actualizadoEn ||
      null
    : item?.ultimaSincronizacionCatalogo ||
      item?.ultimaIngestaAiloo ||
      ultimaSincronizacionCatalogo ||
      null;

  const tsMs = tsIso ? new Date(tsIso).getTime() : NaN;
  if (!Number.isFinite(tsMs) || tsMs <= 0) {
    return {
      tramo: 'mas_12h',
      edadMinutos: null,
      edadHoras: null,
      requiereConfirmacionEquipo: true,
      etiquetaParentesis: 'sujeto a confirmación con nuestro equipo',
      construirLineaStock({ etiquetaZona, txtUnidades, detalleExtra = '' }) {
        const sufijo = detalleExtra ? ` ${detalleExtra}` : '';
        return `  📦 **Disponibilidad referencial en ${etiquetaZona} (sujeto a confirmación con nuestro equipo):** ${txtUnidades}${sufijo} — te lo confirmamos con nuestro equipo antes de tu compra o retiro\n`;
      },
    };
  }

  const diffMs = Math.max(0, ahoraMs - tsMs);
  const edadMinutos = Math.max(1, Math.round(diffMs / 60000));
  const edadHoras = Number((diffMs / 3600000).toFixed(1));
  const horasRedondeadas = Math.max(1, Math.round(diffMs / 3600000));
  const textoTiempo =
    edadMinutos < 60
      ? `hace ${edadMinutos} min`
      : `hace ${horasRedondeadas} h`;

  if (diffMs <= 3 * 3600000) {
    const etiquetaParentesis = `actualizado ${textoTiempo}`;
    return {
      tramo: 'hasta_3h',
      edadMinutos,
      edadHoras,
      requiereConfirmacionEquipo: false,
      etiquetaParentesis,
      construirLineaStock({ etiquetaZona, txtUnidades, detalleExtra = '' }) {
        const sufijo = detalleExtra ? ` ${detalleExtra}` : '';
        return `  📦 **Stock en ${etiquetaZona} (${etiquetaParentesis}):** ${txtUnidades}${sufijo}\n`;
      },
    };
  }

  if (diffMs <= 12 * 3600000) {
    return {
      tramo: 'entre_3_y_12h',
      edadMinutos,
      edadHoras,
      requiereConfirmacionEquipo: false,
      etiquetaParentesis: `stock según última actualización (hace ${horasRedondeadas} h), te lo confirmamos al retirar`,
      construirLineaStock({ etiquetaZona, txtUnidades, detalleExtra = '' }) {
        const sufijo = detalleExtra ? ` ${detalleExtra}` : '';
        return `  📦 **Stock en ${etiquetaZona} — stock según última actualización (hace ${horasRedondeadas} h), te lo confirmamos al retirar:** ${txtUnidades}${sufijo}\n`;
      },
    };
  }

  return {
    tramo: 'mas_12h',
    edadMinutos,
    edadHoras,
    requiereConfirmacionEquipo: true,
    etiquetaParentesis: `última actualización hace ${horasRedondeadas} h — por confirmar con nuestro equipo`,
    construirLineaStock({ etiquetaZona, txtUnidades, detalleExtra = '' }) {
      const sufijo = detalleExtra ? ` ${detalleExtra}` : '';
      return `  📦 **Disponibilidad referencial en ${etiquetaZona} (última actualización hace ${horasRedondeadas} h, sujeto a confirmación):** ${txtUnidades}${sufijo} — te ofrecemos confirmarlo con nuestro equipo\n`;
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
  ultimaSincronizacionCatalogo = null,
  ahoraMs = Date.now(),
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
    const stockStgo =
      c.stockSantiago !== undefined ? Math.max(0, Number(c.stockSantiago || 0)) : stockReal;
    const stockRanc =
      c.stockRancagua !== undefined ? Math.max(0, Number(c.stockRancagua || 0)) : 0;
    const txtUnidades =
      stockReal === 1 ? '1 unidad disponible (¡última unidad!)' : `${stockReal} unidades disponibles`;
    const frescura = calcularFrescuraStockItem(c, {
      ultimaSincronizacionCatalogo,
      ahoraMs,
    });
    if (frescura.requiereConfirmacionEquipo) {
      algunItemDesactualizadoMas12h = true;
    }
    const lineaStockZona =
      stockStgo > 0 && stockRanc > 0
        ? frescura.construirLineaStock({
            etiquetaZona: 'Santiago y Rancagua',
            txtUnidades,
            detalleExtra: `(${stockStgo} en Santiago · ${stockRanc} en Rancagua)`,
          })
        : stockStgo === 0 && stockRanc > 0
        ? frescura.construirLineaStock({
            etiquetaZona: 'Rancagua',
            txtUnidades,
            detalleExtra: '(disponible para retiro en Rancagua o despacho a Santiago y regiones)',
          })
        : frescura.construirLineaStock({
            etiquetaZona: 'Santiago',
            txtUnidades,
          });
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

  const hayStgoGlobal = itemsMostrar.some(
    (c) => (c.stockSantiago !== undefined ? Number(c.stockSantiago || 0) : Number(c.stock || 1)) > 0
  );
  const hayRancGlobal = itemsMostrar.some((c) => Number(c.stockRancagua || 0) > 0);
  const etiquetaZonaGlobal =
    hayStgoGlobal && hayRancGlobal
      ? 'en Santiago y Rancagua'
      : !hayStgoGlobal && hayRancGlobal
      ? 'en Rancagua (con despacho a Santiago y regiones)'
      : 'en Santiago';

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

  const encabezado = esPedidoAdicional
    ? `➕ ¡Sumado a tu cotización! Compatible con tu **${etiquetaVehiculo}**:`
    : esOpcionesPorModeloSinModeloEspecifico
    ? `¡Hola! 🚗 Para **${etiquetaVehiculo}** tenemos registradas ${etiquetaZonaGlobal} las siguientes opciones según el modelo:${notaKitCompleta}`
    : esVariantesMismaPieza
    ? `¡Lo encontré! 🚗 Para tu **${etiquetaVehiculo}** tenemos registradas ${etiquetaZonaGlobal} estas **${itemsMostrar.length} opciones/variantes**:${notaKitCompleta}`
    : algunItemDesactualizadoMas12h
    ? `¡Lo encontré en catálogo! 🚗 Tenemos registrado ${etiquetaZonaGlobal} compatible con tu **${etiquetaVehiculo}** (sujeto a confirmación de stock con nuestro equipo):${notaKitCompleta}`
    : `¡Lo encontré! 🚗 Sí tenemos disponible ${etiquetaZonaGlobal} compatible con tu **${etiquetaVehiculo}**:${notaKitCompleta}`;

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
    `${lineasProductos.join('\n')}${lineaTotalCarrito}${bloqueCarroMultiple}${bloqueEnvioReferencial}${notaAprendida}\n\n` +
    `${preguntaFinal}`
  );
}
