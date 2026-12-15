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
    const lineaStockZona =
      stockStgo > 0 && stockRanc > 0
        ? `  📦 **Stock en Santiago y Rancagua (validado hace 15 min):** ${txtUnidades} (${stockStgo} en Santiago · ${stockRanc} en Rancagua)\n`
        : stockStgo === 0 && stockRanc > 0
        ? `  📦 **Stock en Rancagua (validado hace 15 min):** ${txtUnidades} (disponible para retiro en Rancagua o despacho a Santiago y regiones)\n`
        : `  📦 **Stock en Santiago (validado hace 15 min):** ${txtUnidades}\n`;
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
    ? `¡Hola! 🚗 Para **${etiquetaVehiculo}** tenemos disponibles ${etiquetaZonaGlobal} las siguientes opciones según el modelo:${notaKitCompleta}`
    : esVariantesMismaPieza
    ? `¡Lo encontré! 🚗 Para tu **${etiquetaVehiculo}** tenemos disponibles ${etiquetaZonaGlobal} estas **${itemsMostrar.length} opciones/variantes**:${notaKitCompleta}`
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
    : `Te recomiendo comprarlo directo en el link para reservar tu unidad y que no se agote (en la página eliges despacho o retiro previa coordinación y el sistema me avisa al instante). ¿Tienes alguna duda sobre el repuesto?`;

  return (
    `${notaRespuestasPrevias}${encabezado}\n\n` +
    `${lineasProductos.join('\n')}${lineaTotalCarrito}${bloqueCarroMultiple}${bloqueEnvioReferencial}${notaAprendida}\n\n` +
    `${preguntaFinal}`
  );
}
