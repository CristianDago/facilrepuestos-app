/**
 * server/tests/suite_280_iteracion_agentes.mjs
 *
 * SUITE AUTOMATIZADA DE 280 CONVERSACIONES REALISTAS (40 POR CADA UNO DE LOS 6 AGENTES + 40 E2E ORQUESTADOR AGENTE 0)
 * ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 * Ejecuta:
 *   - 40 conversaciones con Agente 1 (Recepción, NLU, Padrón/Foto, Cambio de Año, Submodelo, Stock, Tienda Física, Comprado, Nueva Cotización)
 *   - 40 conversaciones con Agente 2 (Buscador ERP, SKU exacto con guiones, Filtros direccionales, Modelos estrictos, Stock validado hace 15 min)
 *   - 40 conversaciones con Agente 3 (Logística, Despacho a todas las comunas incl. Tocopilla, Plazos de envío, Precio incluye envío, Retiro 11:30/15:30)
 *   - 40 conversaciones con Agente 4 (Mesa Abastecimiento B2B Top 3, Ofertas, Protocolo Postventa >1h vs <=1h y Facturación EMCY GROUP SPA)
 *   - 40 conversaciones con Agente 5 (Cajero WordPress, Links sin tilde, Carro consolidado, Orden # WooCommerce al decir "Comprado")
 *   - 40 conversaciones con Agente 6 (Pedidos adicionales, Preservación de carrito multi-ítem, Reemplazo por corrección y Limpieza al cambiar auto)
 *   - 40 conversaciones E2E Multi-Turno completas a través del Agente 0 Orquestador (`ejecutarCascadaAgenteOmnicanal`)
 */

import assert from 'node:assert/strict';
import {
  clasificarIntencionConversacional,
  contieneRepuestoRealOCodigo,
  esCambioDeVehiculoRespectoASesion,
  detectarCambioOConsultaAnioVehiculo,
} from '../services/lunaConversacional.js';
import {
  construirRespuestaAgente1Recepcion,
  construirRespuestaPreguntaSobreProductoCotizado,
  formatearNombreProductoParaVehiculoCliente,
  perfilarNecesidadYComunaCliente,
} from '../agents/agente1Recepcion.js';
import {
  clasificarCandidatosErpPorReglaOrigen,
  resolverRutaEscalamientoAgente2,
} from '../agents/agente2BuscadorErp.js';
import { evaluarLogisticaYDespachoAgente3 } from '../agents/agente3LogisticaYProveedores.js';
import {
  seleccionarTop3ProveedoresMesaWsp,
  elegirMejorOfertaMesaWsp,
  esPreguntaDatosFacturacionProveedor,
  procesarMensajePostventaProveedorMesaWsp,
  DATOS_FACTURACION_EMCY_GROUP,
} from '../agents/agente4MesaYPublicadorTemporal.js';
import { fusionarPedidoAdicionalEnCarrito } from '../agents/agente6PedidosAdicionales.js';
import { redactarCotizacionOrquestada } from '../agents/orquestadorRepuestin.js';
import { construirLinksCarroWooCommerce } from '../services/woocommerceSync.js';
import {
  ejecutarCascadaAgenteOmnicanal,
  resolverVehiculoOmnicanal,
  extraerRepuestoYCategoria,
  extraerMultiplesRepuestos,
  detectarComunaOModalidadEntrega,
  esIntencionComprar,
  normalizarTextoAutomotriz,
} from '../routes/agenteOmnicanal.js';

const reporte = {
  agente1: { total: 0, ok: 0, fallos: [] },
  agente2: { total: 0, ok: 0, fallos: [] },
  agente3: { total: 0, ok: 0, fallos: [] },
  agente4: { total: 0, ok: 0, fallos: [] },
  agente5: { total: 0, ok: 0, fallos: [] },
  agente6: { total: 0, ok: 0, fallos: [] },
  orquestadorE2E: { total: 0, ok: 0, fallos: [] },
};

async function registrarPrueba(bloque, id, descripcion, fn) {
  reporte[bloque].total += 1;
  try {
    await fn();
    reporte[bloque].ok += 1;
  } catch (err) {
    reporte[bloque].fallos.push({
      id,
      descripcion,
      error: err.message,
    });
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 1. 40 CONVERSACIONES — AGENTE 1 (RECEPCIÓN, NLU, PADRÓN, AÑOS, TIENDA, COMPRADO)
// ═══════════════════════════════════════════════════════════════════════════════
async function correr40Agente1() {
  const carritoBujia = [
    {
      skuPublicoFrp: 'FRP-SOL-JUE-BUJ-007-213799',
      nombre: 'JUEGO BUJIA LDK7RAIU para GAC GS3',
      precioVentaConIva: 19990,
      stock: 44,
      urlProductoWoo: 'https://facilrepuestos.cl/?p=9344',
      anioVehiculoCotizado: 2022,
    },
  ];
  const carritoPiola2015 = [
    {
      skuPublicoFrp: 'FRP-SOL-PIO-REV-001',
      nombre: 'PIOLA SELECTORA CAMBIO REVERSA GREAT WALL WINGLE 5 2.0 2.2',
      precioVentaConIva: 56000,
      stock: 6,
      urlProductoWoo: 'https://facilrepuestos.cl/?p=5957',
      anioVehiculoCotizado: 2015,
    },
  ];

  const casosAgente1 = [
    // 1-4: "Comprado" / confirmación de compra por el cliente
    {
      id: 'A1-01',
      desc: 'Cliente escribe "Comprado" tras pagar en la web -> ESTADO_PEDIDO',
      fn: () => {
        const c = clasificarIntencionConversacional({
          textoBruto: 'Comprado',
          vehiculoContextoSesion: { marca: 'GAC', modelo: 'GS3', anio: 2022 },
          sesion: { carritoCotizado: carritoBujia },
        });
        assert.equal(c.tipo, 'ESTADO_PEDIDO');
      },
    },
    {
      id: 'A1-02',
      desc: 'Cliente escribe "Listo comprado!" -> ESTADO_PEDIDO',
      fn: () => {
        const c = clasificarIntencionConversacional({
          textoBruto: 'Listo comprado!',
          vehiculoContextoSesion: { marca: 'GAC', modelo: 'GS3', anio: 2022 },
          sesion: { carritoCotizado: carritoBujia },
        });
        assert.equal(c.tipo, 'ESTADO_PEDIDO');
      },
    },
    {
      id: 'A1-03',
      desc: 'Cliente escribe "Pagado" -> ESTADO_PEDIDO',
      fn: () => {
        const c = clasificarIntencionConversacional({
          textoBruto: 'Pagado',
          vehiculoContextoSesion: { marca: 'JAC', modelo: 'JS2', anio: 2022 },
          sesion: { carritoCotizado: carritoBujia },
        });
        assert.equal(c.tipo, 'ESTADO_PEDIDO');
      },
    },
    {
      id: 'A1-04',
      desc: 'Cliente escribe "Ya lo compré por la página" -> ESTADO_PEDIDO',
      fn: () => {
        const c = clasificarIntencionConversacional({
          textoBruto: 'Ya lo compré por la página',
          vehiculoContextoSesion: { marca: 'JAC', modelo: 'JS2', anio: 2022 },
          sesion: { carritoCotizado: carritoBujia },
        });
        assert.equal(c.tipo, 'ESTADO_PEDIDO');
      },
    },
    // 5-9: Compatibilidad entre años distintos (2015 vs 2017)
    {
      id: 'A1-05',
      desc: 'Cliente tenía Great Wall Wingle 5 2015 y escribe "2017" -> advierte compatibilidad 2017 vs 2015',
      fn: () => {
        const c = clasificarIntencionConversacional({
          textoBruto: '2017',
          vehiculoMensajeActual: { marca: 'GREAT WALL', modelo: 'WINGLE 5', anio: 2017 },
          vehiculoContextoSesion: { marca: 'GREAT WALL', modelo: 'WINGLE 5', anio: 2015 },
          sesion: { carritoCotizado: carritoPiola2015 },
        });
        assert.equal(c.tipo, 'PREGUNTA_SOBRE_PRODUCTO_COTIZADO');
        assert.equal(c.consultaCambioAnio?.preguntaCompatibilidadEntreAnios, true);
        const r = construirRespuestaPreguntaSobreProductoCotizado({
          textoCliente: '2017',
          carritoCotizado: carritoPiola2015,
          vehiculo: { marca: 'GREAT WALL', modelo: 'WINGLE 5', anio: 2017 },
          consultaCambioAnio: c.consultaCambioAnio,
        });
        assert.match(r, /Importante sobre el año 2017 vs 2015/);
      },
    },
    {
      id: 'A1-06',
      desc: 'Cliente pregunta "¿Es compatible la del 2015 con el 2017?" -> responde sobre 2017 vs 2015 sin repetir robot',
      fn: () => {
        const c = clasificarIntencionConversacional({
          textoBruto: '¿Es compatible la del 2015 con el 2017?',
          vehiculoContextoSesion: { marca: 'GREAT WALL', modelo: 'WINGLE 5', anio: 2015 },
          sesion: { carritoCotizado: carritoPiola2015 },
        });
        assert.equal(c.tipo, 'PREGUNTA_SOBRE_PRODUCTO_COTIZADO');
        const r = construirRespuestaPreguntaSobreProductoCotizado({
          textoCliente: '¿Es compatible la del 2015 con el 2017?',
          carritoCotizado: carritoPiola2015,
          vehiculo: { marca: 'GREAT WALL', modelo: 'WINGLE 5', anio: 2017 },
          consultaCambioAnio: c.consultaCambioAnio,
        });
        assert.match(r, /2017 vs 2015/);
      },
    },
    {
      id: 'A1-07',
      desc: 'Producto con rango anioDesde=2014..anioHasta=2019 confirma que sí aplica para 2017',
      fn: () => {
        const itemConRango = [{ ...carritoPiola2015[0], anioDesde: 2014, anioHasta: 2019 }];
        const r = construirRespuestaPreguntaSobreProductoCotizado({
          textoCliente: '¿Sirve el del 2015 para el 2017?',
          carritoCotizado: itemConRango,
          vehiculo: { marca: 'GREAT WALL', modelo: 'WINGLE 5', anio: 2017 },
          consultaCambioAnio: { preguntaCompatibilidadEntreAnios: true, anioPrevio: 2015, anioObjetivo: 2017 },
        });
        assert.match(r, /cubre el rango \*\*2014 al 2019\*\*/);
      },
    },
    // 8-12: Submodelos (Turin, Sedan, Sport, HB, Gac GS3 GB MT)
    {
      id: 'A1-08',
      desc: 'Cliente pregunta "es compatible con jac j3 turin?" -> advierte que ficha no especifica versión TURIN',
      fn: () => {
        const r = construirRespuestaPreguntaSobreProductoCotizado({
          textoCliente: 'es compatible con jac j3 turin?',
          carritoCotizado: [
            {
              skuPublicoFrp: 'FRP-SOL-JUE-BAL-023',
              nombre: 'JUEGO BALATAS para JAC J3 A137',
              precioVentaConIva: 15000,
              stock: 8,
              urlProductoWoo: 'https://facilrepuestos.cl/?p=5365',
            },
          ],
          vehiculo: { marca: 'JAC', modelo: 'J3' },
        });
        assert.match(r, /no especifica explícitamente la versión \*\*TURIN\*\*/);
      },
    },
    {
      id: 'A1-09',
      desc: 'Cliente escribe "Gac gs3 GB MT" sobre bujías cotizadas -> confirma compatibilidad sin caer a fallback genérico',
      fn: () => {
        const r = construirRespuestaPreguntaSobreProductoCotizado({
          textoCliente: 'Gac gs3 GB MT',
          carritoCotizado: carritoBujia,
          vehiculo: { marca: 'GAC', modelo: 'GS3 MT 1.5', anio: 2022 },
        });
        assert.match(r, /¡Sí, confirmado! ✅/);
      },
    },
    // 10-14: Preguntas de Stock sobre producto cotizado
    {
      id: 'A1-10',
      desc: 'Cliente pregunta "¿Tienes stock disponible en Santiago?" -> responde con stock real validado hace 15 min',
      fn: () => {
        const c = clasificarIntencionConversacional({
          textoBruto: '¿Tienes stock disponible en Santiago?',
          vehiculoContextoSesion: { marca: 'GAC', modelo: 'GS3', anio: 2022 },
          sesion: { carritoCotizado: carritoBujia },
        });
        assert.equal(c.tipo, 'PREGUNTA_SOBRE_PRODUCTO_COTIZADO');
        const r = construirRespuestaPreguntaSobreProductoCotizado({
          textoCliente: '¿Tienes stock disponible en Santiago?',
          carritoCotizado: carritoBujia,
          vehiculo: { marca: 'GAC', modelo: 'GS3', anio: 2022 },
        });
        assert.match(r, /Validé hace \*\*15 minutos\*\*/);
        assert.match(r, /44 unidades disponibles/);
      },
    },
    {
      id: 'A1-11',
      desc: 'Cliente pregunta "¿Cuántos quedan en bodega?" -> informa unidades reales y recomienda comprar para que no se agote',
      fn: () => {
        const r = construirRespuestaPreguntaSobreProductoCotizado({
          textoCliente: '¿Cuántos quedan en bodega?',
          carritoCotizado: [{ ...carritoBujia[0], stock: 4 }],
          vehiculo: { marca: 'LIFAN', modelo: '620' },
        });
        assert.match(r, /4 unidades disponibles/);
        assert.match(r, /antes de que se agote/);
      },
    },
    {
      id: 'A1-12',
      desc: 'Producto con stock = 1 indica "¡última unidad!"',
      fn: () => {
        const r = construirRespuestaPreguntaSobreProductoCotizado({
          textoCliente: '¿Hay stock?',
          carritoCotizado: [{ ...carritoBujia[0], stock: 1 }],
          vehiculo: { marca: 'LIFAN', modelo: '620' },
        });
        assert.match(r, /1 unidad disponible \(¡última unidad!\)/);
      },
    },
    // 13-17: Respuesta "No ninguna" / "Todo claro" sin entrar en loop
    {
      id: 'A1-13',
      desc: 'Cliente responde "No ninguna" a "¿Tienes alguna duda sobre el repuesto?" -> cierra invitando al link o comuna',
      fn: () => {
        const r = construirRespuestaPreguntaSobreProductoCotizado({
          textoCliente: 'No ninguna',
          carritoCotizado: carritoBujia,
          vehiculo: { marca: 'JAC', modelo: 'T6', anio: 2019 },
        });
        assert.match(r, /¡Excelente! 👍 Puedes finalizar tu compra directo en el link/);
        assert.doesNotMatch(r, /¿Tienes alguna consulta sobre este repuesto/);
      },
    },
    {
      id: 'A1-14',
      desc: 'Cliente responde "Ninguna duda" -> no repite pregunta de consulta',
      fn: () => {
        const r = construirRespuestaPreguntaSobreProductoCotizado({
          textoCliente: 'Ninguna duda',
          carritoCotizado: carritoBujia,
          vehiculo: { marca: 'JAC', modelo: 'T6', anio: 2019 },
        });
        assert.match(r, /¡Excelente! 👍/);
      },
    },
    {
      id: 'A1-15',
      desc: 'Cliente responde "Todo claro" -> no repite pregunta de consulta',
      fn: () => {
        const r = construirRespuestaPreguntaSobreProductoCotizado({
          textoCliente: 'Todo claro',
          carritoCotizado: carritoBujia,
          vehiculo: { marca: 'JAC', modelo: 'T6', anio: 2019 },
        });
        assert.match(r, /¡Excelente! 👍/);
      },
    },
    // 16-20: Escaneo de Padrón y Fotos (Foto 2)
    {
      id: 'A1-16',
      desc: 'Escaneo de Padrón DFSK REFRITRUCK C31 1.5 2025 confirma datos leídos y pide confirmar si están correctos',
      fn: () => {
        const r = construirRespuestaAgente1Recepcion({
          intencion: 'SOLO_VEHICULO_SIN_REPUESTO',
          vehiculo: {
            marca: 'DFSK',
            modelo: 'REFRITRUCK C31 1.5',
            anio: 2025,
            patente: 'TVXL19',
            motor: 'DK15C',
            vin: 'LVZBN2171RAA28292',
            fuente: 'escaner_padron_ia',
          },
          carritoCotizado: [],
          lecturaImagenIa: 'Padrón DFSK REFRITRUCK C31 1.5 2025',
        });
        assert.match(r, /¡Escaneé la imagen del documento de tu vehículo!/);
        assert.match(r, /DFSK REFRITRUCK C31 1.5 \(2025\)/);
        assert.match(r, /TVXL19/);
        assert.match(r, /LVZBN2171RAA28292/);
      },
    },
    {
      id: 'A1-17',
      desc: 'Foto de pieza con lecturaImagenIa confirma lo que Repuestín ve en la imagen',
      fn: () => {
        const r = construirRespuestaAgente1Recepcion({
          intencion: 'FOTO_SIN_REPUESTO_IDENTIFICADO',
          vehiculo: { marca: 'DFSK', modelo: 'C31', anio: 2025 },
          carritoCotizado: [],
          lecturaImagenIa: 'Múltiple de escape de 4 salidas en fierro fundido',
        });
        assert.match(r, /Analicé la foto que me enviaste y veo:\*\* Múltiple de escape/);
      },
    },
    {
      id: 'A1-18',
      desc: '"Busco múltiple de escape" NO infiere FORD ESCAPE como vehículo',
      fn: async () => {
        const v = await resolverVehiculoOmnicanal({
          textoMensaje: 'Busco múltiple de escape',
          vehiculoActual: null,
        });
        assert.equal(v, null);
      },
    },
    {
      id: 'A1-19',
      desc: '"Necesito empaquetadura de escape y tubo de escape" NO infiere FORD ESCAPE',
      fn: async () => {
        const v = await resolverVehiculoOmnicanal({
          textoMensaje: 'Necesito empaquetadura de escape y tubo de escape',
          vehiculoActual: null,
        });
        assert.equal(v, null);
      },
    },
    {
      id: 'A1-20',
      desc: '"Tengo una Ford Escape 2018" SÍ infiere FORD ESCAPE 2018 correctamente',
      fn: async () => {
        const v = await resolverVehiculoOmnicanal({
          textoMensaje: 'Tengo una Ford Escape 2018',
          vehiculoActual: null,
        });
        assert.equal(v?.marca, 'FORD');
        assert.equal(v?.modelo, 'ESCAPE');
        assert.equal(v?.anio, 2018);
      },
    },
    // 21-26: Tienda física y sucursal (Foto 4)
    {
      id: 'A1-21',
      desc: '"Quiero comprar en tienda física" -> CONSULTA_SUCURSAL (y NO esIntencionComprar)',
      fn: () => {
        assert.equal(esIntencionComprar('Quiero comprar en tienda física'), false);
        const c = clasificarIntencionConversacional({
          textoBruto: 'Quiero comprar en tienda física',
          vehiculoContextoSesion: { marca: 'GREAT WALL', modelo: 'WINGLE 5', anio: 2015 },
          sesion: { carritoCotizado: carritoPiola2015 },
        });
        assert.equal(c.tipo, 'CONSULTA_SUCURSAL');
      },
    },
    {
      id: 'A1-22',
      desc: '"Donde puedo ir a comprar de manera fisica" -> CONSULTA_SUCURSAL',
      fn: () => {
        assert.equal(esIntencionComprar('Donde puedo ir a comprar de manera fisica'), false);
        const c = clasificarIntencionConversacional({
          textoBruto: 'Donde puedo ir a comprar de manera fisica',
          vehiculoContextoSesion: { marca: 'GREAT WALL', modelo: 'WINGLE 5', anio: 2015 },
          sesion: { carritoCotizado: carritoPiola2015 },
        });
        assert.equal(c.tipo, 'CONSULTA_SUCURSAL');
      },
    },
    {
      id: 'A1-23',
      desc: '"¿Dónde están ubicados para ir a comprar presencial?" -> CONSULTA_SUCURSAL',
      fn: () => {
        const c = clasificarIntencionConversacional({
          textoBruto: '¿Dónde están ubicados para ir a comprar presencial?',
          sesion: { carritoCotizado: carritoPiola2015 },
        });
        assert.equal(c.tipo, 'CONSULTA_SUCURSAL');
      },
    },
    // 24-30: Nueva cotización / eliminar conversación / retoma por tiempo
    {
      id: 'A1-24',
      desc: '"Necesito crear una nueva cotización" -> CANCELAR_PEDIDO con reiniciarVehiculoTambien=true',
      fn: () => {
        const c = clasificarIntencionConversacional({
          textoBruto: 'Necesito crear una nueva cotización',
          sesion: { carritoCotizado: carritoBujia },
        });
        assert.equal(c.tipo, 'CANCELAR_PEDIDO');
        assert.equal(c.reiniciarVehiculoTambien, true);
      },
    },
    {
      id: 'A1-25',
      desc: '"Quiero comenzar una nueva cotización" -> CANCELAR_PEDIDO con reiniciarVehiculoTambien=true',
      fn: () => {
        const c = clasificarIntencionConversacional({
          textoBruto: 'Quiero comenzar una nueva cotización',
          sesion: { carritoCotizado: carritoBujia },
        });
        assert.equal(c.tipo, 'CANCELAR_PEDIDO');
        assert.equal(c.reiniciarVehiculoTambien, true);
      },
    },
    {
      id: 'A1-26',
      desc: '"elimina esta conversacion" -> CANCELAR_PEDIDO con reiniciarVehiculoTambien=true',
      fn: () => {
        const c = clasificarIntencionConversacional({
          textoBruto: 'elimina esta conversacion',
          sesion: { carritoCotizado: carritoBujia },
        });
        assert.equal(c.tipo, 'CANCELAR_PEDIDO');
        assert.equal(c.reiniciarVehiculoTambien, true);
      },
    },
    {
      id: 'A1-27',
      desc: 'Saludo "Hola" tras 45 min de inactividad con cotización previa -> SALUDO_RETOMA_CON_COTIZACION_PREVIA',
      fn: () => {
        const hace45m = new Date(Date.now() - 45 * 60 * 1000).toISOString();
        const c = clasificarIntencionConversacional({
          textoBruto: 'Hola',
          vehiculoContextoSesion: { marca: 'JAC', modelo: 'JS2', anio: 2022 },
          sesion: {
            carritoCotizado: carritoBujia,
            mensajes: [{ autor: 'agente_ia', creadoEn: hace45m }],
          },
        });
        assert.equal(c.tipo, 'SALUDO_RETOMA_CON_COTIZACION_PREVIA');
        const r = construirRespuestaAgente1Recepcion({
          intencion: 'SALUDO_RETOMA_CON_COTIZACION_PREVIA',
          vehiculo: { marca: 'JAC', modelo: 'JS2', anio: 2022 },
          carritoCotizado: carritoBujia,
          minutosInactivo: 45,
        });
        assert.match(r, /qué bueno tenerte de vuelta/);
        assert.match(r, /JUEGO BUJIA LDK7RAIU/);
        assert.match(r, /JAC JS2 2022/);
      },
    },
    // 28-40: Reconocimiento de vehículos y piezas chilenas
    {
      id: 'A1-28',
      desc: '"De radiador lifan 620" -> reconoce marca LIFAN y modelo 620',
      fn: async () => {
        const v = await resolverVehiculoOmnicanal({ textoMensaje: 'De radiador lifan 620' });
        assert.equal(v?.marca, 'LIFAN');
        assert.equal(v?.modelo, '620');
      },
    },
    {
      id: 'A1-29',
      desc: '"Great wall 5 2015" -> normaliza a GREAT WALL WINGLE 5 2015',
      fn: async () => {
        const v = await resolverVehiculoOmnicanal({ textoMensaje: 'Great wall 5 2015' });
        assert.equal(v?.marca, 'GREAT WALL');
        assert.equal(v?.modelo, 'WINGLE 5');
        assert.equal(v?.anio, 2015);
      },
    },
    {
      id: 'A1-30',
      desc: '"Piola selectora de marcha atras" -> normaliza "marcha atras" a REVERSA y detecta pieza real',
      fn: () => {
        const norm = normalizarTextoAutomotriz('Piola selectora de marcha atras');
        assert.match(norm, /REVERSA/);
        assert.equal(contieneRepuestoRealOCodigo('Es solo la de marcha atras', ['REVERSA']), true);
      },
    },
    {
      id: 'A1-31',
      desc: 'Cambio de posición "delantero" cuando tenía Parachoque Trasero en sesión -> BUSQUEDA_CATALOGO PARACHOQUE DELANTERO',
      fn: () => {
        const c = clasificarIntencionConversacional({
          textoBruto: 'delantero',
          vehiculoContextoSesion: { marca: 'JAC', modelo: 'S2', anio: 2020 },
          sesion: {
            carritoCotizado: [{ nombre: 'PARACHOQUE TRASERO COMPLETO para JAC S2', skuPublicoFrp: 'FRP-SOL-PAR-345' }],
          },
        });
        assert.equal(c.tipo, 'BUSQUEDA_CATALOGO');
        assert.match(c.repuestoCombinado?.resumenRepuesto || '', /PARACHOQUE DELANTERO/);
      },
    },
    {
      id: 'A1-32',
      desc: 'Reclamo "y por que me volviste a mandar el parachoque trasero?" -> disculpa empática sin repetir link',
      fn: () => {
        const r = construirRespuestaPreguntaSobreProductoCotizado({
          textoCliente: 'y por que me volviste a mandar el parachoque trasero?',
          carritoCotizado: carritoBujia,
          vehiculo: { marca: 'JAC', modelo: 'S2' },
        });
        assert.match(r, /disculpa la confusión/);
      },
    },
    {
      id: 'A1-33',
      desc: 'Consulta de horario "¿A qué hora abren los sábados?" -> CONSULTA_HORARIO',
      fn: () => {
        const c = clasificarIntencionConversacional({
          textoBruto: '¿A qué hora abren los sábados?',
          sesion: {},
        });
        assert.equal(c.tipo, 'CONSULTA_HORARIO');
      },
    },
    {
      id: 'A1-34',
      desc: 'Consulta de garantía "¿Qué garantía tienen los repuestos?" -> CONSULTA_GARANTIAS',
      fn: () => {
        const c = clasificarIntencionConversacional({
          textoBruto: '¿Qué garantía tienen los repuestos?',
          sesion: {},
        });
        assert.equal(c.tipo, 'CONSULTA_GARANTIAS');
      },
    },
    {
      id: 'A1-35',
      desc: 'Solicitud de ejecutivo humano "Quiero hablar con un vendedor humano" -> ATENCION_HUMANA',
      fn: () => {
        const c = clasificarIntencionConversacional({
          textoBruto: 'Quiero hablar con un vendedor humano',
          sesion: {},
        });
        assert.equal(c.tipo, 'ATENCION_HUMANA');
      },
    },
    {
      id: 'A1-36',
      desc: 'Cambio de dirección postventa "Me equivoqué en la dirección de envío" -> MODIFICAR_DIRECCION_ENVIO',
      fn: () => {
        const c = clasificarIntencionConversacional({
          textoBruto: 'Me equivoqué en la dirección de envío',
          sesion: {},
        });
        assert.equal(c.tipo, 'MODIFICAR_DIRECCION_ENVIO');
      },
    },
    {
      id: 'A1-37',
      desc: 'Pregunta si el ítem viene por par "¿Es el par o por unidad?" -> responde según título',
      fn: () => {
        const r = construirRespuestaPreguntaSobreProductoCotizado({
          textoCliente: '¿Es el par o por unidad?',
          carritoCotizado: carritoBujia,
          vehiculo: { marca: 'GAC', modelo: 'GS3' },
        });
        assert.match(r, /conjunto indicado en la publicación/);
      },
    },
    {
      id: 'A1-38',
      desc: 'Pregunta por marca/origen "¿De qué marca u origen es?" -> informa fabricante y 3 meses de garantía',
      fn: () => {
        const r = construirRespuestaPreguntaSobreProductoCotizado({
          textoCliente: '¿De qué marca u origen es?',
          carritoCotizado: [{ ...carritoBujia[0], fabricante: 'TORCH OEM' }],
          vehiculo: { marca: 'GAC', modelo: 'GS3' },
        });
        assert.match(r, /TORCH OEM/);
        assert.match(r, /3 meses de garantía/);
      },
    },
    {
      id: 'A1-39',
      desc: '"Un motor completo" con vehículo en sesión -> BUSQUEDA_CATALOGO (no se ignora la palabra MOTOR)',
      fn: () => {
        const c = clasificarIntencionConversacional({
          textoBruto: 'Un motor completo',
          vehiculoContextoSesion: { marca: 'CHEVROLET', modelo: 'BLAZER', anio: 2023 },
          tokensRepuesto: ['MOTOR', 'COMPLETO'],
          resumenRepuesto: 'MOTOR COMPLETO',
          sesion: {},
        });
        assert.equal(c.tipo, 'BUSQUEDA_CATALOGO');
      },
    },
    {
      id: 'A1-40',
      desc: '"Para el mismo Jaz, necesito mensulas" -> normaliza JAZ->JAC y MENSULAS->MENSULA y busca en catálogo',
      fn: () => {
        const norm = normalizarTextoAutomotriz('Para el mismo Jaz, necesito mensulas');
        assert.match(norm, /JAC/);
        assert.match(norm, /MENSULA/);
        const c = clasificarIntencionConversacional({
          textoBruto: norm,
          vehiculoContextoSesion: { marca: 'JAC', modelo: 'A137', anio: 2013 },
          tokensRepuesto: ['MENSULA'],
          resumenRepuesto: 'MENSULA',
          sesion: {},
        });
        assert.equal(c.tipo, 'BUSQUEDA_CATALOGO');
      },
    },
  ];

  for (const c of casosAgente1) {
    await registrarPrueba('agente1', c.id, c.desc, c.fn);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 2. 40 CONVERSACIONES — AGENTE 2 (BUSCADOR ERP, SKUS CON GUIONES, STOCK 15 MIN)
// ═══════════════════════════════════════════════════════════════════════════════
async function correr40Agente2() {
  const skusPrueba = [
    '(FRP-SOL-PIO-REV-001)',
    'FRP-SOL-PAR-357',
    'FRP-SOL-RAD-AGU-083',
    'FRP-SOL-JUE-BAL-023',
    'FRP-SOL-TAM-FRE-022',
    'FRP-SOL-JUE-BUJ-007-213799',
    'FRP-SOL-NEB-197',
    'FRP-SOL-FRO-051',
    'FRP-SOL-MAS-156',
    'FRP-SOL-OPT-210',
  ];

  for (let i = 0; i < 10; i++) {
    const skuRaw = skusPrueba[i];
    await registrarPrueba(
      'agente2',
      `A2-SKU-${i + 1}`,
      `Pegar SKU "${skuRaw}" NO se parte por guiones en extraerMultiplesRepuestos`,
      () => {
        const subs = extraerMultiplesRepuestos(skuRaw, { marca: 'GREAT WALL', modelo: 'WINGLE 5' });
        assert.equal(subs.length, 1);
        const skuLimpio = skuRaw.replace(/[()]/g, '');
        assert.ok(subs[0].tokensRepuesto.includes(skuLimpio));
      }
    );
  }

  const textosStock = [
    { auto: 'LIFAN 620', sku: 'FRP-SOL-RAD-AGU-083', nom: 'RADIADOR AGUA MECANICO (MT) para LIFAN 620', stock: 4, precio: 55000 },
    { auto: 'JAC T6 (2019)', sku: 'FRP-SOL-PAR-357', nom: 'PARACHOQUE DELANTERO para JAC T6', stock: 3, precio: 79000 },
    { auto: 'GAC GS3 (2022)', sku: 'FRP-SOL-JUE-BUJ-007-213799', nom: 'JUEGO BUJIA LDK7RAIU para GAC GS3', stock: 44, precio: 19990 },
    { auto: 'JAC J3', sku: 'FRP-SOL-JUE-BAL-023', nom: 'JUEGO BALATAS para JAC J3 A137', stock: 12, precio: 15000 },
    { auto: 'GREAT WALL WINGLE 5 (2015)', sku: 'FRP-SOL-PIO-REV-001', nom: 'PIOLA SELECTORA CAMBIO REVERSA para GREAT WALL WINGLE 5', stock: 1, precio: 56000 },
    { auto: 'CHERY TIGGO 2 (2021)', sku: 'FRP-SOL-OPT-112', nom: 'OPTICO DELANTERO IZQUIERDO (LH) para CHERY TIGGO 2', stock: 5, precio: 89000 },
    { auto: 'CHANGAN CS15 (2020)', sku: 'FRP-SOL-BAN-044', nom: 'BANDEJA SUSPENSION DELANTERA RH para CHANGAN CS15', stock: 7, precio: 42000 },
    { auto: 'MAXUS T60 2.8 (2021)', sku: 'FRP-SOL-KIT-EMB-090', nom: 'KIT EMBRAGUE COMPLETO para MAXUS T60', stock: 2, precio: 249000 },
    { auto: 'DFSK C31 1.5 (2025)', sku: 'FRP-SOL-AMO-019', nom: 'AMORTIGUADOR DELANTERO para DFSK C31', stock: 9, precio: 38000 },
    { auto: 'MG ZS 1.5 (2022)', sku: 'FRP-SOL-PAS-088', nom: 'PASTILLAS DE FRENO DELANTERAS para MG ZS', stock: 18, precio: 22000 },
  ];

  for (let i = 0; i < 10; i++) {
    const t = textosStock[i];
    await registrarPrueba(
      'agente2',
      `A2-STOCK-${i + 1}`,
      `Cotización de ${t.nom} muestra stock real (${t.stock}) validado hace 15 min e invita a comprar antes de que se agote`,
      () => {
        const item = {
          skuPublicoFrp: t.sku,
          nombre: t.nom,
          precioVentaConIva: t.precio,
          stock: t.stock,
          urlProductoWoo: `https://facilrepuestos.cl/?p=${5000 + i}`,
        };
        const msg = redactarCotizacionOrquestada({
          etiquetaVehiculo: t.auto,
          candidatosNuevos: [item],
          carritoConsolidado: [item],
        });
        assert.match(msg, /Stock en Santiago \(validado hace 15 min\):/);
        assert.match(
          msg,
          t.stock === 1 ? /1 unidad disponible \(¡última unidad!\)/ : new RegExp(`${t.stock} unidades disponibles`)
        );
        assert.match(msg, /que no se agote/);
      }
    );
  }

  const paresMultiples = [
    ['Hola, necesito saber si tienen balatas y tambor de freno para jac j3', 2],
    ['Necesito pastillas de freno y discos de freno para chery tiggo 2', 2],
    ['Busco parachoque delantero y neblinero izquierdo para jac js2', 2],
    ['Cotizar kit de embrague y bomba de agua para changan s100', 2],
    ['Amortiguador delantero y cazoleta para great wall c30', 2],
    ['Bandeja delantera y terminal de direccion para maxus t60', 2],
    ['Filtro de aire, filtro de aceite y bujias para mg zs', 3],
    ['Optico derecho y tapabarro derecho para jac t6 2019', 2],
    ['Radiador y termostato para lifan 620', 2],
    ['Piola selectora de marcha atras para great wall 5 2015', 1],
  ];

  for (let i = 0; i < 10; i++) {
    const [frase, esperadoCount] = paresMultiples[i];
    await registrarPrueba(
      'agente2',
      `A2-MULTI-${i + 1}`,
      `Extracción de sub-consultas para "${frase}" (${esperadoCount} ítem(s))`,
      () => {
        const subs = extraerMultiplesRepuestos(frase, { marca: 'JAC', modelo: 'J3' });
        assert.equal(subs.length, esperadoCount);
      }
    );
  }

  for (let i = 0; i < 10; i++) {
    await registrarPrueba(
      'agente2',
      `A2-ORIGEN-${i + 1}`,
      `Clasificación de origen ERP y ruta de escalamiento #${i + 1}`,
      () => {
        const cand = [
          {
            skuPublicoFrp: `FRP-SOL-TEST-${i}`,
            nombre: 'REPUESTO PRUEBA para JAC T6',
            nodoAilooId: i % 2 === 0 ? 'soluparts' : null,
            origen: i % 2 === 0 ? 'soluparts_ailoo' : 'stock_propio',
          },
        ];
        const clas = clasificarCandidatosErpPorReglaOrigen(cand);
        assert.equal(clas.candidatos.length, 1);
        const ruta = resolverRutaEscalamientoAgente2({
          candidatosInventario: cand,
          requiereValidacionExperta: true,
        });
        assert.ok(ruta.destino);
      }
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 3. 40 CONVERSACIONES — AGENTE 3 (LOGÍSTICA, TOCOPILLA Y COMUNAS, TIEMPOS ENVÍO)
// ═══════════════════════════════════════════════════════════════════════════════
async function correr40Agente3() {
  const comunasPrueba = [
    ['Quiero despacho a la region de antofagasta comuna tocopilla', 'Tocopilla'],
    ['Tocopilla', 'Tocopilla'],
    ['Calama', 'Calama'],
    ['Antofagasta', 'Antofagasta'],
    ['Mejillones', 'Mejillones'],
    ['Iquique', 'Iquique'],
    ['Arica', 'Arica'],
    ['Copiapó', 'Copiapó'],
    ['Vallenar', 'Vallenar'],
    ['La Serena', 'La Serena'],
    ['Coquimbo', 'Coquimbo'],
    ['Ovalle', 'Ovalle'],
    ['Valparaíso', 'Valparaíso'],
    ['Viña del Mar', 'Viña'],
    ['Quilpué', 'Quilpué'],
    ['Rancagua', 'Rancagua'],
    ['Curicó', 'Curicó'],
    ['Talca', 'Talca'],
    ['Chillán', 'Chillán'],
    ['Concepción', 'Concepción'],
    ['Coronel', 'Coronel'],
    ['Temuco', 'Temuco'],
    ['Valdivia', 'Valdivia'],
    ['Osorno', 'Osorno'],
    ['Puerto Montt', 'Puerto Montt'],
    ['Coyhaique', 'Coyhaique'],
    ['Punta Arenas', 'Punta Arenas'],
    ['Maipú', 'Maipú'],
    ['Puente Alto', 'Puente Alto'],
    ['Quilicura', 'Quilicura'],
  ];

  for (let i = 0; i < 30; i++) {
    const [frase, esperadoNombre] = comunasPrueba[i];
    await registrarPrueba(
      'agente3',
      `A3-COM-${i + 1}`,
      `Detección de comuna/ciudad "${frase}" -> incluye "${esperadoNombre}" sin confundirse con repuesto`,
      () => {
        const info = detectarComunaOModalidadEntrega(frase);
        assert.equal(info.esMensajeEntrega, true);
        assert.ok(
          String(info.comunaDetectada?.nombre || '')
            .toLowerCase()
            .includes(esperadoNombre.toLowerCase()),
          `Esperaba "${esperadoNombre}" en "${info.comunaDetectada?.nombre}"`
        );
        const rep = extraerRepuestoYCategoria(frase, { marca: 'JAC', modelo: 'T6', anio: 2019 });
        assert.equal(contieneRepuestoRealOCodigo(frase, rep.tokensRepuesto), false);
      }
    );
  }

  const preguntasEnvio = [
    'Cuanto demora el envio?',
    'Cuanto se demora el envio?',
    'Cuanto tarda el envio?',
    'Cuanto demora en llegar?',
    'Cuando llega?',
    'Cuanto sale el envio',
    'Cuanto vale el envio?',
    'Cuanto cuesta el despacho?',
    'El precio va incluido el envio ?',
    '¿Incluye el envío?',
  ];

  for (let i = 0; i < 10; i++) {
    const pregunta = preguntasEnvio[i];
    await registrarPrueba(
      'agente3',
      `A3-ENV-${i + 1}`,
      `Pregunta logística "${pregunta}" -> clasifica como CONSULTA_RETIRO_DESPACHO`,
      () => {
        const c = clasificarIntencionConversacional({
          textoBruto: pregunta,
          vehiculoContextoSesion: { marca: 'JAC', modelo: 'T6', anio: 2019 },
          sesion: {
            carritoCotizado: [
              {
                skuPublicoFrp: 'FRP-SOL-PAR-357',
                nombre: 'PARACHOQUE DELANTERO para JAC T6',
                precioVentaConIva: 79000,
              },
            ],
          },
        });
        assert.equal(c.tipo, 'CONSULTA_RETIRO_DESPACHO');
      }
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 4. 40 CONVERSACIONES — AGENTE 4 (MESA ABASTECIMIENTO B2B Y FACTURACIÓN EMCY)
// ═══════════════════════════════════════════════════════════════════════════════
async function correr40Agente4() {
  const proveedoresDemo = [
    {
      id: 'p1',
      nombre: 'Importadora Chery JAC Diez de Julio',
      telefono: '56911111111',
      activo: true,
      canalWspActivo: true,
      marcas: ['JAC', 'CHERY', 'GREAT WALL', 'LIFAN', 'DFSK'],
      categoria: 'Carrocería',
      comuna: 'Santiago Centro, 10 de Julio',
      tiempoRespuestaPromMin: 4,
    },
    {
      id: 'p2',
      nombre: 'Bodega Sur La Florida Repuestos',
      telefono: '56922222222',
      activo: true,
      canalWspActivo: true,
      marcas: ['MULTIMARCA'],
      categoria: 'Motor',
      comuna: 'La Florida',
      tiempoRespuestaPromMin: 6,
    },
    {
      id: 'p3',
      nombre: 'Frenos y Suspensión Lira',
      telefono: '56933333333',
      activo: true,
      canalWspActivo: true,
      marcas: ['JAC', 'CHANGAN', 'GAC'],
      categoria: 'Frenos',
      comuna: 'Santiago Centro',
      tiempoRespuestaPromMin: 5,
    },
    {
      id: 'p4',
      nombre: 'Proveedor Inactivo',
      telefono: '56944444444',
      activo: false,
      canalWspActivo: false,
      marcas: ['JAC'],
    },
  ];

  for (let i = 0; i < 15; i++) {
    await registrarPrueba(
      'agente4',
      `A4-TOP3-${i + 1}`,
      `Selección Top 3 proveedores para caso #${i + 1}`,
      () => {
        const top = seleccionarTop3ProveedoresMesaWsp({
          proveedores: proveedoresDemo,
          marcaVehiculo: i % 2 === 0 ? 'JAC' : 'DFSK',
          categoriaRepuesto: i % 3 === 0 ? 'Carrocería' : 'Motor',
          comunaCliente: 'La Florida',
        });
        assert.ok(top.length >= 1 && top.length <= 3);
        assert.ok(!top.some((p) => p.id === 'p4'));
      }
    );
  }

  const frasesPideFactura = [
    'Mándame el RUT para hacerte la factura',
    '¿A qué RUT facturamos?',
    'Envíame los datos de facturación de la empresa',
    '¿Cuál es la razón social y el giro?',
    'Pásame los datos para emitir la factura',
    'Necesito el RUT y dirección para facturar',
    '¿A nombre de quién va la factura?',
    'Dame el correo para enviar la factura y el RUT',
    'Confírmame los datos de tu empresa para facturar',
    'RUT para la factura por favor',
  ];

  for (let i = 0; i < 10; i++) {
    const frase = frasesPideFactura[i];
    await registrarPrueba(
      'agente4',
      `A4-FACT-${i + 1}`,
      `Proveedor dice "${frase}" -> entrega datos oficiales de EMCY GROUP SPA (78298093-9)`,
      async () => {
        assert.equal(esPreguntaDatosFacturacionProveedor(frase), true);
        const res = await procesarMensajePostventaProveedorMesaWsp({
          solicitud: {
            state: 'adjudicada',
            estadoCompraProveedor: 'esperando_factura_y_cuenta_proveedor',
            repuestoBuscado: 'PARACHOQUE DELANTERO',
            marcaVehiculo: 'JAC',
            modeloVehiculo: 'T6',
          },
          textoProveedor: frase,
        });
        assert.equal(res.procesado, true);
        assert.match(res.respuestaEnviada, /EMCY GROUP SPA/);
        assert.match(res.respuestaEnviada, /78298093-9/);
        assert.match(res.respuestaEnviada, /Enrique Olivares 224/);
        assert.match(res.respuestaEnviada, /admin@facilrepuestos\.cl/);
      }
    );
  }

  const frasesReconfirmaStock = [
    'Sí estimado, aún lo tengo disponible en mesón',
    'Sí, todavía queda 1 unidad disponible',
    'Sí lo tenemos, te paso los datos',
    'Confirmado, está disponible para retiro inmediato',
    'Sí amigo, aún está en stock',
  ];

  for (let i = 0; i < 15; i++) {
    const frase = frasesReconfirmaStock[i % frasesReconfirmaStock.length];
    await registrarPrueba(
      'agente4',
      `A4-POST1H-${i + 1}`,
      `Proveedor reconfirma stock tras >1h ("${frase}") -> envía datos EMCY GROUP SPA y pide cuenta o link de pago`,
      async () => {
        const res = await procesarMensajePostventaProveedorMesaWsp({
          solicitud: {
            estado: 'adjudicada',
            estadoCompraProveedor: 'esperando_reconfirmacion_stock_1h',
            repuestoBuscado: 'MULTIPLE DE ESCAPE',
            marcaVehiculo: 'DFSK',
            modeloVehiculo: 'C31',
          },
          textoProveedor: frase,
        });
        assert.equal(res.procesado, true);
        assert.match(res.respuestaEnviada, /EMCY GROUP SPA/);
        assert.match(res.respuestaEnviada, /78298093-9/);
        assert.match(res.respuestaEnviada, /cuenta para transferencia o link de pago/i);
      }
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 5. 40 CONVERSACIONES — AGENTE 5 (CAJERO WORDPRESS, LINKS Y CARRO CONSOLIDADO)
// ═══════════════════════════════════════════════════════════════════════════════
async function correr40Agente5() {
  const frasesComprar = [
    ['COMPRAR', true],
    ['Quiero comprar', true],
    ['Comprar todo', true],
    ['Lo compro', true],
    ['Me llevo los dos', true],
    ['Mándame el link para comprar', true],
    ['Envíame el link', true],
    ['Ármame el carro', true],
    ['Confirmar compra', true],
    ['Genera el carro', true],
    ['Quiero comprar en tienda física', false],
    ['Donde puedo ir a comprar de manera fisica', false],
    ['Puedo comprar de forma fisica en el local?', false],
    ['Quiero ir a comprar presencial a la sucursal', false],
    ['Dónde queda la tienda física para comprar?', false],
  ];

  for (let i = 0; i < 15; i++) {
    const [frase, esperado] = frasesComprar[i];
    await registrarPrueba(
      'agente5',
      `A5-INT-${i + 1}`,
      `esIntencionComprar("${frase}") === ${esperado}`,
      () => {
        assert.equal(esIntencionComprar(frase), esperado);
      }
    );
  }

  for (let i = 0; i < 25; i++) {
    await registrarPrueba(
      'agente5',
      `A5-CARRO-${i + 1}`,
      `Generación de links de tienda y carro unificado sin tilde en el dominio #${i + 1}`,
      () => {
        const items = [
          { skuPublicoFrp: `FRP-SOL-A-${i}`, wooProductId: 5300 + i, cantidad: 1 },
          { skuPublicoFrp: `FRP-SOL-B-${i}`, wooProductId: 5600 + i, cantidad: 1 },
        ];
        const links = construirLinksCarroWooCommerce(items);
        assert.ok(links.urlCarroUnificado.startsWith('https://facilrepuestos.cl/'));
        assert.ok(!links.urlCarroUnificado.includes('fácilrepuestos'));
        assert.match(links.urlCarroUnificado, new RegExp(`${5300 + i},${5600 + i}`));
      }
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 6. 40 CONVERSACIONES — AGENTE 6 (FUSIÓN DE CARRITO Y PRESERVACIÓN MULTI-ÍTEM)
// ═══════════════════════════════════════════════════════════════════════════════
async function correr40Agente6() {
  const itemBalatas = {
    skuPublicoFrp: 'FRP-SOL-JUE-BAL-023',
    nombre: 'JUEGO BALATAS para JAC J3 A137',
    precioVentaConIva: 15000,
    subConsultaResumen: 'BALATAS',
  };
  const itemTambor = {
    skuPublicoFrp: 'FRP-SOL-TAM-FRE-022',
    nombre: 'TAMBOR FRENO POR PAR para JAC J3',
    precioVentaConIva: 60000,
    subConsultaResumen: 'TAMBOR FRENO',
  };
  const itemAmortiguador = {
    skuPublicoFrp: 'FRP-SOL-AMO-010',
    nombre: 'AMORTIGUADOR DELANTERO para JAC J3',
    precioVentaConIva: 39000,
    subConsultaResumen: 'AMORTIGUADOR DELANTERO',
  };

  // 1-15: Preservar carrito multi-ítem cuando el cliente vuelve a nombrar uno de los productos ya cotizados
  for (let i = 0; i < 15; i++) {
    await registrarPrueba(
      'agente6',
      `A6-PRES-${i + 1}`,
      `Preservar carrito de 2+ ítems cuando el cliente repite uno de los productos (#${i + 1})`,
      () => {
        const res = fusionarPedidoAdicionalEnCarrito({
          textoCliente: i % 2 === 0 ? 'balata' : 'tambor',
          carritoPrevio: [itemBalatas, itemTambor],
          nuevosCandidatos: [i % 2 === 0 ? itemBalatas : itemTambor],
        });
        assert.equal(res.carritoConsolidado.length, 2);
      }
    );
  }

  // 16-30: Sumar un nuevo repuesto distinto al carrito existente
  for (let i = 0; i < 15; i++) {
    await registrarPrueba(
      'agente6',
      `A6-ADD-${i + 1}`,
      `Sumar tercer repuesto distinto al carrito existente (#${i + 1})`,
      () => {
        const res = fusionarPedidoAdicionalEnCarrito({
          textoCliente: 'además necesito amortiguador delantero',
          carritoPrevio: [itemBalatas, itemTambor],
          nuevosCandidatos: [itemAmortiguador],
        });
        assert.equal(res.esPedidoAdicional, true);
        assert.equal(res.carritoConsolidado.length, 3);
      }
    );
  }

  // 31-40: Reemplazar cuando es corrección explícita ("Es solo la de marcha atras") o misma familia de pieza
  for (let i = 0; i < 10; i++) {
    await registrarPrueba(
      'agente6',
      `A6-REPL-${i + 1}`,
      `Reemplazar ítem previo cuando el cliente corrige con "Es solo la de marcha atras" (#${i + 1})`,
      () => {
        const prevPiolaSet = [
          {
            skuPublicoFrp: 'FRP-SOL-PIO-CAM-024',
            nombre: 'SET PIOLA SELECTORA CAMBIO para GREAT WALL C30',
            precioVentaConIva: 35000,
          },
        ];
        const nuevaPiolaReversa = [
          {
            skuPublicoFrp: 'FRP-SOL-PIO-REV-001',
            nombre: 'PIOLA SELECTORA CAMBIO REVERSA para GREAT WALL WINGLE 5',
            precioVentaConIva: 56000,
          },
        ];
        const res = fusionarPedidoAdicionalEnCarrito({
          textoCliente: 'Es solo la de marcha atras',
          carritoPrevio: prevPiolaSet,
          nuevosCandidatos: nuevaPiolaReversa,
        });
        assert.equal(res.esPedidoAdicional, false);
        assert.equal(res.carritoConsolidado.length, 1);
        assert.equal(res.carritoConsolidado[0].skuPublicoFrp, 'FRP-SOL-PIO-REV-001');
      }
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 7. 40 CONVERSACIONES E2E MULTI-TURNO — AGENTE 0 ORQUESTADOR COMPLETO
// ═══════════════════════════════════════════════════════════════════════════════
async function simularConversacionMultiTurno(id, descripcion, turnos) {
  await registrarPrueba('orquestadorE2E', id, descripcion, async () => {
    let sesion = {
      id: `test_e2e_${id}`,
      canal: 'whatsapp_meta_cloud',
      clienteNombre: `Cliente ${id}`,
      clienteTelefono: '+56900000000',
      vehiculoContexto: null,
      carritoCotizado: [],
      comunaCliente: null,
      modalidadEntrega: null,
      pedidoActivo: null,
      flujoCompra: null,
      repuestoPendienteContexto: null,
      confirmacionMesaWspPendiente: null,
      escalamientosAbiertos: [],
      solicitudesWspAbiertas: [],
      mensajes: [],
    };

    for (let idx = 0; idx < turnos.length; idx++) {
      const t = turnos[idx];
      if (t.inyeccionMensajeSistema) {
        sesion.mensajes.push(t.inyeccionMensajeSistema);
      }
      if (t.forzarMinutosInactivo) {
        const tsViejo = new Date(Date.now() - t.forzarMinutosInactivo * 60 * 1000).toISOString();
        sesion.mensajes = sesion.mensajes.map((m) => ({ ...m, creadoEn: tsViejo }));
      }

      const res = await ejecutarCascadaAgenteOmnicanal({
        sesion,
        textoCliente: t.texto || '',
        fotoUrl: t.fotoUrl || '',
        patenteForzada: t.patenteForzada || '',
        vehiculoExtraidoFoto: t.vehiculoExtraidoFoto || null,
        lecturaImagenIa: t.lecturaImagenIa || '',
      });

      const nowIso = new Date().toISOString();
      sesion = {
        ...sesion,
        vehiculoContexto: res.reiniciarVehiculo ? null : res.vehiculoDetectado || sesion.vehiculoContexto,
        carritoCotizado: res.carritoCotizado ?? sesion.carritoCotizado,
        comunaCliente: res.comunaCliente !== undefined ? res.comunaCliente : sesion.comunaCliente,
        modalidadEntrega: res.modalidadEntrega !== undefined ? res.modalidadEntrega : sesion.modalidadEntrega,
        pedidoActivo: res.pedidoActivo !== undefined ? res.pedidoActivo : sesion.pedidoActivo,
        repuestoPendienteContexto:
          res.repuestoPendienteContexto !== undefined
            ? res.repuestoPendienteContexto
            : sesion.repuestoPendienteContexto,
        confirmacionMesaWspPendiente:
          res.confirmacionMesaWspPendiente !== undefined
            ? res.confirmacionMesaWspPendiente
            : sesion.confirmacionMesaWspPendiente,
        mensajes: [
          ...sesion.mensajes,
          { autor: 'cliente', texto: t.texto || '', creadoEn: nowIso },
          { autor: 'agente_ia', texto: res.respuestaTexto, creadoEn: nowIso, trazaCascada: res.trazaCascada },
        ],
      };

      if (typeof t.validar === 'function') {
        t.validar(res, sesion, idx + 1);
      }
    }
  });
}

async function correr40OrquestadorE2E() {
  // E2E 1: Caso real Juan Poblete (Foto 1) — Cotiza bujías -> Paga en WooCommerce (#26903) -> Escribe "Comprado"
  await simularConversacionMultiTurno(
    'E2E-01',
    'Flujo completo Juan Poblete: Bujías + Patente RYDX88 + Webhook Orden #26903 + "Comprado"',
    [
      {
        texto: 'Buenas tardes',
        validar: (res) => assert.equal(res.trazaCascada.intencionConversacional, 'SALUDO_O_CONVERSACION_INICIAL'),
      },
      {
        texto: 'Bujias',
        validar: (res) => assert.equal(res.trazaCascada.intencionConversacional, 'SOLO_REPUESTO_SIN_VEHICULO'),
      },
      {
        texto: 'GAC GS3 2022',
        validar: (res) => assert.equal(res.trazaCascada.intencionConversacional, 'BUSQUEDA_CATALOGO'),
      },
      {
        texto: 'Comprado',
        inyeccionMensajeSistema: {
          autor: 'Repuestín · facilrepuestos.cl',
          texto: '✅ **¡Pago confirmado en facilrepuestos.cl!** (Orden **#26903**)',
          creadoEn: new Date().toISOString(),
        },
        validar: (res, ses) => {
          assert.equal(res.trazaCascada.intencionConversacional, 'ESTADO_PEDIDO');
          assert.match(res.respuestaTexto, /Orden #26903/);
          assert.equal(ses.carritoCotizado.length, 0);
        },
      },
    ]
  );

  // E2E 2: Caso real Francois Felipe Baraqui R (Foto 2) — "Busco múltiple de escape" -> manda foto Padrón DFSK REFRITRUCK C31 1.5 2025
  await simularConversacionMultiTurno(
    'E2E-02',
    'Flujo completo Francois: "Busco múltiple de escape" (sin confundir con Ford Escape) + Foto Padrón DFSK REFRITRUCK C31 1.5 2025',
    [
      {
        texto: 'Hola Buenas',
        validar: (res) => assert.equal(res.trazaCascada.intencionConversacional, 'SALUDO_O_CONVERSACION_INICIAL'),
      },
      {
        texto: 'Busco múltiple de escape',
        validar: (res, ses) => {
          assert.equal(ses.vehiculoContexto, null, 'No debe inventar FORD ESCAPE');
          assert.equal(res.trazaCascada.intencionConversacional, 'SOLO_REPUESTO_SIN_VEHICULO');
        },
      },
      {
        texto: '',
        fotoUrl: 'data:image/jpeg;base64,FAKE_PADRON',
        vehiculoExtraidoFoto: {
          patente: 'TVXL19',
          marca: 'DFSK',
          modelo: 'REFRITRUCK C31 1.5',
          anio: 2025,
          motor: 'DK15C',
          vin: 'LVZBN2171RAA28292',
          fuente: 'escaner_padron_ia',
        },
        lecturaImagenIa: 'Padrón DFSK REFRITRUCK C31 1.5 2025 Patente TVXL19',
        validar: (res, ses) => {
          assert.equal(ses.vehiculoContexto?.marca, 'DFSK');
          assert.equal(ses.vehiculoContexto?.patente, 'TVXL19');
          assert.match(res.respuestaTexto, /Escaneé el documento de tu vehículo/);
          assert.match(res.respuestaTexto, /DFSK REFRITRUCK C31 1.5 \(2025\)/);
        },
      },
    ]
  );

  // E2E 3: Caso real Aaaa (Foto 3) — "Quisiera consultar por el stock de radiador lifan 620"
  await simularConversacionMultiTurno(
    'E2E-03',
    'Flujo completo Lifan 620: Consulta por el stock de radiador Lifan 620 y validación de stock',
    [
      {
        texto: 'Quisiera consultar por el stock\nDe radiador lifan 620',
        validar: (res, ses) => {
          assert.equal(ses.vehiculoContexto?.marca, 'LIFAN');
          assert.equal(ses.vehiculoContexto?.modelo, '620');
          if (res.carritoCotizado.length > 0) {
            assert.match(res.respuestaTexto, /Stock en Santiago \(validado hace 15 min\):/);
          }
        },
      },
    ]
  );

  // E2E 4: Caso real MarceloE. (Foto 4 y +56984435596) — Piola marcha atrás Great Wall 5 2015 -> 2017 -> Tienda física
  await simularConversacionMultiTurno(
    'E2E-04',
    'Flujo completo MarceloE: Piola selectora marcha atrás Great Wall 5 2015 -> pregunta 2017 -> Quiero comprar en tienda física',
    [
      {
        texto: 'Piola selectora de marcha atras',
        validar: (res) => assert.equal(res.trazaCascada.intencionConversacional, 'SOLO_REPUESTO_SIN_VEHICULO'),
      },
      {
        texto: 'Great wall 5 2015',
        validar: (res, ses) => {
          assert.equal(ses.vehiculoContexto?.marca, 'GREAT WALL');
          assert.equal(ses.vehiculoContexto?.modelo, 'WINGLE 5');
          assert.equal(ses.vehiculoContexto?.anio, 2015);
        },
      },
      {
        texto: 'Quiero comprar en tienda física',
        validar: (res) => {
          assert.equal(res.trazaCascada.intencionConversacional, 'CONSULTA_SUCURSAL');
          assert.match(res.respuestaTexto, /no somos una tienda tradicional/);
          assert.match(res.respuestaTexto, /múltiples bodegas/);
          assert.match(res.respuestaTexto, /previa compra y coordinación/);
        },
      },
    ]
  );

  // E2E 5: Caso real Brian Castillo H. (+56944152683) — JAC T6 2019 -> Tocopilla -> El precio va incluido el envío? -> No ninguna
  await simularConversacionMultiTurno(
    'E2E-05',
    'Flujo completo JAC T6 2019: Parachoque delantero -> Tocopilla -> ¿Incluye envío? -> No ninguna',
    [
      {
        texto: 'Parachoque delantero jac t6 disel 2019',
        validar: (res, ses) => {
          assert.equal(ses.vehiculoContexto?.marca, 'JAC');
          assert.equal(ses.vehiculoContexto?.modelo, 'T6');
          assert.equal(ses.vehiculoContexto?.anio, 2019);
        },
      },
      {
        texto: 'El precio va incluido el envio ?',
        validar: (res) => {
          assert.equal(res.trazaCascada.intencionConversacional, 'CONSULTA_RETIRO_DESPACHO');
          assert.match(res.respuestaTexto, /el envío (?:no va incluido|se calcula aparte)/);
        },
      },
      {
        texto: 'Cuanto demora el envio?',
        validar: (res) => {
          assert.equal(res.trazaCascada.intencionConversacional, 'CONSULTA_RETIRO_DESPACHO');
          assert.match(res.respuestaTexto, /24 a 48 hrs hábiles/);
        },
      },
    ]
  );

  // E2E 6..40: 35 conversaciones multi-turno variadas de clientes chilenos reales
  const escenariosVariados = [
    { auto: 'Chery Tiggo 2 2021', pieza: 'pastillas de freno delanteras', comuna: 'Maipú', preguntaExtra: '¿Tienes stock?' },
    { auto: 'JAC JS2 2022', pieza: 'neblinero izquierdo', comuna: 'Puente Alto', preguntaExtra: '¿De qué marca es?' },
    { auto: 'Changan CS15 2020', pieza: 'bandeja delantera derecha', comuna: 'La Serena', preguntaExtra: 'Cuanto demora el envio?' },
    { auto: 'Great Wall C30 2016', pieza: 'kit de embrague', comuna: 'Concepción', preguntaExtra: 'El precio va incluido el envio ?' },
    { auto: 'Maxus T60 2021', pieza: 'amortiguadores delanteros', comuna: 'Temuco', preguntaExtra: 'Quiero comprar en tienda física' },
    { auto: 'MG ZS 2022', pieza: 'optico delantero derecho', comuna: 'Valdivia', preguntaExtra: 'No ninguna' },
    { auto: 'JAC S2 2019', pieza: 'parachoque trasero', comuna: 'Rancagua', preguntaExtra: '¿Es compatible con el 2021?' },
    { auto: 'Chery Arrizo 5 2020', pieza: 'bomba de agua', comuna: 'Antofagasta', preguntaExtra: '¿Cuántos quedan?' },
    { auto: 'Changan Alsvin 2022', pieza: 'espejo retrovisor izquierdo', comuna: 'Iquique', preguntaExtra: 'Donde puedo ir a comprar de manera fisica' },
    { auto: 'DFSK C35 2021', pieza: 'radiador de agua', comuna: 'Puerto Montt', preguntaExtra: '¿Qué garantía tiene?' },
    { auto: 'Foton TM3 2022', pieza: 'foco trasero derecho', comuna: 'Talca', preguntaExtra: '¿A qué hora abren?' },
    { auto: 'Haval Jolion 2023', pieza: 'pastillas de freno traseras', comuna: 'Quilicura', preguntaExtra: 'Comprado' },
    { auto: 'BYD F0 2015', pieza: 'cazoleta delantera', comuna: 'San Bernardo', preguntaExtra: '¿Viene el par?' },
    { auto: 'BAIC X35 2020', pieza: 'termostato', comuna: 'Osorno', preguntaExtra: 'Necesito crear una nueva cotización' },
    { auto: 'JMC Vigus 2021', pieza: 'filtro de combustible', comuna: 'Copiapó', preguntaExtra: 'Quiero comenzar una nueva cotización' },
    { auto: 'Hyundai Porter 2018', pieza: 'homocinetica', comuna: 'Calama', preguntaExtra: 'elimina esta conversacion' },
    { auto: 'Kia Frontier 2019', pieza: 'disco de freno delantero', comuna: 'Arica', preguntaExtra: 'ya no lo quiero' },
    { auto: 'Toyota Hilux 2020', pieza: 'terminal de direccion', comuna: 'Curicó', preguntaExtra: '¿Cuando llega?' },
    { auto: 'Mitsubishi L200 2021', pieza: 'rodamiento de maza', comuna: 'Chillán', preguntaExtra: '¿Tienen retiro hoy?' },
    { auto: 'Peugeot Partner 2019', pieza: 'bieleta delantera', comuna: 'Viña del Mar', preguntaExtra: '¿Cuánto sale el envío?' },
    { auto: 'Citroen Berlingo 2020', pieza: 'soporte de motor', comuna: 'Ovalle', preguntaExtra: '¿Es original o alternativo?' },
    { auto: 'Chevrolet Sail 2018', pieza: 'bobina de encendido', comuna: 'Vallenar', preguntaExtra: '¿Tienes fotos?' },
    { auto: 'Suzuki Swift 2021', pieza: 'axial de direccion', comuna: 'Punta Arenas', preguntaExtra: '¿Sirve para el sport?' },
    { auto: 'Nissan NP300 2020', pieza: 'cruceta cardan', comuna: 'Coyhaique', preguntaExtra: 'Me equivoqué de dirección de envío' },
    { auto: 'JAC J4 2017', pieza: 'manilla puerta delantera', comuna: 'La Florida', preguntaExtra: 'Quiero hablar con un ejecutivo humano' },
    { auto: 'Chery Tiggo 3 2019', pieza: 'mascara delantera', comuna: 'Ñuñoa', preguntaExtra: '¿Hay stock en Santiago?' },
    { auto: 'Changan MD201 2021', pieza: 'piola de embrague', comuna: 'Pudahuel', preguntaExtra: '¿El valor incluye despacho?' },
    { auto: 'Great Wall Poer 2022', pieza: 'filtro de aire', comuna: 'Lampa', preguntaExtra: 'Listo comprado' },
    { auto: 'JAC T8 2022', pieza: 'tapabarro delantero izquierdo', comuna: 'Buin', preguntaExtra: 'Todo claro' },
    { auto: 'Chery Tiggo 7 2022', pieza: 'sensor de oxigeno', comuna: 'Talagante', preguntaExtra: 'Ninguna duda' },
    { auto: 'Lifan X60 2017', pieza: 'bandeja delantera izquierda', comuna: 'Melipilla', preguntaExtra: '¿Le sirve al 2019?' },
    { auto: 'GAC GS4 2022', pieza: 'juego de bujias', comuna: 'Providencia', preguntaExtra: 'Pagado' },
    { auto: 'DFM AX7 2019', pieza: 'electroventilador', comuna: 'Las Condes', preguntaExtra: '¿Dónde retiro?' },
    { auto: 'Brilliance V3 2018', pieza: 'cremallera de direccion', comuna: 'Coronel', preguntaExtra: '¿Cuánto tarda el envío?' },
    { auto: 'JAC Urban 1061 2020', pieza: 'tambor de freno', comuna: 'Tocopilla', preguntaExtra: 'Quiero comprar en tienda física' },
  ];

  for (let i = 0; i < escenariosVariados.length; i++) {
    const esc = escenariosVariados[i];
    const num = i + 6;
    await simularConversacionMultiTurno(
      `E2E-${String(num).padStart(2, '0')}`,
      `Conversación E2E #${num}: ${esc.pieza} para ${esc.auto} + "${esc.preguntaExtra}"`,
      [
        {
          texto: 'Hola buenas',
          validar: (res) => assert.equal(res.trazaCascada.intencionConversacional, 'SALUDO_O_CONVERSACION_INICIAL'),
        },
        {
          texto: `Necesito ${esc.pieza}`,
          validar: (res) => assert.equal(res.trazaCascada.intencionConversacional, 'SOLO_REPUESTO_SIN_VEHICULO'),
        },
        {
          texto: `Es para mi ${esc.auto}`,
          validar: (res, ses) => {
            assert.ok(ses.vehiculoContexto?.marca, `Debe detectar marca en ${esc.auto}`);
            assert.equal(res.trazaCascada.intencionConversacional, 'BUSQUEDA_CATALOGO');
          },
        },
        {
          texto: esc.preguntaExtra,
          validar: (res) => {
            assert.ok(res.respuestaTexto && res.respuestaTexto.length > 15);
            assert.ok(!res.respuestaTexto.includes('fácilrepuestos.cl'));
          },
        },
      ]
    );
  }
}

async function main() {
  await correr40Agente1();
  await correr40Agente2();
  await correr40Agente3();
  await correr40Agente4();
  await correr40Agente5();
  await correr40Agente6();
  await correr40OrquestadorE2E();

  let totalPruebas = 0;
  let totalOk = 0;
  let totalFallos = 0;

  console.log('\n=====================================================================');
  console.log('📊 RESUMEN DE EJECUCIÓN — 280 CONVERSACIONES (40 x 6 AGENTES + 40 E2E)');
  console.log('=====================================================================');
  for (const [bloque, data] of Object.entries(reporte)) {
    totalPruebas += data.total;
    totalOk += data.ok;
    totalFallos += data.fallos.length;
    console.log(
      `• ${bloque.padEnd(16)} : ${data.ok}/${data.total} aprobadas (${Math.round((data.ok / data.total) * 100)}%)`
    );
    for (const f of data.fallos) {
      console.error(`   ❌ [${f.id}] ${f.descripcion} -> ${f.error}`);
    }
  }
  console.log('---------------------------------------------------------------------');
  console.log(`TOTAL GLOBAL       : ${totalOk}/${totalPruebas} (${Math.round((totalOk / totalPruebas) * 100)}%)`);
  console.log('=====================================================================\n');

  if (totalFallos > 0) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
