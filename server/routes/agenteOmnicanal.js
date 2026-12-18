/**
 * server/routes/agenteOmnicanal.js
 *
 * ETAPA 4 + MEJORAS PRODUCCIÓN LUNA (SOLUPARTS):
 * Cerebro Orquestador del Agente Vendedor Omnicanal (Vista Web Cliente + WhatsApp Meta Clientes)
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 * Ejecuta la cascada completa de FácilRepuestos 2.0 ante cada consulta de cliente final
 * (texto libre, pedido múltiple, patente chilena, transcripción de audio o foto de muestra):
 *
 *   PASO 0 → Normalización Fonética/Ortográfica Automotriz (aprendida de 98 conversaciones reales de Luna:
 *            `DONFEN`/`DFLM` -> `DFM`, `YAC` -> `JAC`, `CHERRY` -> `CHERY`, `EMBRIAGUE` -> `EMBRAGUE`, etc.)
 *            + Detección de Intención de Seguimiento Anti-Spam (evita duplicar tickets cuando el cliente
 *              dice "Espero", "Ok", "Gracias", "¿Aún nada?" y consulta en vivo si el proveedor ya respondió)
 *            + Flujo Conversacional de Comuna (Retiro en Bodega vs Despacho) y Cierre `COMPRAR` (Sandbox sin tarjeta).
 *   PASO 1 → Identificación de Vehículo por Patente (Firestore `vehiculos` + Boostr API + Padrón Real Luna).
 *   PASO 2 → Consulta en Memoria Técnica Aprendida (`conocimiento_aprendido_ia` — Etapa 1).
 *   PASO 3 → Búsqueda Multi-Ítem en Catálogo Unificado Multi-Proveedor (`inventario` — Etapa 2):
 *            • Nodo Enterprise Soluparts (`soluparts_ailoo` -> SKU `FRP-SOL-*`)
 *            • Nodo Enterprise Global (`global_ailoo` -> SKU `FRP-GLB-*`)
 *            • Proveedores Locales ERP (`local` -> SKU `FRP-LOC-*`)
 *            • Adjudicaciones previas de WhatsApp (`wsp` -> SKU `FRP-WSP-*`)
 *   PASO 4 → Decisión inteligente de cascada (soporta Stock Parcial en pedidos múltiples):
 *            A) `cotizacion_directa`: Hay stock y certeza -> Cotiza al instante, arma carrito y ofrece Retiro/Despacho.
 *            B) `cotizacion_parcial_con_mesa_wsp`: En pedidos de 2+ repuestos, cotiza de inmediato los que tienen stock
 *               y envía SOLO los faltantes a la Mesa WhatsApp (Etapa 3) sin frenar la venta parcial.
 *            C) `escalamiento_experto` (Etapa 1): Hay candidato pero existe duda técnica de calce/medida/muestra
 *               -> Crea o reutiliza ticket en `escalamientos_ia` (con deduplicación anti-spam).
 *            D) `mesa_whatsapp_viva` (Etapa 3): No existe stock en ningún nodo ni bodega local
 *               -> Abre o reutiliza solicitud en `solicitudes_cotizacion_wsp` hacia importadoras especialistas.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Router } from 'express';
import { db } from '../config/firebase.js';
import { requireAuth } from '../middleware/auth.js';
import {
  generarTerminosClave,
  despacharEscalamientoANodoAiloo,
  consultarRespuestasEscalamientosEnBigQuery,
  calcularPrecioPublicoFrp,
  construirMensajeFinalCliente,
  sanitizarTextoParaProveedor,
  sanitizarMensajeHaciaClienteFinal,
} from '../services/ailooBridge.js';
import { sincronizarTodosLosNodosAiloo } from '../services/ailooCatalogSync.js';
import {
  obtenerContextoHoraChile,
  obtenerModoGeminiComponente,
  calcularMinutosInactividadSesion,
  clasificarIntencionConversacional,
  contieneRepuestoRealOCodigo,
  esCambioDeVehiculoRespectoASesion,
  obtenerPiezaBaseActivaEnSesion,
  entenderTurnoClienteConGeminiAgente1,
  redactarRespuestaConGeminiLuna,
} from '../services/lunaConversacional.js';
import {
  perfilarNecesidadYComunaCliente,
  construirRespuestaAgente1Recepcion,
  construirRespuestaPreguntaSobreProductoCotizado,
  formatearNombreProductoParaVehiculoCliente,
  redactarCotizacionOrquestada,
  seleccionarTop3ProveedoresMesaWsp,
  fusionarPedidoAdicionalEnCarrito,
  evaluarLogisticaYDespachoAgente3,
  esItemBateriaAutomotriz,
  resolverRutaEscalamientoAgente2,
  calcularFrescuraStockItem,
  construirNotaPlazoRetiroTraslado,
  TABLA_MAP_TRASLADO_OFICIAL,
  calcularDiasHabilesTrasladoBodegaCentro,
  esItemSoloBodegaCentroTraslado,
} from '../agents/orquestadorRepuestin.js';
import {
  elegirMejorOfertaMesaWsp,
  crearYPublicarProductoTemporalMesaWsp,
  descargarMediaMetaWhatsapp,
  analizarRespuestaMultimodalProveedorAgente4,
  analizarMultimediaClienteAgente1,
  construirResumenEjecutivoSolicitudIa,
  esPreguntaDatosFacturacionProveedor,
  procesarMensajePostventaProveedorMesaWsp,
} from '../agents/agente4MesaYPublicadorTemporal.js';
import {
  construirDashboardCxBandeja,
  auditarSesionProfundaConGeminiCx,
  aplicarMejoraCxAAgente,
} from '../agents/auditorCxService.js';
import {
  extraerOfertaDesdeMensajeWsp,
  detectarProveedorSinStock,
  esSaludoInicialProveedor,
  construirMensajeSalidaWsp,
} from './mesaWsp.js';
import {
  construirLinksCarroWooCommerce,
  crearPedidoPendienteWooCommerce,
  obtenerUrlBaseTiendaWoo,
} from '../services/woocommerceSync.js';
import { resolverImagenEfectivaProducto } from '../services/catalogoImagenesService.js';
import { sincronizarZonasDespachoWooCommerce } from '../services/woocommerceShippingConfig.js';

import {
  TALLAS_LOGISTICAS,
  NODOS_DESPACHO_DEFAULT,
  TARIFAS_RM_ANILLOS,
  MACROZONAS_REGIONES,
  clasificarTallaLogisticaRepuesto,
  calcularPromesaRetiroYDespacho,
  cotizarDespachoAnticipado,
  obtenerNodosDespachoActivos,
} from '../services/logisticaTarifarioService.js';
import {
  MARCAS_OFICIALES_WORDPRESS_FRP,
  MODELOS_INICIO_BLOQUE_A_MARCA,
  construirIndiceFitmentCatalogoFrp,
  consultarPiezasVehiculoEnIndice,
  seleccionarPiezaConGeminiSobreCatalogoVehiculo,
} from '../services/catalogoFitmentFrp.js';


const router = Router();

const COLECCION_SESIONES_AGENTE = 'sesiones_agente_omnicanal';
const COLECCION_CONOCIMIENTO = 'conocimiento_aprendido_ia';
const COLECCION_INVENTARIO = 'inventario';
const COLECCION_ESCALAMIENTOS = 'escalamientos_ia';
const COLECCION_SOLICITUDES_WSP = 'solicitudes_cotizacion_wsp';
const COLECCION_PROVEEDORES = 'proveedores';
const COLECCION_PEDIDOS_AGENTE = 'pedidos_agente_omnicanal';
const COLECCION_CRM_WSP = 'clientes_wsp_crm';
const COLECCION_NODOS_AILOO = 'nodos_ailoo';

// Caché en memoria (TTL 3 minutos) para el catálogo de 8.600+ productos y reglas aprendidas.
// Evita hacer miles de lecturas de Firestore en cada mensaje de WhatsApp y responde en < 15 ms.
let cacheCatalogoAgente = {
  itemsInventario: null,
  todasReglas: null,
  palabrasPiezasCatalogo: null,
  ultimaSincronizacionCatalogo: null,
  ultimaIngestaOrigenAiloo: null,
  mapTrasladoNodo: undefined,
  nodoTimestampExpiraEn: 0,
  expiraEn: 0,
  inicializadoDemo: false,
};
const CACHE_AGENTE_TTL_MS = 3 * 60 * 1000;
export const NODO_TS_TTL_MS = Math.max(
  1000,
  Number(process.env.NODO_TS_TTL_MS) || 120 * 1000
);

export function invalidarCacheCatalogoAgenteParaPruebas({
  incluirInicializadoDemo = false,
} = {}) {
  const permitir = process.env.ALLOW_TEST_OVERRIDES === '1';
  if (!permitir) return false;
  cacheCatalogoAgente.expiraEn = 0;
  cacheCatalogoAgente.nodoTimestampExpiraEn = 0;
  cacheCatalogoAgente.mapTrasladoNodo = undefined;
  cacheCatalogoAgente.itemsInventario = null;
  cacheCatalogoAgente.todasReglas = null;
  if (incluirInicializadoDemo) {
    cacheCatalogoAgente.inicializadoDemo = false;
  }
  return true;
}

async function leerDocumentoNodoSoluparts() {
  if (
    process.env.ALLOW_TEST_OVERRIDES === '1' &&
    globalThis.__TEST_NODO_SOLUPARTS_DOC_OVERRIDE__ &&
    typeof globalThis.__TEST_NODO_SOLUPARTS_DOC_OVERRIDE__ === 'object'
  ) {
    return { ...globalThis.__TEST_NODO_SOLUPARTS_DOC_OVERRIDE__ };
  }
  const nodoSolSnap = await db
    .collection(COLECCION_NODOS_AILOO)
    .doc('soluparts')
    .get()
    .catch(() => null);
  return nodoSolSnap && nodoSolSnap.exists ? nodoSolSnap.data() || {} : {};
}

export async function obtenerTimestampsNodoSolupartsCacheado({
  forzar = false,
  ahoraMs = Date.now(),
} = {}) {
  const ahora = Number.isFinite(ahoraMs) && ahoraMs > 0 ? ahoraMs : Date.now();
  // Usa su propio TTL de 120 s (NODO_TS_TTL_MS), desacoplado de CACHE_AGENTE_TTL_MS (expiraEn del catálogo)
  if (
    !forzar &&
    cacheCatalogoAgente.nodoTimestampExpiraEn > 0 &&
    ahora < cacheCatalogoAgente.nodoTimestampExpiraEn
  ) {
    return {
      ultimaSincronizacionCatalogo: cacheCatalogoAgente.ultimaSincronizacionCatalogo || null,
      ultimaIngestaOrigenAiloo: cacheCatalogoAgente.ultimaIngestaOrigenAiloo || null,
      mapTrasladoNodo: cacheCatalogoAgente.mapTrasladoNodo,
    };
  }
  const nodoSolData = await leerDocumentoNodoSoluparts();
  const ultimaSincronizacionCatalogo = nodoSolData.ultimaSincronizacionCatalogo || null;
  const ultimaIngestaOrigenAiloo =
    nodoSolData.ultimaIngestaOrigenAiloo ||
    nodoSolData.ultimoResumenCatalogo?.ultimaIngestaOrigenAiloo ||
    null;
  const mapTrasladoNodo =
    nodoSolData.mapTraslado !== undefined ? nodoSolData.mapTraslado : undefined;
  cacheCatalogoAgente.ultimaSincronizacionCatalogo = ultimaSincronizacionCatalogo;
  cacheCatalogoAgente.ultimaIngestaOrigenAiloo = ultimaIngestaOrigenAiloo;
  cacheCatalogoAgente.mapTrasladoNodo = mapTrasladoNodo;
  cacheCatalogoAgente.nodoTimestampExpiraEn = ahora + NODO_TS_TTL_MS;
  return {
    ultimaSincronizacionCatalogo,
    ultimaIngestaOrigenAiloo,
    mapTrasladoNodo,
  };
}

/**
 * Indexa dinámicamente todas las palabras reales de nombres de repuestos (antes de "PARA")
 * y todos los modelos de vehículos (después de "PARA") presentes en los 9.300+ productos del catálogo.
 */
function indexarVocabularioYModelosDesdeCatalogo(itemsInventario = []) {
  const palabrasPiezas = new Set();
  for (const it of itemsInventario) {
    const raw = String(it.nombre || '')
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\([^)]*\)/g, ' ');
    const partesPara = raw.split(/\s+PARA\s+/);
    const antesPara = partesPara[0] || '';
    for (const w of antesPara.split(/[^A-Z0-9]+/)) {
      if (w.length >= 3 && !/^\d+$/.test(w)) {
        palabrasPiezas.add(w);
      }
    }
    if (partesPara.length >= 2) {
      const aplicacion = partesPara.slice(1).join(' / ');
      let marcaActual = '';
      for (const bloque of aplicacion.split('/')) {
        const bTrim = bloque.trim();
        if (!bTrim) continue;
        const marcaEncontrada = MARCAS_CONOCIDAS.find(
          (m) => bTrim === m || bTrim.startsWith(`${m} `)
        );
        if (marcaEncontrada) {
          marcaActual = marcaEncontrada;
        }
        const restoModelos = marcaEncontrada
          ? bTrim.slice(marcaEncontrada.length).trim()
          : bTrim;
        if (!marcaActual || !restoModelos) continue;
        for (const modTok of restoModelos.split(',')) {
          const modLimpio = modTok
            .replace(/\b(199\d|20[0-2]\d|\d\.\d|OLD|NEW|TURBO|VVT|DIESEL|BENCINA|MT|AT)\b/g, ' ')
            .replace(/[^A-Z0-9\s-]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          const primerTok = modLimpio.split(/\s+/)[0] || '';
          if (
            primerTok.length >= 2 &&
            !/^\d+$/.test(primerTok) &&
            !MARCAS_CONOCIDAS.includes(primerTok) &&
            !TOKENS_NO_SUBMODELO_VEHICULO.has(primerTok) &&
            !MODELOS_A_MARCA[primerTok] &&
            !palabrasPiezas.has(primerTok)
          ) {
            MODELOS_A_MARCA[primerTok] = marcaActual;
          }
        }
      }
    }
  }
  return palabrasPiezas;
}

async function obtenerCatalogoEInteligenciaCacheada({
  forzar = false,
  refrescarSoloNodo = false,
  ahoraMs = Date.now(),
} = {}) {
  const ahora = Number.isFinite(ahoraMs) && ahoraMs > 0 ? ahoraMs : Date.now();
  if (
    !forzar &&
    cacheCatalogoAgente.itemsInventario &&
    cacheCatalogoAgente.todasReglas &&
    ahora < cacheCatalogoAgente.expiraEn
  ) {
    // Si expiró el TTL propio de 120 s del nodo (NODO_TS_TTL_MS) o se pidió refrescarSoloNodo,
    // refrescar únicamente el documento del nodo sin recargar los 7.800+ ítems del catálogo.
    if (
      refrescarSoloNodo ||
      cacheCatalogoAgente.nodoTimestampExpiraEn <= 0 ||
      ahora >= cacheCatalogoAgente.nodoTimestampExpiraEn
    ) {
      await obtenerTimestampsNodoSolupartsCacheado({
        forzar: true,
        ahoraMs: ahora,
      });
    }
    return {
      itemsInventario: cacheCatalogoAgente.itemsInventario,
      todasReglas: cacheCatalogoAgente.todasReglas,
      indiceFitmentFrp: cacheCatalogoAgente.indiceFitmentFrp,
      ultimaSincronizacionCatalogo: cacheCatalogoAgente.ultimaSincronizacionCatalogo,
      ultimaIngestaOrigenAiloo: cacheCatalogoAgente.ultimaIngestaOrigenAiloo,
      mapTrasladoNodo: cacheCatalogoAgente.mapTrasladoNodo,
    };
  }
  const [conSnap, invSnap, provSnap, nodoSolData] = await Promise.all([
    db.collection(COLECCION_CONOCIMIENTO).get(),
    db.collection(COLECCION_INVENTARIO).get(),
    db.collection(COLECCION_PROVEEDORES).get().catch(() => ({ docs: [] })),
    leerDocumentoNodoSoluparts(),
  ]);
  const todasReglas = conSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const todosProveedores = (provSnap.docs || []).map((d) => ({ id: d.id, ...d.data() }));
  const ultimaSincronizacionCatalogo = nodoSolData.ultimaSincronizacionCatalogo || null;
  const ultimaIngestaOrigenAiloo =
    nodoSolData.ultimaIngestaOrigenAiloo ||
    nodoSolData.ultimoResumenCatalogo?.ultimaIngestaOrigenAiloo ||
    null;
  const mapTrasladoNodo =
    nodoSolData.mapTraslado !== undefined ? nodoSolData.mapTraslado : undefined;
  // Excluir cualquier ítem antiguo de Global (ya que Global es únicamente proveedor de cotización WSP y no de Ailoo/ERP interno)
  const itemsInventario = invSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter(
      (it) =>
        !it.ocultarEnTienda &&
        it.nodoAilooId !== 'global' &&
        it.proveedorId !== 'global' &&
        !String(it.skuPublicoFrp || '').toUpperCase().startsWith('FRP-GLB-')
    );

  const palabrasPiezasCatalogo = indexarVocabularioYModelosDesdeCatalogo(itemsInventario);
  const indiceFitmentFrp = construirIndiceFitmentCatalogoFrp(itemsInventario, todosProveedores);

  // Enriquecer en memoria los ítems de `itemsInventario` que en Firestore tenían `marcasCompatibles: []` o `compatibilidadesVehiculo: []`
  // (ej. los ~170 productos de MG3/MG5/MG6, MD201, CX70, T5 EVO o títulos sin "PARA" que caían en `v_cuarentena` de BigQuery)
  const itemsPorIdMap = new Map(itemsInventario.map((it) => [it.id, it]));
  for (const fila of indiceFitmentFrp.filasAplicacion || []) {
    if (!fila.marca) continue;
    const it = itemsPorIdMap.get(fila.producto_id);
    if (!it) continue;
    if (!Array.isArray(it.marcasCompatibles)) it.marcasCompatibles = [];
    if (!it.marcasCompatibles.includes(fila.marca)) {
      it.marcasCompatibles.push(fila.marca);
    }
    if (fila.modelo) {
      if (!it.modelosCompatibles || typeof it.modelosCompatibles !== 'object' || Array.isArray(it.modelosCompatibles)) {
        it.modelosCompatibles = {};
      }
      if (!Array.isArray(it.modelosCompatibles[fila.marca])) {
        it.modelosCompatibles[fila.marca] = [];
      }
      if (!it.modelosCompatibles[fila.marca].includes(fila.modelo)) {
        it.modelosCompatibles[fila.marca].push(fila.modelo);
      }
      if (!Array.isArray(it.compatibilidadesVehiculo)) {
        it.compatibilidadesVehiculo = [];
      }
      if (
        !it.compatibilidadesVehiculo.some(
          (c) => c && c.marca === fila.marca && c.modelo === fila.modelo
        )
      ) {
        it.compatibilidadesVehiculo.push({
          marca: fila.marca,
          modelo: fila.modelo,
          anioDesde: fila.anio_desde || null,
          anioHasta: fila.anio_hasta || null,
        });
      }
    }
  }

  // Sincronizar automáticamente las marcas y modelos descubiertos en `v_agente_catalogo_frp` y proveedores
  for (const mDesc of indiceFitmentFrp.marcasTrabajadas || []) {
    if (mDesc && !MARCAS_CONOCIDAS.includes(mDesc)) {
      MARCAS_CONOCIDAS.push(mDesc);
    }
  }
  if (indiceFitmentFrp.modeloAMarcaMap) {
    for (const [modKey, marcaVal] of Object.entries(indiceFitmentFrp.modeloAMarcaMap)) {
      if (modKey && marcaVal && !MODELOS_A_MARCA[modKey] && !palabrasPiezasCatalogo.has(modKey)) {
        MODELOS_A_MARCA[modKey] = marcaVal;
      }
    }
  }

  cacheCatalogoAgente = {
    ...cacheCatalogoAgente,
    itemsInventario,
    todasReglas,
    palabrasPiezasCatalogo,
    indiceFitmentFrp,
    ultimaSincronizacionCatalogo,
    ultimaIngestaOrigenAiloo,
    mapTrasladoNodo,
    nodoTimestampExpiraEn: ahora + NODO_TS_TTL_MS,
    expiraEn: ahora + CACHE_AGENTE_TTL_MS,
  };
  return {
    itemsInventario,
    todasReglas,
    indiceFitmentFrp,
    ultimaSincronizacionCatalogo,
    ultimaIngestaOrigenAiloo,
    mapTrasladoNodo,
  };
}

/**
 * Registra o enriquece automáticamente el perfil CRM del cliente en `clientes_wsp_crm`,
 * cruzando Teléfono de WhatsApp + Patente + Vehículo + Repuestos Consultados + Pedidos.
 */
async function registrarLeadCrmWhatsapp({
  sesion = {},
  vehiculo = null,
  subConsultas = [],
  candidatos = [],
  pedidoCreado = null,
  datosCliente = null,
}) {
  try {
    // Nunca escribir en clientes_wsp_crm para sesiones de auditoría/demo o teléfonos ficticios +5690000*
    const telCheck = String(sesion.clienteTelefono || '').replace(/[^\d+]/g, '');
    if (
      String(sesion.id || '').startsWith('audit-') ||
      String(sesion.id || '').startsWith('ses-omni-demo') ||
      /^\+?5690000\d{4}$/.test(telCheck)
    ) {
      return;
    }
    const telRaw = String(sesion.clienteTelefono || '').trim();
    const telNorm = telRaw.replace(/[^\d+]/g, '');
    const docId =
      telNorm && telNorm.length >= 8
        ? `wsp_${telNorm.replace(/^\+/, '')}`
        : `ses_${sesion.id || 'anon'}`;

    const ref = db.collection(COLECCION_CRM_WSP).doc(docId);
    const snap = await ref.get();
    const prev = snap.exists ? snap.data() : {};
    const now = new Date().toISOString();

    const patentesSet = new Set(Array.isArray(prev.patentes) ? prev.patentes : []);
    if (vehiculo?.patente) patentesSet.add(String(vehiculo.patente).toUpperCase());

    const vehiculosPrev = Array.isArray(prev.vehiculos) ? [...prev.vehiculos] : [];
    if (vehiculo && (vehiculo.patente || vehiculo.marca)) {
      const claveVeh = `${vehiculo.patente || ''}_${vehiculo.marca || ''}_${vehiculo.modelo || ''}`;
      const idx = vehiculosPrev.findIndex(
        (v) => `${v.patente || ''}_${v.marca || ''}_${v.modelo || ''}` === claveVeh
      );
      const registroVeh = {
        patente: vehiculo.patente || null,
        marca: vehiculo.marca || null,
        modelo: vehiculo.modelo || null,
        anio: vehiculo.anio || null,
        motor: vehiculo.motor || null,
        vin: vehiculo.vin || null,
        actualizadoEn: now,
      };
      if (idx >= 0) vehiculosPrev[idx] = { ...vehiculosPrev[idx], ...registroVeh };
      else vehiculosPrev.unshift(registroVeh);
    }

    const repuestosPrev = Array.isArray(prev.repuestosConsultados)
      ? [...prev.repuestosConsultados]
      : [];
    for (const sub of subConsultas || []) {
      if (!sub?.resumenRepuesto) continue;
      repuestosPrev.unshift({
        resumenRepuesto: sub.resumenRepuesto,
        categoria: sub.categoria || 'GENERAL',
        patente: vehiculo?.patente || null,
        marcaVehiculo: vehiculo?.marca || null,
        modeloVehiculo: vehiculo?.modelo || null,
        fecha: now,
      });
    }

    const skusSet = new Set(Array.isArray(prev.skusCotizados) ? prev.skusCotizados : []);
    for (const c of candidatos || []) {
      if (c?.skuPublicoFrp) skusSet.add(c.skuPublicoFrp);
    }

    const pedidosPrev = Array.isArray(prev.pedidosGenerados) ? [...prev.pedidosGenerados] : [];
    if (pedidoCreado?.codigoPedido) {
      if (!pedidosPrev.some((p) => p.codigoPedido === pedidoCreado.codigoPedido)) {
        pedidosPrev.unshift({
          codigoPedido: pedidoCreado.codigoPedido,
          wooOrderId: pedidoCreado.wooOrderId || null,
          totalConIva: pedidoCreado.totalConIva || 0,
          urlCarroWooCommerce: pedidoCreado.urlCarroWooCommerce || null,
          modalidadEntrega: pedidoCreado.modalidadEntrega || null,
          fecha: now,
        });
      }
    }

    const payloadCrm = {
      telefono: telRaw || prev.telefono || '',
      nombre:
        datosCliente?.nombre ||
        pedidoCreado?.clienteNombre ||
        prev.nombre ||
        sesion.clienteNombre ||
        'Cliente WhatsApp',
      rut: datosCliente?.rut || pedidoCreado?.clienteRut || prev.rut || null,
      email: datosCliente?.email || pedidoCreado?.clienteEmail || prev.email || null,
      canalOrigen: sesion.canal || prev.canalOrigen || 'whatsapp_cliente',
      patentes: Array.from(patentesSet),
      vehiculos: vehiculosPrev.slice(0, 10),
      repuestosConsultados: repuestosPrev.slice(0, 25),
      skusCotizados: Array.from(skusSet).slice(0, 40),
      pedidosGenerados: pedidosPrev.slice(0, 20),
      totalConsultas: Number(prev.totalConsultas || 0) + 1,
      ultimaSesionId: sesion.id || prev.ultimaSesionId || null,
      creadoEn: prev.creadoEn || now,
      ultimaInteraccionAt: now,
    };

    await ref.set(payloadCrm, { merge: true });
    return { id: docId, ...payloadCrm };
  } catch (err) {
    console.warn('[CRM-WSP] No se pudo actualizar lead CRM:', err.message);
    return null;
  }
}

// Padrón vehicular verificado (incluye patentes de flota + patentes reales de las conversaciones de Luna)
const PADRON_PATENTES_DEMO = {
  JPKR42: {
    patente: 'JPKR42',
    marca: 'HYUNDAI',
    modelo: 'PORTER',
    anio: 2018,
    motor: '2.5 D4CB CRDI',
    vin: 'KMJHD17BPJU109281',
    fuente: 'padron_verificado',
  },
  KJWP88: {
    patente: 'KJWP88',
    marca: 'PEUGEOT',
    modelo: 'PARTNER',
    anio: 2019,
    motor: '1.6 HDI DV6DTED',
    vin: 'VF37B9HF0KJ104920',
    fuente: 'padron_verificado',
  },
  LRTB19: {
    patente: 'LRTB19',
    marca: 'TOYOTA',
    modelo: 'HILUX',
    anio: 2020,
    motor: '2.4 2GD-FTV',
    vin: '8AJHA8CD2L0293841',
    fuente: 'padron_verificado',
  },
  PFGH34: {
    patente: 'PFGH34',
    marca: 'KIA',
    modelo: 'FRONTIER',
    anio: 2021,
    motor: '2.5 D4CB EURO V',
    vin: 'KNCSH76C2M7192834',
    fuente: 'padron_verificado',
  },
  GHTR91: {
    patente: 'GHTR91',
    marca: 'NISSAN',
    modelo: 'NP300',
    anio: 2019,
    motor: '2.3 YS23DDTT',
    vin: '3N6BD33B5KK829104',
    fuente: 'padron_verificado',
  },
  RTVN55: {
    patente: 'RTVN55',
    marca: 'MITSUBISHI',
    modelo: 'L200',
    anio: 2022,
    motor: '2.4 4N15 MIVEC',
    vin: 'MMBJNKL10NH019283',
    fuente: 'padron_verificado',
  },
  // Patentes reales extraídas de las conversaciones de producción de Luna (Soluparts)
  PFVG55: {
    patente: 'PFVG55',
    marca: 'JAC',
    modelo: 'URBAN 1061',
    anio: 2018,
    motor: '2.8 CUMMINS ISF DIESEL',
    vin: 'LJ11KBBD2J1009281',
    fuente: 'padron_luna_soluparts',
  },
  PDSS87: {
    patente: 'PDSS87',
    marca: 'CHANGAN',
    modelo: 'CS15',
    anio: 2020,
    motor: '1.5 BLUECORE JL473QF',
    vin: 'LS4ASE2E5LA102938',
    fuente: 'padron_luna_soluparts',
  },
  LPGW76: {
    patente: 'LPGW76',
    marca: 'DFM',
    modelo: 'JOYEAR X3',
    anio: 2019,
    motor: '1.6 4A92',
    vin: 'LGBF1AE07KR019283',
    fuente: 'padron_luna_soluparts',
  },
  JYYC38: {
    patente: 'JYYC38',
    marca: 'DFM',
    modelo: 'AX3',
    anio: 2018,
    motor: '1.6 DFMA16',
    vin: 'LGBH12E02JR091823',
    fuente: 'padron_luna_soluparts',
  },
  JKHS27: {
    patente: 'JKHS27',
    marca: 'DFM',
    modelo: 'JOYEAR X3',
    anio: 2017,
    motor: '1.6 4A92',
    vin: 'LGBF1AE01HR088120',
    fuente: 'padron_luna_soluparts',
  },
  LTJZ56: {
    patente: 'LTJZ56',
    marca: 'DFM',
    modelo: 'SX5',
    anio: 2020,
    motor: '2.0 DFMB20',
    vin: 'LGBF5PE09LR011294',
    fuente: 'padron_luna_soluparts',
  },
  STFW99: {
    patente: 'STFW99',
    marca: 'JMC',
    modelo: 'VIGUS PLUS',
    anio: 2023,
    motor: '2.4 PUMA TURBO DIESEL',
    vin: 'LEFAD2E01PA029184',
    fuente: 'padron_luna_soluparts',
  },
  RSSL21: {
    patente: 'RSSL21',
    marca: 'BAIC',
    modelo: 'X35',
    anio: 2023,
    motor: '1.5 A151',
    vin: 'LNBSCU3H9PW102931',
    fuente: 'padron_luna_soluparts',
  },
  JHDD15: {
    patente: 'JHDD15',
    marca: 'JAC',
    modelo: 'S2',
    anio: 2017,
    motor: '1.5 HFC4GB2.3D VVT',
    vin: 'LJ12EKR29H4019283',
    fuente: 'padron_luna_soluparts',
  },
  SYYH44: {
    patente: 'SYYH44',
    marca: 'DFSK',
    modelo: '580',
    anio: 2023,
    motor: '1.8 SFG18',
    vin: 'LVZA53P97PA091821',
    fuente: 'padron_luna_soluparts',
  },
  LPTC74: {
    patente: 'LPTC74',
    marca: 'DFM',
    modelo: 'SX6',
    anio: 2020,
    motor: '2.0 PSA RFN',
    vin: 'LGBF6PE02LR049182',
    fuente: 'padron_luna_soluparts',
  },
  FGHH36: {
    patente: 'FGHH36',
    marca: 'ZOTYE',
    modelo: 'HUNTER',
    anio: 2013,
    motor: '1.3 4G13',
    vin: 'LJZAC10B8DA019283',
    fuente: 'padron_luna_soluparts',
  },
  HSLF36: {
    patente: 'HSLF36',
    marca: 'SSANGYONG',
    modelo: 'ACTYON',
    anio: 2016,
    motor: '2.0 E-XDI DIESEL',
    vin: 'KPACA1EKSGP019283',
    fuente: 'padron_luna_soluparts',
  },
  TGGJ18: {
    patente: 'TGGJ18',
    marca: 'GREAT WALL',
    modelo: 'WINGLE 7',
    anio: 2024,
    motor: '2.0 GW4D20M DIESEL',
    vin: 'LGWDBE192RA019283',
    fuente: 'padron_luna_soluparts',
  },
  RPKW37: {
    patente: 'RPKW37',
    marca: 'JAC',
    modelo: 'JS2',
    anio: 2022,
    motor: '1.5 VVT',
    vin: 'LJ12EKR29N4029183',
    fuente: 'padron_verificado',
  },
  FRTB68: {
    patente: 'FRTB68',
    marca: 'JAC',
    modelo: 'A137',
    anio: 2013,
    motor: '1.3 VVT',
    vin: 'LJ12EKR10D4011822',
    fuente: 'padron_verificado',
  },
  SVJV14: {
    patente: 'SVJV14',
    marca: 'CHEVROLET',
    modelo: 'BLAZER',
    anio: 2023,
    motor: '3.6 V6',
    vin: '3GNKBHRS0PS102938',
    fuente: 'padron_verificado',
  },
  PDLR18: {
    patente: 'PDLR18',
    marca: 'VOLKSWAGEN',
    modelo: 'POLO',
    anio: 2020,
    motor: '1.6 MSI',
    vin: '9BWAG5BZ0LP019283',
    fuente: 'padron_verificado',
  },
  KDSH15: {
    patente: 'KDSH15',
    marca: 'HYUNDAI',
    modelo: 'PORTER',
    anio: 2018,
    motor: '2.5 CRDI',
    vin: 'KMJHD17BPJU991823',
    fuente: 'padron_verificado',
  },
  PHTB44: {
    patente: 'PHTB44',
    marca: 'CHERY',
    modelo: 'TIGGO 2',
    anio: 2021,
    motor: '1.5 VVT',
    vin: 'LVVDB11B5MD019283',
    fuente: 'padron_verificado',
  },
};

const MARCAS_CONOCIDAS = Array.from(
  new Set([
    ...MARCAS_OFICIALES_WORDPRESS_FRP,
    'DONGFENG',
    'ZX AUTO',
    'KAIYI',
    'SWM',
    'CHANGHE',
    'SMA',
  ])
);

const MODELOS_A_MARCA = {
  ...MODELOS_INICIO_BLOQUE_A_MARCA,
  PORTER: 'HYUNDAI',
  H1: 'HYUNDAI',
  ACCENT: 'HYUNDAI',
  SANTA: 'HYUNDAI',
  TUCSON: 'HYUNDAI',
  ELANTRA: 'HYUNDAI',
  CRETA: 'HYUNDAI',
  VENUE: 'HYUNDAI',
  VERNA: 'HYUNDAI',
  STAREX: 'HYUNDAI',
  TERRACAN: 'HYUNDAI',
  GALLOPER: 'HYUNDAI',
  I10: 'HYUNDAI',
  FRONTIER: 'KIA',
  RIO: 'KIA',
  MORNING: 'KIA',
  SPORTAGE: 'KIA',
  SOLUTO: 'KIA',
  CERATO: 'KIA',
  SORENTO: 'KIA',
  SELTOS: 'KIA',
  CARENS: 'KIA',
  SONET: 'KIA',
  HILUX: 'TOYOTA',
  YARIS: 'TOYOTA',
  COROLLA: 'TOYOTA',
  RAV4: 'TOYOTA',
  RAIZE: 'TOYOTA',
  RUSH: 'TOYOTA',
  FORTUNER: 'TOYOTA',
  NP300: 'NISSAN',
  NAVARA: 'NISSAN',
  VERSA: 'NISSAN',
  QASHQAI: 'NISSAN',
  SENTRA: 'NISSAN',
  TIIDA: 'NISSAN',
  MARCH: 'NISSAN',
  KICKS: 'NISSAN',
  TERRANO: 'NISSAN',
  V16: 'NISSAN',
  L200: 'MITSUBISHI',
  LANCER: 'MITSUBISHI',
  MONTERO: 'MITSUBISHI',
  OUTLANDER: 'MITSUBISHI',
  ASX: 'MITSUBISHI',
  MIRAGE: 'MITSUBISHI',
  KATANA: 'MITSUBISHI',
  PARTNER: 'PEUGEOT',
  BOXER: 'PEUGEOT',
  '208': 'PEUGEOT',
  '301': 'PEUGEOT',
  BERLINGO: 'CITROEN',
  SAIL: 'CHEVROLET',
  DMAX: 'CHEVROLET',
  N300: 'CHEVROLET',
  GROOVE: 'CHEVROLET',
  SPARK: 'CHEVROLET',
  AVEO: 'CHEVROLET',
  ONIX: 'CHEVROLET',
  PRISMA: 'CHEVROLET',
  CRUZE: 'CHEVROLET',
  CAPTIVA: 'CHEVROLET',
  TRACKER: 'CHEVROLET',
  CORSA: 'CHEVROLET',
  OPTRA: 'CHEVROLET',
  SWIFT: 'SUZUKI',
  BALENO: 'SUZUKI',
  CELERIO: 'SUZUKI',
  VITARA: 'SUZUKI',
  AERIO: 'SUZUKI',
  JIMNY: 'SUZUKI',
  ALTO: 'SUZUKI',
  DZIRE: 'SUZUKI',
  ERTIGA: 'SUZUKI',
  NOMADE: 'SUZUKI',
  ESCUDO: 'SUZUKI',
  SX4: 'SUZUKI',
  RANGER: 'FORD',
  FIESTA: 'FORD',
  FOCUS: 'FORD',
  ECOSPORT: 'FORD',
  ESCAPE: 'FORD',
  TRANSIT: 'FORD',
  AMAROK: 'VOLKSWAGEN',
  GOL: 'VOLKSWAGEN',
  BORA: 'VOLKSWAGEN',
  VENTO: 'VOLKSWAGEN',
  SAVEIRO: 'VOLKSWAGEN',
  POLO: 'VOLKSWAGEN',
  ACTYON: 'SSANGYONG',
  MUSSO: 'SSANGYONG',
  REXTON: 'SSANGYONG',
  KORANDO: 'SSANGYONG',
  TIVOLI: 'SSANGYONG',
  STAVIC: 'SSANGYONG',
  FORESTER: 'SUBARU',
  IMPREZA: 'SUBARU',
  XV: 'SUBARU',
  OUTBACK: 'SUBARU',
  LEGACY: 'SUBARU',
  COMPASS: 'JEEP',
  RENEGADE: 'JEEP',
  CHEROKEE: 'JEEP',
  WRANGLER: 'JEEP',
  PATRIOT: 'JEEP',
  T60: 'MAXUS',
  G10: 'MAXUS',
  V80: 'MAXUS',
  V90: 'MAXUS',
  ZS: 'MG',
  ZX: 'MG',
  HS: 'MG',
  S100: 'CHANGAN',
  S200: 'CHANGAN',
  S300: 'CHANGAN',
  S400: 'CHANGAN',
  A137: 'JAC',
  J137: 'JAC',
  '1061': 'JAC',
  'JOYEAR XL': 'DFM',
  'JOYEAR X3': 'DFM',
  'JOYEAR X5': 'DFM',
  'JOYEAR S50': 'DFM',
  'JOYEAR S500': 'DFM',
  AX3: 'DFM',
  C10: 'GREAT WALL',
  C20: 'GREAT WALL',
  C50: 'GREAT WALL',
  'WINGLE 3': 'GREAT WALL',
  'WINGLE 5': 'GREAT WALL',
  'WINGLE 6': 'GREAT WALL',
  'WINGLE 7': 'GREAT WALL',
  OLEY: 'FAW',
  V60: 'FAW',
  R7: 'FAW',
  B30: 'FAW',
  B50: 'FAW',
  T80: 'FAW',
  D60: 'FAW',
  X55: 'BAIC',
  X65: 'BAIC',
  X35: 'BAIC',
  X25: 'BAIC',
  'BAIC PLUS': 'BAIC',
  BJ40: 'BAIC',
  EU5: 'BAIC',
  M20: 'BAIC',
  '500': 'DFSK',
  '560': 'DFSK',
  '580': 'DFSK',
  K05S: 'DFSK',
  K07: 'DFSK',
  K17: 'DFSK',
  V27: 'DFSK',
  C21: 'DFSK',
  C22: 'DFSK',
  C25: 'DFSK',
  C31: 'DFSK',
  C32: 'DFSK',
  C35: 'DFSK',
  C37: 'DFSK',
  REFRITRUCK: 'DFSK',
  '620': 'LIFAN',
  '320': 'LIFAN',
  '520': 'LIFAN',
  H220: 'BRILLIANCE',
  H230: 'BRILLIANCE',
  V3: 'BRILLIANCE',
  V5: 'BRILLIANCE',
  H2L: 'BRILLIANCE',
  X30: 'BRILLIANCE',
  T30: 'BRILLIANCE',
  T32: 'BRILLIANCE',
  T50: 'BRILLIANCE',
  T52: 'BRILLIANCE',
  F0: 'BYD',
  F3: 'BYD',
  F3R: 'BYD',
  G3: 'BYD',
  S6: 'BYD',
  EX7: 'GEELY',
  GX7: 'GEELY',
  X7: 'GEELY',
  DASHING: 'JETOUR',
  C5: 'OMODA',
  'HAIMA 2': 'HAIMA',
  'HAIMA 3': 'HAIMA',
  'HAIMA 7': 'HAIMA',
  FSTAR: 'HAIMA',
  T3: 'KYC',
  X5: 'KYC',
};

const COMUNAS_Y_CIUDADES_CHILE = [
  { patron: /\b(SAN\s+BERNARDO)\b/i, nombre: 'San Bernardo (RM)', esRM: true },
  { patron: /\b(LA\s+CISTERNA)\b/i, nombre: 'La Cisterna (RM)', esRM: true },
  { patron: /\b(GRAN\s+AVENIDA)\b/i, nombre: 'Gran Avenida / La Cisterna (RM)', esRM: true },
  { patron: /\b(PUENTE\s+ALTO|PIRQUE|SAN\s+JOS[EÉ]\s+DE\s+MAIPO)\b/i, nombre: 'Puente Alto (RM)', esRM: true },
  { patron: /\b(MAIP[UÚ])\b/i, nombre: 'Maipú (RM)', esRM: true },
  { patron: /\b(RENCA)\b/i, nombre: 'Renca (RM)', esRM: true },
  { patron: /\b(LAMPA|COLINA|CHICUREO|TILTIL|TIL\s+TIL)\b/i, nombre: 'Zona Norte RM', esRM: true },
  { patron: /\b(QUILICURA|HUECHURABA|CONCHAL[IÍ]|RECOLETA|INDEPENDENCIA)\b/i, nombre: 'Quilicura / Norte RM', esRM: true },
  { patron: /\b([ÑN]U[ÑN]OA|PROVIDENCIA|LAS\s+CONDES|LA\s+REINA|VITACURA|LO\s+BARNECHEA|MACUL|PE[ÑN]ALOL[EÉ]N)\b/i, nombre: 'Sector Oriente (RM)', esRM: true },
  { patron: /\b(PUDAHUEL|ESTACI[OÓ]N\s+CENTRAL|CERRILLOS|QUINTA\s+NORMAL|LO\s+PRADO|CERRO\s+NAVIA)\b/i, nombre: 'Sector Poniente (RM)', esRM: true },
  { patron: /\b(SANTIAGO|SANTIAGO\s+CENTRO|DIEZ\s+DE\s+JULIO|10\s+DE\s+JULIO)\b/i, nombre: 'Santiago Centro (RM)', esRM: true },
  { patron: /\b(SAN\s+MIGUEL|SAN\s+JOAQU[IÍ]N|LA\s+GRANJA|LA\s+PINTANA|SAN\s+RAM[OÓ]N|PEDRO\s+AGUIRRE\s+CERDA)\b/i, nombre: 'San Miguel / Sur RM', esRM: true },
  { patron: /\b(EL\s+BOSQUE|LO\s+ESPEJO)\b/i, nombre: 'El Bosque (RM)', esRM: true },
  { patron: /\b(LA\s+FLORIDA)\b/i, nombre: 'La Florida (RM)', esRM: true },
  { patron: /\b(ISLA\s+DE\s+MAIPO|TALAGANTE|EL\s+MONTE|BUIN|PAINE|MELIPILLA|CURACAV[IÍ]|PE[ÑN]AFLOR|PADRE\s+HURTADO|CALERA\s+DE\s+TANGO|MAR[IÍ]A\s+PINTO|ALHU[EÉ]|SAN\s+PEDRO)\b/i, nombre: 'Periferia Sur-Poniente RM', esRM: true },
  { patron: /\b(RANCAGUA|MACHAL[IÍ]|SAN\s+FERNANDO|RENGO|SANTA\s+CRUZ|GRANEROS|MOSTAZAL|SAN\s+FRANCISCO\s+DE\s+MOSTAZAL|REQU[IÍ]NOA|CHIMBARONGO|SAN\s+VICENTE|PEUMO|LAS\s+CABRAS|PICHILEMU|DO[ÑN]IHUE|COLTAUCO|CODEGUA|OLIVAR|MALLOA|QUINTA\s+DE\s+TILCOCO|NANCAGUA|PALMILLA|PERALILLO|LOLOL|LITUECHE|NAVIDAD)\b/i, nombre: 'VI Región de O’Higgins', esRM: false },
  { patron: /\b(LA\s+SERENA|COQUIMBO|OVALLE|ILLAPEL|VICU[ÑN]A|SALAMANCA|LOS\s+VILOS|MONTE\s+PATRIA|COMBARBAL[AÁ]|ANDACOLLO|PUNITAQUI|CANELA)\b/i, nombre: 'IV Región de Coquimbo', esRM: false },
  { patron: /\b(VALLENAR|HUASCO|FREIRINA|ALTO\s+DEL\s+CARMEN)\b/i, nombre: 'III Región de Atacama', esRM: false },
  { patron: /\b(COPIAP[OÓ]|CALDERA|CHA[ÑN]ARAL|TIERRA\s+AMARILLA|DIEGO\s+DE\s+ALMAGRO|EL\s+SALVADOR|BAH[IÍ]A\s+INGLESA)\b/i, nombre: 'III Región de Atacama', esRM: false },
  { patron: /\b(ANTOFAGASTA|CALAMA|TOCOPILLA|MEJILLONES|TALTAL|SAN\s+PEDRO\s+DE\s+ATACAMA|MAR[IÍ]A\s+ELENA|SIERRA\s+GORDA)\b/i, nombre: 'II Región de Antofagasta', esRM: false },
  { patron: /\b(CONCEPCI[OÓ]N|TALCAHUANO|HUALP[EÉ]N|CORONEL|LOTA|CHIGUAYANTE|LOS\s+[AÁ]NGELES|SAN\s+PEDRO\s+DE\s+LA\s+PAZ|PENCO|TOM[EÉ]|ARAUCO|CURANILAHUE|LEBU|CA[ÑN]ETE|MULCH[EÉ]N|NACIMIENTO|LAJA|CABRERO|YUMBEL|SANTA\s+JUANA)\b/i, nombre: 'VIII Región del Biobío', esRM: false },
  { patron: /\b(PUERTO\s+MONTT|PUERTO\s+VARAS|OSORNO|VALDIVIA|LA\s+UNI[OÓ]N|R[IÍ]O\s+BUENO|PANGUIPULLI|PAILLACO|LOS\s+LAGOS|LANCO|MARIQUINA|FUTRONO|CASTRO|ANCUD|QUELL[OÓ]N|CHILO[EÉ]|CALBUCO|LLANQUIHUE|FRUTILLAR|PURRANQUE|R[IÍ]O\s+NEGRO|PUERTO\s+AYSEN|CHONCHI|DALCAHUE)\b/i, nombre: 'Sur / Los Ríos y Los Lagos', esRM: false },
  { patron: /\b(TEMUCO|PADRE\s+LAS\s+CASAS|VILLARRICA|PUC[OÓ]N|ANGOL|VICTORIA|LAUTARO|NUEVA\s+IMPERIAL|CARAHUE|PITRUFQU[EÉ]N|COLLIPULLI|TRAIGU[EÉ]N|CURACAUT[IÍ]N|LONCOCHE|FREIRE|VILC[UÚ]N|CUNCO|GORBEA|PUR[EÉ]N)\b/i, nombre: 'IX Región de La Araucanía', esRM: false },
  { patron: /\b(LIMACHE|OLMU[EÉ]|QUILPU[EÉ]|VILLA\s+ALEMANA|QUILLOTA|LA\s+CALERA|CALERA|LA\s+CRUZ|HIJUELAS|NOGALES|EL\s+MEL[OÓ]N|VALPARA[IÍ]SO|VI[NÑ]A\s+DEL\s+MAR|CONC[OÓ]N|RE[ÑN]ACA|PLACILLA|CURAUMA|CASABLANCA|QUINTERO|PUCHUNCAV[IÍ]|MAITENCILLO|HORC[OÓ]N|SAN\s+ANTONIO|LLOLLEO|CARTAGENA|EL\s+QUISCO|EL\s+TABO|ALGARROBO|SANTO\s+DOMINGO|LOS\s+ANDES|SAN\s+ESTEBAN|CALLE\s+LARGA|RINCONADA|SAN\s+FELIPE|LLAY\s+LLAY|LLAILLAY|CATEMU|PANQUEHUE|PUTAENDO|SANTA\s+MAR[IÍ]A|LA\s+LIGUA|CABILDO|PAPUDO|ZAPALLAR|PETORCA|CHINCOLCO)\b/i, nombre: 'V Región de Valparaíso', esRM: false },
  { patron: /\b(CURIC[OÓ]|MOLINA|TENO|ROMERAL|RAUCO|SAGRADA\s+FAMILIA|HUALA[ÑN][EÉ]|LICANT[EÉ]N|VICHUQU[EÉ]N|TALCA|MAULE|SAN\s+CLEMENTE|SAN\s+JAVIER|VILLA\s+ALEGRE|CONSTITUCI[OÓ]N|CAUQUENES|LINARES|PARRAL|LONGAV[IÍ]|COLB[UÚ]N|YERBAS\s+BUENAS|RETIRO\s+MAULE|CHILL[AÁ]N|CHILL[AÁ]N\s+VIEJO|SAN\s+CARLOS|BULNES|YUNGAY|QUIRIHUE|COIHUECO|QUILL[OÓ]N|EL\s+CARMEN|SAN\s+IGNACIO|PINTO|COELEMU)\b/i, nombre: 'Maule / Ñuble', esRM: false },
  { patron: /\b(IQUIQUE|ALTO\s+HOSPICIO|POZO\s+ALMONTE|PICA|HUARA|ARICA|PUTRE)\b/i, nombre: 'Norte Grande', esRM: false },
  { patron: /\b(COYHAIQUE|COIHAIQUE|PUERTO\s+AYS[EÉ]N|CHILE\s+CHICO|COCHRANE|CISNES|PUNTA\s+ARENAS|PUERTO\s+NATALES|PORVENIR|PUERTO\s+WILLIAMS)\b/i, nombre: 'Zona Austral', esRM: false },
];

const STOPWORDS_BUSQUEDA = new Set([
  'HOLA',
  'BUENAS',
  'TARDES',
  'DIAS',
  'NOCHES',
  'NECESITO',
  'NECESITAMOS',
  'BUSCO',
  'BUSCA',
  'BUSCAN',
  'BUSCAMOS',
  'ANDAMOS',
  'COTIZAR',
  'TIENEN',
  'TIENES',
  'TIENE',
  'PRECIO',
  'VALOR',
  'CUANTO',
  'SALE',
  'VALE',
  'PARA',
  'UNA',
  'UNO',
  'LOS',
  'LAS',
  'DEL',
  'CON',
  'SIN',
  'POR',
  'FAVOR',
  'PATENTE',
  'AÑO',
  'ANIO',
  'ORIGINAL',
  'ALTERNATIVO',
  'REPUESTO',
  'REPUESTOS',
  'SIRVE',
  'CALZA',
  'LLEVA',
  'FOTO',
  'AUDIO',
  'HACER',
  'CONSULTA',
  'ANDO',
  'BUSCANDO',
  'SABER',
  'DISPONIBLE',
  'STOCK',
  'COMO',
  'ESTAS',
  'ESTAN',
  'BUENOS',
  'BUEN',
  'DIA',
  'QUIERO',
  'QUISIERA',
  'QUERIA',
  'ESTOY',
  'ESTABA',
  'ESTAMOS',
  'PERO',
  'QUEDA',
  'QUEDAN',
  'SOLO',
  'SOLAMENTE',
  'DONDE',
  'CUANTO',
  'PRECIO',
  'VALOR',
  'CONSULTA',
  'CONSULTAR',
  'CONSULTO',
  'CONSULTANDO',
  'PREGUNTAR',
  'PREGUNTO',
  'PREGUNTANDO',
  'COTIZANDO',
  'AVERIGUANDO',
  'VIENDO',
  'MIRANDO',
  'TENDRIA',
  'TENDRIAS',
  'HABRA',
  'VER',
  'DONDE',
  'USTEDES',
  'USTED',
  'UBICADOS',
  'UBICADO',
  'UBICADA',
  'UBICACION',
  'DIRECCION',
  'FLORIDA',
  'ENRIQUE',
  'OLIVARES',
  'DR',
  'MOTORS',
  'HORARIO',
  'ATIENDEN',
  'AYUDA',
  'AYUDAME',
  'REPUESTIN',
  'AMIGO',
  'ESTIMADO',
  'TENGO',
  'AUTO',
  'VEHICULO',
  'CAMIONETA',
  'FURGON',
  'MIO',
  'PUEDE',
  'PUEDO',
  'HAY',
  'ALGUIEN',
  'COTIZACION',
  'PIEZA',
  'PIEZAS',
  'MISMO',
  'MISMA',
  'ESE',
  'ESA',
  'ESTE',
  'ESTA',
  'ESO',
  'MANDAME',
  'ENVIAME',
  'MOSTRAME',
  'MUESTRAME',
  'CALCULA',
  'CALCULAR',
  'CALCULO',
  'CALCULE',
  'ENVIO',
  'ENVIOS',
  'ENVIAR',
  'DESPACHO',
  'DESPACHOS',
  'DESPACHAR',
  'DOMICILIO',
  'STARKEN',
  'CHILEXPRESS',
  'BLUE',
  'EXPRESS',
  'REGION',
  'REGIONES',
  'COMUNA',
  'CIUDAD',
  'HACIA',
  'HASTA',
  'INDICAR',
  'INDICA',
  'INDICAME',
  'DECIR',
  'DECIRME',
  'DIGAME',
  'COMENTAR',
  'CONFIRMAR',
  'CONSULTAR',
  'AVERIGUAR',
  'TENDRA',
  'TENDRAS',
  'TENDRAN',
  'TIENE',
  'TIENES',
  'TIENEN',
  'VENDE',
  'VENDEN',
  'MANEJA',
  'MANEJAN',
  'NECESITO',
  'NECESITAMOS',
  'BUSCO',
  'BUSCA',
  'BUSCAN',
  'BUSCAMOS',
  'ANDAMOS',
  'COTIZAR',
  'ANO',
  'ANOS',
  'BUENAS',
  'NOCHES',
  'TARDES',
  'DIAS',
  'GRACIAS',
  'SALUDOS',
  'CORDIALES',
  'ATENTO',
  'ATENTA',
  'HOLA',
  'MUCHAS',
  'MUESTRA',
  'FISICA',
  'INSTALADA',
  'CORRESPONDIENTE',
  'BENCINERO',
  'BENCINERA',
  'PETROLERO',
  'PETROLERA',
]);

/**
 * Normaliza errores ortográficos y jerga automotriz chilena detectada en las 98 conversaciones de Luna.
 */
export const PIEZAS_CLAVE_NOMBRE = [
  'PARACHOQUE',
  'NEBLINERO',
  'MENSULA',
  'OPTICO',
  'AMORTIGUADOR',
  'PASTILLAS',
  'DISCO',
  'BANDEJA',
  'RADIADOR',
  'EMBRAGUE',
  'ESPEJO',
  'CAPOT',
  'TAPABARRO',
  'MASCARA',
  'FRONTAL',
  'CULATA',
  'ALTERNADOR',
  'CREMALLERA',
  'HOMOCINETICA',
  'MAZA',
  'ROTULA',
  'BIELETA',
  'TERMINAL',
  'AXIAL',
  'CAZOLETA',
  'BUJIA',
  'BOBINA',
  'BOMBA',
  'TERMOSTATO',
  'FILTRO',
  'SOPORTE',
  'RETEN',
  'EMPAQUETADURA',
  'PISTON',
  'ANILLO',
  'VALVULA',
  'CORREA',
  'CADENA',
  'TENSOR',
  'CALIPER',
  'TAMBOR',
  'BALATA',
  'MANILLA',
  'PORTALON',
  'PIOLA',
  'INYECTOR',
  'CINTA',
  'AIRBAG',
  'TELECOMANDO',
  'SENSOR',
  'SONDA',
  'MULTIPLE',
  'CONDENSADOR',
  'ELECTROVENTILADOR',
  'COMPRESOR',
  'VOLANTE',
  'CIGUENAL',
  'EJE',
  'CARDAN',
  'DIFERENCIAL',
  'SERVOFRENO',
  'PALIER',
  'SEMIEJE',
  'TRIPOIDE',
  'HORQUILLA',
  'PRENSA',
  'ESPIRAL',
  'INTERCOOLER',
  'TURBO',
  'CABLE',
  'BUJE',
  'LUZ',
  'FOCO',
  'CILINDRO',
  'CHAPA',
  'BISAGRA',
  'PARABRISAS',
  'LUNETA',
  'PISADERA',
  'REJILLA',
  'GRILLA',
  'METAL',
  'RODAMIENTO',
  'FAROL',
  'DEPOSITO',
  'GUARDAFANGO',
  'EMBELLECEDOR',
  'MOLDURA',
  'MARCO',
  'REFLECTANTE',
  'BISEL',
  'PASADOR',
  'DAMPER',
  'DEPRESOR',
  'CUERPO',
  'ACELERACION',
  'MASA',
];

export function normalizarTokenPiezaSingular(tok = '') {
  const u = String(tok || '').toUpperCase().trim();
  if (!u) return '';
  if (u === 'MASA' || u === 'MASAS' || u === 'MAZAS') return 'MAZA';
  if (u === 'PASTILLAS' || u === 'PARABRISAS') return u;
  if (PIEZAS_CLAVE_NOMBRE.includes(u)) return u;
  if (u.endsWith('CES') && u.length >= 4) {
    const corteZ = `${u.slice(0, -3)}Z`;
    if (PIEZAS_CLAVE_NOMBRE.includes(corteZ)) return corteZ;
  }
  if (u.endsWith('ES') && u.length >= 4) {
    const corte1 = u.slice(0, -1);
    const corte2 = u.slice(0, -2);
    if (PIEZAS_CLAVE_NOMBRE.includes(corte1)) return corte1;
    if (PIEZAS_CLAVE_NOMBRE.includes(corte2)) return corte2;
    return corte2;
  }
  if (u.endsWith('S') && u.length > 3) {
    return u.slice(0, -1);
  }
  return u;
}

function normalizarTextoAutomotriz(texto = '') {
  let t = String(texto || '');
  // Si el cliente pega un enlace de producto de nuestra propia tienda `https://facilrepuestos.cl/producto/manilla-exterior-.../`,
  // convertir el slug de la URL en palabras normales separadas por espacio para que el buscador identifique pieza y vehículo.
  t = t.replace(
    /https?:\/\/(?:www\.)?facilrepuestos\.cl\/producto\/([a-zA-Z0-9_-]+)\/?/gi,
    (_m, slug) => String(slug || '').replace(/[-_]+/g, ' ')
  );
  const reemplazos = [
    // Marcas y modelos mal escritos frecuentemente en WhatsApp (sincronizado con map_marca_alias.csv de Luna Soluparts)
    [/\b(DANFENG|DANFEN|DONFEN|DONFENG|DOMFENG|DONG\s*FENG|DONGFENG|DFLM|DFM\s+MOTOR|DFM\s+DONGFENG)\b/gi, 'DFM'],
    [/\b(DSFK|DFK)\b/gi, 'DFSK'],
    [/\b(YAC|JAZ|JAK|JAC\s+MOTORS)\b/gi, 'JAC'],
    [/\b(CHERRY|CHERI|CHETY)\b/gi, 'CHERY'],
    [/\b(CHANAGAN|CHANA|CHANGHE)\b/gi, 'CHANGAN'],
    [/\bBRILLANCE\b/gi, 'BRILLIANCE'],
    [/\bFOTONO\b/gi, 'FOTON'],
    [/\b(GEELI|GEELLY|GELLY)\b/gi, 'GEELY'],
    [/\bZOYTE\b/gi, 'ZOTYE'],
    [/\b(SANGYONG|SANYON|SAN\s+YONG|SSANG\s+YONG)\b/gi, 'SSANGYONG'],
    [/\b(GREATWALL|GRET\s+WALL|G\.?\s*WALL|\bGWM\b|\bGW\b)\b/gi, 'GREAT WALL'],
    [/\b(MAXUS\s+LDV|\bLDV\b)\b/gi, 'MAXUS'],
    [/\b(MORRIS\s+GARAGES|MG\s+MOTOR)\b/gi, 'MG'],
    [/\bZNA\s+NISSAN\b/gi, 'ZNA'],
    [/\bBYD\s+AUTO\b/gi, 'BYD'],
    [/\bGREAT\s+WALL\s+([3567])\b/gi, 'GREAT WALL WINGLE $1'],
    [/\bWINGLE\s*([3567])\b/gi, 'WINGLE $1'],
    [/\bMG\s*\.?\s*(3|5|6|350|360|550|750|GS|GT|HS|ZS|ZX|RX5)\b/gi, 'MG $1'],
    [/\bTIGGO\s*([234578])\b/gi, 'TIGGO $1'],
    [/\bARRIZO\s*([357])\b/gi, 'ARRIZO $1'],
    // Colapsar modelos alfanuméricos escritos con espacio intermedio (ej. "AX 5" -> "AX5", "CS 35" -> "CS35", "X 55" -> "X55", "JS 4" -> "JS4")
    [/\b(AX|SX|CS|CX|JS|GS|EC|BJ|EU|CM|CV|DF|FT|RX|GX|EX)\s+(\d{1,3})(?!\.\d)\b/gi, '$1$2'],
    [/\bA\s+(30|137|500)\b/gi, 'A$1'],
    [/\b([JSXCHVGTMK])\s+(\d{1,3})\b/gi, '$1$2'],
    [/\b(CHERY|CHANGAN|JAC|DFM|DFSK|BAIC|BYD|LIFAN|MAXUS|FOTON|HAIMA|GEELY|JETOUR|OMODA|GREAT\s*WALL|BRILLIANCE|FAW|HAFEI|ZNA|KYC)(TIGGO|ARRIZO|CS\d+|CX\d+|A500|S\d+|J\d+|JS\d+|T\d+|X\d+|AX\d+|SX\d+|H\d+|C\d+|V\d+|G\d+|F\d+|M\d+|K\d+|L[C]|C[K]|M[K])\b/gi, '$1 $2'],
    [/\bMARCHA\s+ATR[AÁ]S\b/gi, 'REVERSA'],
    [/\bVOLEX\b/gi, 'VOLEEX'],
    [/\bALVIN\b/gi, 'ALSVIN'],
    [/\b(ARIZZO|ARISO|ERINSON|ERISON|ARISON|ARISSON)\b/gi, 'ARRIZO'],
    [/\bSUNRISE\b/gi, 'SUNRAY'],
    [/\bPOET\b/gi, 'POER'],
    [/\bDANPER\b/gi, 'DAMPER'],
    [/\b(NECSITO|NESECITO|NESESITO)\b/gi, 'NECESITO'],
    [/\bNIEBLINEROS?\b/gi, 'NEBLINERO'],
    [/\bQUIEROCOTIZAR\b/gi, 'QUIERO COTIZAR'],
    [/\bHAFEY\b/gi, 'HAFEI'],
    [/\bSC35\b/gi, 'CS35'],
    [/\bSC15\b/gi, 'CS15'],
    [/(\s)\.([12])(\d)\b/g, '$1$2.$3'],
    [/\b(STANDART|EST[AÁ]NDAR|STD)\b/gi, 'STANDARD'],
    // Piezas con errores fonéticos reales en los chats y frases separadas ("para choque", "para cheque", "tracera", "idquerda", "valvula psv")
    [/\bPARA\s+(?:EL\s+|LA\s+)?CH[OÓE]QUES?\b/gi, 'PARACHOQUE'],
    [/\b(TRACER[OA]S?|TRASER[OA]S?)\b/gi, 'TRASERO'],
    [/\b(DELANTER[OA]S?)\b/gi, 'DELANTERO'],
    [/\b(IDQUERD[OA]S?|ISQUIERD[OA]S?|IZQUERD[OA]S?|IZQUOERD[OA]S?|IZQUIERD[OA]S?)\b/gi, 'IZQUIERDO'],
    [/\b(DERECH[OA]S?)\b/gi, 'DERECHO'],
    [/\bVALVULAS?\s+PSV\b/gi, 'VALVULA PCV'],
    [/\bPSV\b/gi, 'PCV'],
    [/\b(VALVULAS?\s+PCV|TERMOSTATOS?|RADIADORES?|ALTERNADORES?)\s+(?:PARA|DE|DEL)\s+(?:EL\s+)?MOTOR\b/gi, '$1'],
    [/\b(EMBRIAGUE|EMBRIAGE|EMBRIAJE|EMBRAGUES)\b/gi, 'EMBRAGUE'],
    [/\b(FUJIAS|BUJIQS|BUGIAS|BUJIAS)\b/gi, 'BUJIA'],
    [/\bPISTONES\b/gi, 'PISTON'],
    [/\bVALVULAS\b/gi, 'VALVULA'],
    [/\bRETENES\b/gi, 'RETEN'],
    [/\bSOPORTES\b/gi, 'SOPORTE'],
    [/\bSENSORES\b/gi, 'SENSOR'],
    [/\bFILTROS\b/gi, 'FILTRO'],
    [/\bCORREAS\b/gi, 'CORREA'],
    [/\bRADIADORES\b/gi, 'RADIADOR'],
    [/\bTERMOSTATOS\b/gi, 'TERMOSTATO'],
    [/\bALTERNADORES\b/gi, 'ALTERNADOR'],
    [/\bHOMOCINETICAS\b/gi, 'HOMOCINETICA'],
    [/\bCREMALLERAS\b/gi, 'CREMALLERA'],
    [/\bEMPAQUETADURAS\b/gi, 'EMPAQUETADURA'],
    [/\bINYECTORES\b/gi, 'INYECTOR'],
    [/\bBOCO\b/gi, 'OPTICO FOCO'],
    [/\bMASAS?\s+(DELANTERAS?|TRASERAS?|RUEDAS?)\b/gi, 'MAZA $1'],
    [/\bMASAS?\b/gi, 'MAZA'],
    [/\bMAZAS\b/gi, 'MAZA'],
    [/\bMOLDURAS\b/gi, 'MOLDURA'],
    [/\bCUERPOS\b/gi, 'CUERPO'],
    [/\bACELERACIONES\b/gi, 'ACELERACION'],
    [/\b(SOPORTE\s+DE\s+HUESO|HUESITO)\b/gi, 'SOPORTE MOTOR TRASERO'],
    [/\b(BULBO|VULVO)\s+(DE\s+)?TEMPERATURA\b/gi, 'SENSOR TEMPERATURA'],
    [/\bESTREMOS\b/gi, 'EXTREMO TERMINAL'],
    [/\b(ARACHOQUES?|PARACHOQUES?|PARACHOQ|PARACHOQE)\b/gi, 'PARACHOQUE'],
    [/\bPARACHOQUE\s+FRONTAL\b/gi, 'PARACHOQUE DELANTERO'],
    [/\b(LADO\s+)?(PILOTO|CHOFER|CONDUCTOR)\b/gi, 'IZQUIERDO LH'],
    [/\b(LADO\s+)?(COPILOTO|ACOMPAÑANTE|ACOMPANANTE|PASAJERO)\b/gi, 'DERECHO RH'],
    [/\bM[EÉ]NSULAS?\b/gi, 'MENSULA'],
    [/\bNEBLINEROS\b/gi, 'NEBLINERO'],
    [/\bOPTICOS\b/gi, 'OPTICO'],
    [/\bFOCOS\b/gi, 'FOCO'],
    [/\bESPEJOS\b/gi, 'ESPEJO'],
    [/\bTAPABARROS\b/gi, 'TAPABARRO'],
    [/\bGUARDABARROS?\b/gi, 'TAPABARRO GUARDAFANGO'],
    [/\bGUARDAFANGOS\b/gi, 'GUARDAFANGO'],
    [/\bPARABRISAS\b/gi, 'PARABRISA'],
    [/\bPORTALONES\b/gi, 'PORTALON'],
    [/\bMALETEROS?\b/gi, 'PORTALON MALETERO'],
    [/\bRELOJ\s+(?:DE\s+)?AIRBAG\b/gi, 'CINTA AIRBAG'],
    [/\bSERPENTINA\b/gi, 'CINTA AIRBAG'],
    [/\bPATA\s+(?:DE\s+)?MOTOR\b/gi, 'SOPORTE MOTOR'],
    [/\bPATA\s+(?:DE\s+)?CAJA\b/gi, 'SOPORTE CAJA'],
    [/\bMOTOR\s+(?:DE\s+)?ARRANQUE\b/gi, 'MOTOR PARTIDA'],
    [/\bRADIADOR\s+(?:DE\s+)?(?:AIRE\s+ACONDICIONADO|A\/C|AC)\b/gi, 'CONDENSADOR'],
    [/\bBANDEJAS\b/gi, 'BANDEJA'],
    [/\bROTULAS\b/gi, 'ROTULA'],
    [/\bBIELETAS\b/gi, 'BIELETA'],
    [/\bCAZOLETAS\b/gi, 'CAZOLETA'],
    [/\bTERMINALES\b/gi, 'TERMINAL'],
    [/\bAXIALES\b/gi, 'AXIAL'],
    [/\bAMORTIGUADORES\b/gi, 'AMORTIGUADOR'],
    [/\bPASTILLAS?\s+(?:DE\s+)?FRENOS?\b/gi, 'PASTILLAS DE FRENO'],
    [/\bBOMBAS?\s+(?:DE\s+)?FRENOS?\b/gi, 'BOMBA FRENO'],
    [/\bBOMBAS?\s+(?:DE\s+)?EMBRAGUES?\b/gi, 'BOMBA EMBRAGUE'],
    [/\bBOMBAS?\s+(?:DE\s+)?AGUAS?\b/gi, 'BOMBA AGUA'],
    [/\bBOMBAS?\s+(?:DE\s+)?ACEITES?\b/gi, 'BOMBA ACEITE'],
    [/\bBOMBAS?\s+(?:DE\s+)?(?:BENCINA|COMBUSTIBLE|GASOLINA)\b/gi, 'BOMBA BENCINA'],
    [/\bBOMBAS?\s+(?:DE\s+)?DIRECCI[OÓ]N(?:\s+HIDR[AÁ]ULICA)?\b/gi, 'BOMBA DIRECCION HIDRAULICA'],
    [/\bBOMBIN(?:ES)?\s+(?:DE\s+)?FRENOS?\b/gi, 'BOMBIN FRENO'],
    [/\bBOMBIN(?:ES)?\s+(?:DE\s+)?EMBRAGUES?\b/gi, 'BOMBIN EMBRAGUE'],
    [/\bDISCOS?\s+(?:DE\s+)?FRENOS?\b/gi, 'DISCO FRENO'],
    [/\bTAMBORES?\s+(?:DE\s+)?FRENOS?\b/gi, 'TAMBOR FRENO'],
    [/\bBALATAS?\s+(?:DE\s+)?FRENOS?\b/gi, 'BALATA FRENO'],
    [/\bPIOLAS?\s+(?:DE\s+)?FRENOS?\b/gi, 'PIOLA FRENO'],
    [/\bPIOLAS?\s+(?:DE\s+)?EMBRAGUES?\b/gi, 'PIOLA EMBRAGUE'],
    [/\bPIOLAS?\s+(?:DE\s+)?(?:CAMBIOS?|SELECTORA)\b/gi, 'PIOLA CAMBIO'],
  ];

  for (const [regex, reemplazo] of reemplazos) {
    t = t.replace(regex, reemplazo);
  }
  return t;
}

/**
 * Extrae una patente chilena válida (4 letras + 2 dígitos o 2 letras + 4 dígitos) desde un texto libre.
 */
function extraerPatenteDesdeTexto(texto = '') {
  const limpio = String(texto || '').toUpperCase();
  const explicito = limpio.match(
    /\b(?:PATENTE|PPU)\s*[:#-]?\s*([B-DF-HJ-NP-TV-Z]{4}[-\s·]?\d{2}|[A-Z]{2}[-\s·]?\d{4})\b/
  );
  if (explicito) {
    return explicito[1].replace(/[-\s·]/g, '');
  }

  const moderna = limpio.match(/\b([B-DF-HJ-NP-TV-Z]{4})[-\s·]?(\d{2})\b/);
  if (moderna) {
    const candidata = `${moderna[1]}${moderna[2]}`;
    return candidata;
  }

  // Soportar patentes chilenas escritas con espacio entre pares de consonantes (ej. "LG DF21", "LG DF 21", "LG-DF-21")
  const modernaSeparada = limpio.match(
    /\b([B-DF-HJ-NP-TV-Z]{2})[-\s·]+([B-DF-HJ-NP-TV-Z]{2})[-\s·]?(\d{2})\b/
  );
  if (modernaSeparada) {
    return `${modernaSeparada[1]}${modernaSeparada[2]}${modernaSeparada[3]}`;
  }

  return null;
}

/**
 * Detecta un VIN de 17 caracteres alfanuméricos si el cliente lo envía en el chat (ej. Caso C20/C73 Luna).
 */
function extraerVinDesdeTexto(texto = '') {
  const limpio = String(texto || '').toUpperCase();
  const match = limpio.match(/\b([A-HJ-NPR-Z0-9]{17})\b/);
  return match ? match[1] : '';
}

const TOKENS_NO_SUBMODELO_VEHICULO = new Set([
  'MT', 'AT', 'CVT', 'AUT', 'MEC', '4X2', '4X4', '2WD', '4WD', 'AWD',
  'GL', 'GLS', 'GLX', 'STD', 'DLX', 'LUX', 'LUXURY', 'COMFORT', 'ELITE', 'SPORT',
  'SEDAN', 'HB', 'HATCHBACK', 'SUV', 'VAN', 'CARGO', 'TRUCK', 'PICKUP', 'PASAJERO', 'PASAJEROS',
  'MINIBUS', 'FURGON', 'CAMION', 'CAMIONETA', 'DCAB', 'SCAB', 'DOBLE', 'CABINA', 'SIMPLE', 'BOX', 'CHASIS', 'CHASSIS',
  'WORK', 'PRO', 'PLUS', 'MAX', 'GF', 'GC', 'GS', '4P', '5P', 'TM', 'OTTO', 'LTS', 'LT',
  'VVT', 'CRDI', 'HDI', 'TDI', 'TURBO', '16V', '8V', 'DOHC', 'SOHC', 'DIESEL', 'BENCINA', 'EURO4', 'EURO5', 'EURO6',
]);

/**
 * Limpia el modelo devuelto por Boostr o Firestore (ej. "AX5 1.4" -> modelo: "AX5", motor: "1.4")
 * aplicando las mismas reglas de normalización de `20_fitment.sql` de Luna (`soluparts-agent`).
 */
function limpiarModeloYExtraerMotorVehiculo({ marcaRaw = '', modeloRaw = '', motorRaw = '' }) {
  const marcaNorm = normalizarTextoAutomotriz(String(marcaRaw || ''))
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  let modeloNorm = normalizarTextoAutomotriz(String(modeloRaw || ''))
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  let motorNorm = String(motorRaw || '').trim();

  if (marcaNorm && modeloNorm.startsWith(`${marcaNorm} `)) {
    modeloNorm = modeloNorm.slice(marcaNorm.length + 1).trim();
  }

  const cilindradasDetectadas = [];
  const tokensLimpios = [];
  for (const tok of modeloNorm.split(/[\s-]+/).filter(Boolean)) {
    if (/^\d\.\d(?:T|L)?$/i.test(tok)) {
      cilindradasDetectadas.push(tok.replace(/L$/i, ''));
      continue;
    }
    if (TOKENS_NO_SUBMODELO_VEHICULO.has(tok) && !(tok === 'GS' && marcaNorm === 'MG')) {
      continue;
    }
    tokensLimpios.push(tok);
  }

  const modeloFinal = tokensLimpios.join(' ').trim() || modeloNorm;
  if (cilindradasDetectadas.length > 0) {
    const cil = cilindradasDetectadas[0];
    if (!motorNorm) {
      motorNorm = cil;
    } else if (!motorNorm.includes(cil)) {
      motorNorm = `${cil} · ${motorNorm}`;
    }
  }

  return {
    marca: marcaNorm,
    modelo: modeloFinal,
    motor: motorNorm,
  };
}

/**
 * Co-Piloto en vivo conectado al cerebro de Luna (`soluparts-chat` — Conversational Analytics sobre BigQuery `v_agente_catalogo`).
 * Permite que Repuestín aproveche el 100% del conocimiento de compatibilidad, alias y curación humana de Luna,
 * filtrando estrictamente el resultado por el inventario vendible en FácilRepuestos (stock Santiago + Rancagua > 0, excluyendo La Serena).
 */
async function consultarCerebroLunaSoluparts({
  sesionId = '',
  textoConsulta = '',
  vehiculo = null,
  itemsInventario = [],
}) {
  const endpointLuna =
    process.env.SOLUPARTS_CHAT_URL ||
    'https://soluparts-chat-659398845854.southamerica-west1.run.app/chat';
  try {
    const partesVeh = [
      vehiculo?.marca && vehiculo.marca !== 'MULTIMARCA' ? vehiculo.marca : '',
      vehiculo?.modelo || '',
      vehiculo?.anio ? `año ${vehiculo.anio}` : '',
      vehiculo?.patente ? `patente ${vehiculo.patente}` : '',
    ]
      .filter(Boolean)
      .join(' ');

    const consultaUpper = String(textoConsulta || '').toUpperCase();
    const promptLuna =
      partesVeh && (!vehiculo?.modelo || !consultaUpper.includes(String(vehiculo.modelo).toUpperCase()))
        ? `${textoConsulta} (${partesVeh})`.trim()
        : String(textoConsulta || '').trim();

    if (!promptLuna) return { itemsEncontrados: [], respuestaLuna: '' };

    const sesionLunaPersistente =
      `frp-luna-${String(sesionId || 'anon').replace(/[^a-zA-Z0-9-]/g, '').slice(-28)}` || 'frp-luna-anon';

    const resp = await fetch(endpointLuna, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sesion: sesionLunaPersistente,
        texto: promptLuna,
      }),
      signal: AbortSignal.timeout(16000),
    });

    if (!resp.ok) return { itemsEncontrados: [], respuestaLuna: '' };
    const json = await resp.json();
    const respuestaLuna = String(json?.respuesta || '').trim();
    if (!respuestaLuna) return { itemsEncontrados: [], respuestaLuna: '' };

    const respuestaUpper = respuestaLuna.toUpperCase();
    const skusDetectados = [];
    const regexSku = /\b([A-Z]{2,4}-[A-Z0-9]{2,5}(?:-[A-Z0-9]{2,5}){0,2})\b/g;
    let m;
    while ((m = regexSku.exec(respuestaUpper)) !== null) {
      const candSku = m[1].replace(/^FRP-SOL-/, '');
      if (/\d/.test(candSku) && !skusDetectados.includes(candSku)) {
        skusDetectados.push(candSku);
      }
    }

    if (skusDetectados.length === 0) {
      return { itemsEncontrados: [], respuestaLuna };
    }

    const itemsCandidatos = [];
    for (const skuSol of skusDetectados) {
      const itemMatch = itemsInventario.find(
        (it) =>
          it.nodoAilooId === 'soluparts' &&
          (String(it.codigo || '').toUpperCase() === skuSol ||
            String(it.skuPublicoFrp || '').toUpperCase() === `FRP-SOL-${skuSol}`)
      );
      if (!itemMatch) continue;
      const stockSinSerena =
        itemMatch.stockSantiago !== undefined || itemMatch.stockRancagua !== undefined
          ? Math.max(0, Number(itemMatch.stockSantiago || 0) + Number(itemMatch.stockRancagua || 0))
          : Number(itemMatch.stock || 0);
      if (stockSinSerena > 0) {
        itemsCandidatos.push(itemMatch);
      }
    }

    // Si ya conocemos el modelo específico del cliente (ej. "AX5") y Luna devolvió varios SKUs de distintos modelos,
    // priorizar únicamente los que coinciden con el modelo del cliente
    const modeloBaseCliente = String(vehiculo?.modelo || '')
      .toUpperCase()
      .split(/[\s-]+/)
      .filter((tok) => Boolean(tok) && !/^\d\.\d(?:T|L)?$/i.test(tok) && !TOKENS_NO_SUBMODELO_VEHICULO.has(tok))[0] || '';

    if (modeloBaseCliente && itemsCandidatos.length > 1) {
      const rxMod = new RegExp(`\\b${modeloBaseCliente}\\b`, 'i');
      const filtradosPorModelo = itemsCandidatos.filter((it) => rxMod.test(String(it.nombre || '')));
      if (filtradosPorModelo.length > 0) {
        return { itemsEncontrados: filtradosPorModelo, respuestaLuna };
      }
    }

    return { itemsEncontrados: itemsCandidatos, respuestaLuna };
  } catch {
    return { itemsEncontrados: [], respuestaLuna: '' };
  }
}

/**
 * Resuelve datos del vehículo a partir de una patente o del texto normalizado del mensaje.
 */
async function resolverVehiculoOmnicanal({ patenteInput = '', textoMensaje = '', vehiculoActual = null }) {
  const textoNorm = normalizarTextoAutomotriz(textoMensaje);
  const patenteDetectada =
    String(patenteInput || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '') || extraerPatenteDesdeTexto(textoNorm);
  const vinDetectado = extraerVinDesdeTexto(textoNorm);

  // 1) Si hay patente detectada, buscar en Padrón Demo/Luna, Firestore `vehiculos` o Boostr
  if (patenteDetectada && patenteDetectada.length === 6) {
    if (PADRON_PATENTES_DEMO[patenteDetectada]) {
      return {
        ...PADRON_PATENTES_DEMO[patenteDetectada],
        vin: vinDetectado || PADRON_PATENTES_DEMO[patenteDetectada].vin,
      };
    }

    try {
      const snap = await db
        .collection('vehiculos')
        .where('patente', '==', patenteDetectada)
        .limit(1)
        .get();
      if (!snap.empty) {
        const v = snap.docs[0].data();
        const limpioFs = limpiarModeloYExtraerMotorVehiculo({
          marcaRaw: v.marca || '',
          modeloRaw: v.modelo || '',
          motorRaw: v.motor || v.version || '',
        });
        return {
          patente: patenteDetectada,
          marca: limpioFs.marca,
          modelo: limpioFs.modelo,
          anio: Number(v.anio || v.año || 0) || null,
          motor: limpioFs.motor,
          vin: vinDetectado || String(v.vin || v.chasis || ''),
          fuente: 'firestore_vehiculos',
        };
      }
    } catch {
      // Ignorar fallo de lectura
    }

    if (process.env.BOOSTR_API_KEY) {
      try {
        const resp = await fetch(`https://api.boostr.cl/vehicle/${patenteDetectada}.json`, {
          headers: {
            'X-API-KEY': process.env.BOOSTR_API_KEY,
            accept: 'application/json',
          },
        });
        if (resp.ok) {
          const json = await resp.json();
          const d = json?.data || {};
          if (d.make || d.brand) {
            const limpioBoostr = limpiarModeloYExtraerMotorVehiculo({
              marcaRaw: d.make || d.brand || '',
              modeloRaw: d.model || '',
              motorRaw: d.engine || d.version || '',
            });
            return {
              patente: patenteDetectada,
              marca: limpioBoostr.marca,
              modelo: limpioBoostr.modelo,
              anio: Number(d.year || 0) || null,
              motor: limpioBoostr.motor,
              vin: vinDetectado || String(d.vin || ''),
              fuente: 'boostr_api_live',
            };
          }
        }
      } catch {
        // Fallback silencioso
      }
    }
  }

  // 2) Inferir marca, modelo y año desde el texto libre normalizado (quitando tildes para que "Fotón" == "FOTON", "Citroën" == "CITROEN")
  const upper = textoNorm
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const esNegacionDeVehiculo =
    /\b(NO\s+ES\s+(?:UN|UNA|MI)|ESTAS?\s+TOMANDO\s+MAL|TE\s+EQUIVOCASTE\s+DE\s+AUTO|NO\s+TENGO\s+UN)\b/i.test(
      upper
    );

  // Si el cliente está corrigiendo al bot ("no es una toyota", "estás tomando mal las cosas"),
  // NO extraer la marca negada como si fuera su auto y limpiar el vehículo erróneo.
  if (esNegacionDeVehiculo && !patenteDetectada) {
    return null;
  }

  let marca = '';
  let modelo = '';
  let anio = null;
  let motor = '';

  for (const m of MARCAS_CONOCIDAS) {
    const regexM = new RegExp(`\\b${m}\\b`, 'i');
    if (regexM.test(upper)) {
      marca = m;
      break;
    }
  }

  const entradasModelosOrdenadas = Object.entries(MODELOS_A_MARCA).sort(
    (a, b) => b[0].length - a[0].length
  );
  // Nombres genéricos de carrocería que solo pueden actuar como modelo si no desplazan a un modelo real
  const MODELOS_CARROCERIA_GENERICOS = new Set([
    'TRUCK', 'VAN', 'CARGO', 'PICKUP', 'MINIBUS', 'FURGON', 'CAMION', 'CAMIONETA', 'SEDAN', 'SUV', 'BOX', 'CHASIS',
  ]);
  const modelosDetectadosEnTexto = [];
  for (const [mod, marcaAsoc] of entradasModelosOrdenadas) {
    // Evitar confundir el repuesto "múltiple de escape" / "tubo de escape" / "línea de escape" con el modelo "FORD ESCAPE"
    if (
      mod === 'ESCAPE' &&
      !/\bFORD\b/i.test(upper) &&
      /\b(MULTIPLE|TUBO|LINEA|EMPAQUETADURA|VALVULA|SILENCIADOR|CATALITICO|FLEXIBLE|COLA|GOMA|SOPORTE|SISTEMA|MANIFOLD|SENSOR)\s+(?:DE\s+|DEL\s+)?ESCAPE\b/i.test(
        upper
      )
    ) {
      continue;
    }
    const regexMod = new RegExp(`\\b${mod}\\b`, 'i');
    if (regexMod.test(upper)) {
      modelosDetectadosEnTexto.push({ mod, marcaAsoc });
    }
  }

  if (modelosDetectadosEnTexto.length > 0) {
    // Priorizar siempre un modelo específico (y de la marca detectada, ej. FOTON MIDI) por sobre términos genéricos como "TRUCK" / "VAN" / "CARGO"
    const especificosDeMarca = marca
      ? modelosDetectadosEnTexto.filter(
          (m) => m.marcaAsoc === marca && !MODELOS_CARROCERIA_GENERICOS.has(m.mod)
        )
      : [];
    const especificosCualquiera = modelosDetectadosEnTexto.filter(
      (m) => !MODELOS_CARROCERIA_GENERICOS.has(m.mod)
    );
    const elegido =
      especificosDeMarca[0] ||
      especificosCualquiera[0] ||
      (marca ? modelosDetectadosEnTexto.find((m) => m.marcaAsoc === marca) : null) ||
      modelosDetectadosEnTexto[0];
    if (elegido) {
      modelo = elegido.mod;
      if (!marca) marca = elegido.marcaAsoc;
    }
  }

  let conflictoModeloDetectado = null;
  const modeloBasePrevio = String(vehiculoActual?.modelo || '')
    .trim()
    .toUpperCase()
    .split(/[\s-]+/)[0] || '';
  const modeloBaseNuevo = String(modelo || '')
    .trim()
    .toUpperCase()
    .split(/[\s-]+/)[0] || '';

  // Si ya había un modelo resuelto en sesión:
  // 1) "TRUCK", "VAN", "CARGO", etc. solo se ignoran cuando la marca del turno es la misma de la sesión o no se menciona marca.
  //    Si el cliente menciona explícitamente una marca distinta (ej. "ahora busco para mi DFSK Truck"), TRUCK sí se usa como modelo del nuevo auto.
  // 2) Si el mensaje menciona otro modelo no genérico distinto del modelo previo sin patente nueva (y no es un cambio explícito de auto con pieza nueva),
  //    conservar el modelo previo y marcar el conflicto para preguntar al cliente.
  const marcaPrevUpper = String(vehiculoActual?.marca || '').trim().toUpperCase();
  const esMismaMarcaOSinMarca =
    !marca || !marcaPrevUpper || marcaPrevUpper === 'MULTIMARCA' || marca === marcaPrevUpper;

  if (modeloBasePrevio && modeloBaseNuevo && !patenteDetectada) {
    if (MODELOS_CARROCERIA_GENERICOS.has(modeloBaseNuevo) && esMismaMarcaOSinMarca) {
      modelo = vehiculoActual.modelo;
    } else if (
      !MODELOS_CARROCERIA_GENERICOS.has(modeloBaseNuevo) &&
      modeloBaseNuevo !== modeloBasePrevio
    ) {
      conflictoModeloDetectado = {
        marca: marca || vehiculoActual.marca,
        modeloPrevio: vehiculoActual.modelo,
        anioPrevio: vehiculoActual.anio || null,
        modeloMencionado: modelo,
      };
      modelo = vehiculoActual.modelo;
    }
  }

  const matchAnio = upper.match(/\b(199\d|20[0-2]\d)\b/);
  if (matchAnio) {
    anio = Number(matchAnio[1]);
  }

  const matchMotor = upper.match(
    /\b(\d\.\d(?:\s*(?:CRDI|HDI|TDI|D4CB|GD|MIVEC|TURBO|16V|8V|VVT|DIESEL|CUMMINS|BLUECORE))?)\b/
  );
  if (matchMotor) {
    motor = matchMotor[1].trim();
  }

  // Si el mensaje trae un vehículo nuevo distinto al anterior, actualizar; si no, heredar del contexto
  const cambioDeVehiculo = Boolean(marca && vehiculoActual?.marca && marca !== vehiculoActual.marca);

  if (
    marca ||
    modelo ||
    patenteDetectada ||
    vinDetectado ||
    (vehiculoActual && (anio || motor))
  ) {
    return {
      patente: patenteDetectada || (cambioDeVehiculo ? '' : vehiculoActual?.patente || ''),
      marca: marca || vehiculoActual?.marca || 'MULTIMARCA',
      modelo: modelo || (cambioDeVehiculo ? '' : vehiculoActual?.modelo || ''),
      anio: anio || (cambioDeVehiculo ? null : vehiculoActual?.anio || null),
      motor: motor || (cambioDeVehiculo ? '' : vehiculoActual?.motor || ''),
      vin: vinDetectado || (cambioDeVehiculo ? '' : vehiculoActual?.vin || ''),
      fuente: patenteDetectada ? 'inferido_con_patente' : 'inferido_mensaje',
      ...(conflictoModeloDetectado ? { conflictoModelo: conflictoModeloDetectado } : {}),
    };
  }

  return vehiculoActual || null;
}

/**
 * Detecta si la consulta del cliente contiene una duda técnica de calce/medida/compatibilidad
 * o adjunta muestra que amerita escalar al experto del proveedor (Etapa 1).
 */
function detectarDudaTecnicaEscalamiento(texto = '', tieneFotoMuestra = false, candidatoActual = null) {
  const t = String(texto || '').toUpperCase();
  const nombreCandidato = String(candidatoActual?.nombre || '').toUpperCase();

  // 1. Si el cliente especifica cantidad de pernos, hoyos, pines, estrías, dientes u orejas (ej. "es de 4 pernos", "revisa que es de 3 pernos", "la que te mande es de 4 pernos")
  const matchSpecFisica = t.match(
    /\b(\d+\s*(?:PERNOS?|HOYOS?|PINES?|VIAS?|ENCHUFES?|CONECTORES?|DIENTES?|ESTRIAS?|ESTR[IÍ]AS?|OREJAS?))\b/
  );
  if (matchSpecFisica) {
    const specPedida = matchSpecFisica[1].replace(/\s+/g, ' ').trim();
    // Si el cliente cuestiona la foto/publicación o si el candidato no confirma explícitamente esa especificación en su título -> Escalar a mostrador!
    const cuestionaDiferencia =
      /\b(REVISA|PERO|LA\s+QUE\s+TE\s+MANDE|LA\s+MIA|EL\s+MIO|EN\s+LA\s+FOTO|SE\s+VE\s+DE|NO\s+ES\s+DE|DICE\s+QUE\s+ES)\b/.test(
        t
      );
    if (cuestionaDiferencia || !nombreCandidato || !nombreCandidato.includes(specPedida)) {
      return {
        requiereValidacionExperta: true,
        motivo: `Validar especificación física en bodega (${specPedida}): "${texto.slice(0, 160)}"`,
      };
    }
  }

  // 2. Si el cliente advierte que la foto publicada no coincide con su muestra o pide verificar/confirmar físicamente que sea la misma pieza que necesita
  if (
    /\b(REVISA\s+QUE\s+ES|LA\s+QUE\s+TE\s+MANDE\s+ES|EN\s+LA\s+FOTO\s+SE\s+VE|NO\s+SE\s+PARECE|ES\s+DISTINT[OA]\s+A\s+LA\s+FOTO|CONFIRMAME\s+EN\s+BODEGA|VALIDAR\s+EN\s+BODEGA|MEDIR\s+EN\s+BODEGA|CONFIRMAR\s+(?:QUE\s+SEA|SI\s+ES)\s+(?:LA\s+MISMA|EL\s+MISMO|IGUAL|EXACTAMENTE)|ASEGURAR(?:ME)?\s+(?:QUE\s+SEA|DE\s+QUE\s+SEA)\s+(?:LA\s+MISMA|EL\s+MISMO|IGUAL)|VERIFICAR\s+(?:QUE\s+SEA|SI\s+ES)\s+(?:LA\s+MISMA|EL\s+MISMO|IGUAL)|VALIDAR\s+(?:QUE\s+SEA|SI\s+ES)\s+(?:LA\s+MISMA|EL\s+MISMO|IGUAL)|QUIERO\s+CONFIRMAR\s+QUE\s+SEA|MISMA\s+PIEZA\s+QUE\s+NECESITO|MISMO\s+REPUESTO\s+QUE\s+NECESITO|SEA\s+LA\s+MISMA\s+PIEZA|SEA\s+EL\s+MISMO\s+REPUESTO|COMPARAR\s+CON\s+(?:LA\s+MIA|MI\s+MUESTRA|LA\s+FOTO))\b/.test(
      t
    )
  ) {
    return {
      requiereValidacionExperta: true,
      motivo: `Cliente solicita confirmar en mostrador/bodega que la pieza publicada (${nombreCandidato || 'repuesto'}) sea exactamente la misma que necesita: "${texto.slice(0, 160)}"`,
    };
  }

  const patronesDuda = [
    /\b(\d{2,3}\s*MM)\b/,
    /\b(BIMASA|MONOMASA|CONVERSI[OÓ]N)\b/,
    /\b(CU[AÁ]NTOS\s+DIENTES|CU[AÁ]NTOS\s+PERNOS|CU[AÁ]NTOS\s+PINES|ESTRIAS|ESTR[IÍ]AS)\b/,
    /\b(LE\s+SIRVE|LE\s+HACE|CALZA|COMPATIBLE|MISMO\s+CALCE)\b/,
    /\b(CAJA\s+SEXTA|CAJA\s+6TA|CAJA\s+5TA|EURO\s*5|EURO\s*6)\b/,
    /\b(CON\s+ABS|SIN\s+ABS|3\s+OREJAS|2\s+OREJAS)\b/,
    /\b(MEC[AÁ]NICA\s+O\s+EL[EÉ]CTRICA|HIDR[AÁ]ULICA\s+O\s+EL[EÉ]CTRICA)\b/,
  ];

  for (const reg of patronesDuda) {
    if (reg.test(t)) {
      return {
        requiereValidacionExperta: true,
        motivo: `Validación técnica de compatibilidad solicitada por cliente: "${texto.slice(0, 140)}"`,
      };
    }
  }

  if (tieneFotoMuestra && /\b(MUESTRA|FOTO|ROTO|VIEJO|ESTE|IGUAL|PERNOS|PINES|MEDIDA)\b/i.test(t)) {
    return {
      requiereValidacionExperta: true,
      motivo: 'Cliente adjunta fotografía de muestra física para confirmar equivalencia OEM en mostrador.',
    };
  }

  return { requiereValidacionExperta: false, motivo: '' };
}

/**
 * Extrae el nombre limpio del repuesto buscado y su categoría estimada desde un fragmento de texto.
 */
function extraerRepuestoYCategoria(texto = '', vehiculo = null) {
  const textoNorm = normalizarTextoAutomotriz(texto);
  const upper = textoNorm.toUpperCase();

  let categoria = 'Motor';
  if (/\b(PASTILLA|PASTILLAS|DISCO\s+DE\s+FRENO|DISCOS\s+DE\s+FRENO|FRENO|CALIPER|BALATA|PIOLA\s+FRENO)\b/.test(upper))
    categoria = 'Frenos';
  else if (/\b(EMBRAGUE|PRENSA|VOLANTE\s+BIMASA|RODAMIENTO\s+EMPUJE|HORQUILLA)\b/.test(upper))
    categoria = 'Embrague';
  else if (/\b(AMORTIGUADOR|BANDEJA|ROTULA|BIELETA|CAZOLETA|SUSPENSION|ESPIRAL|CREMALLERA|TERMINAL|AXIAL|MAZA)\b/.test(upper))
    categoria = 'Suspensión';
  else if (/\b(FILTRO|ACEITE|AIRE|COMBUSTIBLE|BENCINA|PETROLEO|CABINA|POLEN)\b/.test(upper))
    categoria = 'Filtros';
  else if (
    /\b(BOMBA\s+DE\s+AGUA|TERMOSTATO|RADIADOR|DISTRIBUCION|CORREA|CADENA|TENSOR|CULATA|EMPAQUETADURA|TURBO|INYECTOR|SOPORTE\s+MOTOR|VALVULA|PISTON|ANILLO|RETEN|BOMBA\s+DE\s+ACEITE)\b/.test(
      upper
    )
  )
    categoria = 'Motor';
  else if (/\b(ALTERNADOR|MOTOR\s+DE\s+PARTIDA|BUJIA|BOBINA|CABLE\s+BUJIA|SENSOR|SONDA|FLUJO|CINTA\s+VOLANTE|TELECOMANDO)\b/.test(upper))
    categoria = 'Eléctrico';
  else if (/\b(HOMOCINETICA|TRIPOIDE|EJE|CAJA|TRANSMISION|PIOLA\s+CAMBIO|SELECTORA)\b/.test(upper))
    categoria = 'Transmisión';
  else if (/\b(OPTICO|PARACHOQUE|CAPOT|TAPABARRO|ESPEJO|FOCO|MASCARA|MANILLA|PORTALON|NEBLINERO|MENSULA|FRONTAL|GRILLA|REJILLA)\b/.test(upper))
    categoria = 'Carrocería';

  const ignorar = new Set([
    ...STOPWORDS_BUSQUEDA,
    ...MARCAS_CONOCIDAS.flatMap((m) => m.split(/\s+/)),
    ...Object.keys(MODELOS_A_MARCA),
  ]);
  if (vehiculo?.patente) ignorar.add(vehiculo.patente.toUpperCase());
  if (vehiculo?.anio) ignorar.add(String(vehiculo.anio));
  if (vehiculo?.vin) ignorar.add(vehiculo.vin.toUpperCase());
  if (vehiculo?.motor) {
    for (const mTok of String(vehiculo.motor).toUpperCase().split(/\s+/)) {
      if (mTok) ignorar.add(mTok);
    }
  }

  // Ignorar nombres de comunas/ciudades presentes en el mensaje para que no contaminen la búsqueda del repuesto
  const upperSinTilde = upper.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  for (const c of COMUNAS_Y_CIUDADES_CHILE) {
    const rx = new RegExp(c.patron.source, 'gi');
    for (const m of upperSinTilde.matchAll(rx)) {
      for (const w of String(m[0] || '').split(/\s+/)) {
        if (w) ignorar.add(w.toUpperCase());
      }
    }
  }

  const tokensTodo = upperSinTilde
    .replace(/[^A-Z0-9.\s-]/g, ' ')
    .split(/\s+/)
    .map((tok) => tok.replace(/^[.-]+|[.-]+$/g, ''))
    .filter(Boolean);
  const VOCABULARIO_ATRIBUTOS_REPUESTO = new Set([
    'DELANTERO', 'DELANTERA', 'TRASERO', 'TRASERA', 'IZQUIERDO', 'IZQUIERDA', 'DERECHO', 'DERECHA',
    'LH', 'RH', 'SUPERIOR', 'INFERIOR', 'EXTERIOR', 'INTERIOR', 'CENTRAL', 'LATERAL',
    'COMPLETO', 'COMPLETA', 'KIT', 'SET', 'JUEGO', 'PAR', 'STANDARD', 'SOBREMEDIDA',
    'MECANICO', 'MECANICA', 'HIDRAULICO', 'HIDRAULICA', 'ELECTRICO', 'ELECTRICA', 'ELECTRONICO',
    'ALTA', 'BAJA', 'ADMISION', 'ESCAPE', 'PCV', 'EGR', 'IAC', 'ABS', 'CKP', 'CMP', 'MAP', 'MAF', 'TPS',
    'DEPOSITO', 'TAPA', 'BASE', 'CUERPO', 'GOMA', 'SOPORTE', 'MANGUERA', 'CANERIA', 'POLEA',
    'BRAZO', 'EXTREMO', 'PUNTA', 'COPA', 'LADO', 'CAJA', 'RUEDA', 'PUERTA', 'PORTALON', 'MALETERO',
    'CAPOT', 'PARABRISAS', 'PARABRISA', 'LIMPIAPARABRISAS', 'ALZAVIDRIOS', 'ALZAVIDRIO', 'CALEFACCION',
    'AIRE', 'ACONDICIONADO', 'AGUA', 'ACEITE', 'BENCINA', 'COMBUSTIBLE', 'PETROLEO', 'DIESEL',
    'CABINA', 'POLEN', 'FRENO', 'FRENOS', 'EMBRAGUE', 'CAMBIO', 'CAMBIOS', 'SELECTORA', 'REVERSA',
    'DIRECCION', 'DISTRIBUCION', 'PARTIDA', 'ARRANQUE', 'ALTERNADOR', 'ACCESORIOS', 'MULTICANAL',
    'CIGUENAL', 'LEVA', 'LEVAS', 'BIELA', 'BANCADA', 'AXIAL', 'EMPUJE', 'PILOTO', 'COPILOTO',
    'DIENTES', 'PERNOS', 'PINES', 'ESTRIAS', 'VIAS',
  ]);
  const palabrasCatSet = cacheCatalogoAgente.palabrasPiezasCatalogo || null;

  const esTokenRepuestoValido = (tok = '') => {
    if (!tok) return false;
    if (/^FRP-[A-Z]{2,4}-[A-Z0-9-]+$/i.test(tok)) return true;
    if (/^[A-Z0-9]{4,8}-[A-Z0-9]{3,8}$/i.test(tok)) return true;
    if (/^\d+(?:\.\d+)?(?:MM|CM|PULG|W\d+)$/i.test(tok)) return true;
    if (/^\d{5,13}$/.test(tok)) return true;
    if (VOCABULARIO_ATRIBUTOS_REPUESTO.has(tok)) return true;
    if (palabrasCatSet && palabrasCatSet.has(tok)) return true;
    const sing =
      tok.endsWith('ES') && tok.length > 4
        ? tok.slice(0, -2)
        : tok.endsWith('S') && tok.length > 3
        ? tok.slice(0, -1)
        : tok;
    if (VOCABULARIO_ATRIBUTOS_REPUESTO.has(sing)) return true;
    if (palabrasCatSet && palabrasCatSet.has(sing)) return true;
    return false;
  };

  const tokensCandidatos = Array.from(
    new Set(
      tokensTodo.filter(
        (tok) =>
          !ignorar.has(tok) &&
          !/^\d{4}$/.test(tok) &&
          !/^\d\.\d(?:T|L|TD|TDI|HDI)?$/i.test(tok) &&
          (tok.length >= 3 || tok === 'LH' || tok === 'RH')
      )
    )
  );
  const tokensValidadosCatalogo = tokensCandidatos.filter(esTokenRepuestoValido);
  const tokensRepuesto =
    tokensValidadosCatalogo.length > 0 ? tokensValidadosCatalogo : tokensCandidatos;

  // Si contiene tanto TAPABARRO como GUARDAFANGO por expansión de "GUARDABARRO", mostrar "GUARDABARRO / TAPABARRO" limpio en el resumen
  const tokensParaResumen = tokensRepuesto.filter(
    (t, idx, arr) => !(t === 'GUARDAFANGO' && arr.includes('TAPABARRO')) && !(t === 'LH' && arr.includes('IZQUIERDO')) && !(t === 'RH' && arr.includes('DERECHO'))
  );

  const resumenRepuesto =
    tokensParaResumen.length > 0
      ? tokensParaResumen.slice(0, 6).join(' ')
      : textoNorm.replace(/\s+/g, ' ').trim().slice(0, 70);

  return {
    tokensRepuesto,
    resumenRepuesto: resumenRepuesto.toUpperCase(),
    categoria,
  };
}

/**
 * Agente 1 NLU: Detecta cláusulas de negación o corrección explícita del cliente
 * (ej. "necsito el axial , no los metales", "pero busco el alternador", "no la correa")
 * para:
 *  1) Eliminar la cláusula negada antes de dividir en subconsultas (evitando que ", no los metales" se busque como segundo repuesto).
 *  2) Extraer `palabrasExcluidas` que el buscador (Agente 2) tiene prohibido devolver.
 */
function extraerNegacionesYCorreccionesAgente1(texto = '', carritoActual = []) {
  let textoLimpio = String(texto || '');
  const palabrasExcluidasSet = new Set();
  const skusExcluidosSet = new Set();
  let esFraseCorrectiva = false;

  // 0) Patrón "no es/quiero el <X> sino / si no / solo <Y>" (ej. "No quiero el parachoque solo marco bisel", "No es el bisel neblinero si no el marco bisel que se ve en la foto")
  const regexNoXSinoY =
    /\bno\s+(?:es|quiero|busco|necesito)\s+(?:el\s+|la\s+|los\s+|las\s+|un\s+|una\s+)?([A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9\s]{3,35}?)\s+(?:sino|si\s+no|solo|solamente|mas\s+bien)\s+(?:el\s+|la\s+|los\s+|las\s+|un\s+|una\s+)?([A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9\s]{3,60})/i;
  const matchSino = textoLimpio.match(regexNoXSinoY);
  if (matchSino) {
    esFraseCorrectiva = true;
    const negadoRaw = normalizarTextoAutomotriz(matchSino[1])
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    const pedidoRaw = normalizarTextoAutomotriz(matchSino[2])
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\bQUE\s+SE\s+VE\s+EN\s+LA\s+FOTO\b/g, '')
      .trim();
    const palabrasPedidas = new Set(pedidoRaw.split(/\s+/).filter(Boolean));
    for (const w of negadoRaw.split(/\s+/).filter((t) => t.length >= 3 && !STOPWORDS_BUSQUEDA.has(t))) {
      // No excluir palabras que también forman parte de lo que el cliente SÍ pide o que son ubicaciones (NEBLINERO)
      if (!palabrasPedidas.has(w) && w !== 'NEBLINERO') {
        palabrasExcluidasSet.add(w);
      }
    }
    if (Array.isArray(carritoActual)) {
      for (const it of carritoActual) {
        if (it?.skuPublicoFrp) skusExcluidosSet.add(String(it.skuPublicoFrp).toUpperCase());
      }
    }
    textoLimpio = pedidoRaw;
  } else {
    // 1) Detectar cláusulas con "no el/la/los/las <pieza>" o "sin <pieza>"
    const regexClausulaNegada =
      /(?:[,;.]|\bpero\b|\by\b|^)\s*(?:no\s+(?:el\s+|la\s+|los\s+|las\s+|un\s+|una\s+|quiero\s+(?:el\s+|la\s+|los\s+|las\s+)?|busco\s+(?:el\s+|la\s+|los\s+|las\s+)?|es\s+(?:el\s+|la\s+|los\s+|las\s+)?)?|sin\s+(?:el\s+|la\s+|los\s+|las\s+)?)([A-Za-zÁÉÍÓÚÜÑáéíóúüñ]{3,20}(?:\s+[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]{3,20})?)/gi;

    textoLimpio = textoLimpio.replace(regexClausulaNegada, (matchCompleto, grupoNegado) => {
      esFraseCorrectiva = true;
      const normNeg = normalizarTextoAutomotriz(grupoNegado)
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      for (const w of normNeg.split(/\s+/).filter((t) => t.length >= 3 && !STOPWORDS_BUSQUEDA.has(t))) {
        palabrasExcluidasSet.add(w);
        if (w.endsWith('ES') && w.length > 4) palabrasExcluidasSet.add(w.slice(0, -2));
        if (w.endsWith('S') && w.length > 3) palabrasExcluidasSet.add(w.slice(0, -1));
      }
      return ' ';
    });
  }

  // 2) Si el cliente corrige con "pero busco el <X>" / "pero necesito el <X>" teniendo un ítem en el carrito cuya primera palabra NO está en <X>,
  //    excluir automáticamente esa primera palabra errónea del ítem anterior y su SKU.
  const normTextoActual = normalizarTextoAutomotriz(textoLimpio)
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (/\b(PERO\s+(?:BUSCO|NECESITO|QUIERO|PEDI)|NO\s+ES\s+ES[EA]|TE\s+PEDI)\b/.test(normTextoActual)) {
    esFraseCorrectiva = true;
  }
  if (esFraseCorrectiva && Array.isArray(carritoActual) && carritoActual.length > 0) {
    for (const it of carritoActual) {
      if (it?.skuPublicoFrp) skusExcluidosSet.add(String(it.skuPublicoFrp).toUpperCase());
      const primeraPalabraItem = String(it.nombre || '')
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/^(?:JUEGO|KIT|SET|PAR)\s+(?:DE\s+)?/, '')
        .split(/\s+/)[0];
      if (
        primeraPalabraItem &&
        primeraPalabraItem.length >= 4 &&
        !normTextoActual.includes(primeraPalabraItem) &&
        !['MOLDURA', 'MARCO', 'BISEL'].includes(primeraPalabraItem)
      ) {
        palabrasExcluidasSet.add(primeraPalabraItem);
      }
    }
  }

  return {
    textoSinNegaciones: textoLimpio.replace(/\s+/g, ' ').trim() || String(texto || '').trim(),
    palabrasExcluidas: Array.from(palabrasExcluidasSet),
    skusExcluidos: Array.from(skusExcluidosSet),
    esFraseCorrectiva,
  };
}

/**
 * Divide un mensaje de cliente con múltiples repuestos (ej. "Necesito filtro de aire changan a500 y juego de bujías",
 * o listas con viñetas/saltos de línea como en C01, C08, C12, C51 de Luna) en sub-consultas individuales.
 */
function extraerMultiplesRepuestos(texto = '', vehiculo = null, carritoActual = []) {
  const { textoSinNegaciones, palabrasExcluidas, skusExcluidos, esFraseCorrectiva } =
    extraerNegacionesYCorreccionesAgente1(texto, carritoActual);
  const textoNorm = normalizarTextoAutomotriz(textoSinNegaciones);

  // Separar por saltos de línea, viñetas, comas o conjunción " y " / " + " cuando separan piezas distintas (sin partir guiones internos de SKUs como FRP-SOL-PIO-REV-001)
  const fragmentosBrutos = textoNorm
    .split(/(?:\r?\n|(?:[,;•*]+|(?:^|\s+)-\s+)|\s+\+\s+|\s+y\s+(?=(?:\d+\s+|par\s+de\s+)?(?:juegos?|kits?|filtros?|pastillas?|discos?|bujias?|bobinas?|amortiguador(?:es)?|bandejas?|correas?|bombas?|termostatos?|empaquetaduras?|homocineticas?|cintas?|opticos?|parachoques?|espejos?|radiador(?:es)?|sensor(?:es)?|soportes?|mazas?|rodamientos?|bieletas?|terminal(?:es)?|axial(?:es)?|cremalleras?|piolas?|embragues?|focos?|neblineros?|cazoletas?|reten(?:es)?|mensulas?|capots?|tapabarros?|mascaras?|manillas?|portalon(?:es)?|condensador(?:es)?|electroventilador(?:es)?|culatas?|valvulas?|piston(?:es)?|anillos?|alternador(?:es)?|tambor(?:es)?|calipers?|balatas?|multiples?)\b))/i)
    .map((s) => s.trim())
    .filter((s) => s.length >= 3);

  const subConsultas = [];
  const vistos = new Set();

  for (const frag of fragmentosBrutos) {
    const info = extraerRepuestoYCategoria(frag, vehiculo);
    if (info.tokensRepuesto.length === 0) continue;
    const clave = info.tokensRepuesto.slice(0, 4).join('_');
    if (vistos.has(clave)) continue;
    vistos.add(clave);
    subConsultas.push({
      fragmentoOriginal: frag,
      tienePiezaReal: contieneRepuestoRealOCodigo(frag, info.tokensRepuesto),
      palabrasExcluidas,
      skusExcluidos,
      esFraseCorrectiva,
      ...info,
    });
  }

  // Si el cliente envió varios mensajes/líneas (ej: "Hola" + "Patente KDSH15" + "Pastillas de freno"),
  // quedarnos solo con los fragmentos que contienen repuestos reales para no tratar saludos/datos del auto como piezas faltantes.
  const conPiezaReal = subConsultas.filter((s) => s.tienePiezaReal);
  const listaFinal = conPiezaReal.length > 0 ? conPiezaReal : subConsultas;

  if (listaFinal.length === 0) {
    listaFinal.push({
      fragmentoOriginal: textoNorm,
      palabrasExcluidas,
      skusExcluidos,
      esFraseCorrectiva,
      ...extraerRepuestoYCategoria(textoNorm, vehiculo),
    });
  }

  return listaFinal.slice(0, 6);
}

/**
 * Detecta si el mensaje del cliente es un seguimiento / cortesía sobre una consulta ya escalada
 * (ej. "Espero", "Sigo esperando", "Gracias", "Ok", "¿Aún nada?", "Valor?") para NO duplicar tickets (Caso C25/C36 Luna).
 */
function esMensajeSeguimientoOCortesia(texto = '') {
  const raw = String(texto || '').trim();
  if (/^[👍👌✅🙌🤝🙏👏💪]+$/u.test(raw)) return true;

  const limpio = raw
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  if (!limpio) return false;

  const patronesSeguimiento = [
    /^(OK|OKA|OKEY|VALE|DALE|BUENO|YA|LISTO|PERFECTO|GENIAL|SUPER)\b[\s.!]*$/,
    /^(GRACIAS|MUCHAS\s+GRACIAS|MIL\s+GRACIAS|OK\s+GRACIAS|YA\s+GRACIAS)\b[\s.!]*$/,
    /^(ESPERO|SIGO\s+ESPERANDO|QUEDO\s+ATENTO|ATENTO|AGUARDO|TE\s+ESPERO)\b/,
    /\b(AUN\s+NADA|TODAVIA\s+NADA|TIENES?\s+RESPUESTA|RESPONDIERON|CUANTO\s+DEMORA|HAY\s+NOVEDAD|QUE\s+PASO\s+CON)\b/,
    /^(VALOR\??|PRECIO\??|\?\?+)$/,
  ];

  return patronesSeguimiento.some((reg) => reg.test(limpio));
}

/**
 * Detecta si el cliente indica su comuna/ciudad o preferencia de entrega (Retiro en Bodega vs Despacho).
 */
function detectarComunaOModalidadEntrega(texto = '') {
  const limpio = String(texto || '').trim();
  const upper = limpio.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  // Si pregunta "¿es la única sucursal?", "¿sólo disponible en La Florida?", "¿tienen stock en Santiago?", "¿ustedes están en La Florida?", "¿cómo modifico la dirección?", "¿ya compré...?" o pide fotos, NO es selección de entrega a domicilio
  if (
    /\b(UNICA\s+SUCURSAL|OTRA\s+SUCURSAL|SOLO\s+(?:ESTA\s+)?DISPONIBLE\s+EN|SOLO\s+EN\s+LA\s+FLORIDA|ESTAN\s+EN\s+LA\s+FLORIDA|USTEDES\s+ESTAN|ESTAN\s+UBICADOS|DR\.?\s*MOTORS|ENRIQUE\s+OLIVARES|DONDE\s+ESTAN|DONDE\s+QUEDA|TIENEN\s+(?:EN|SUCURSAL|TIENDA|LOCAL|STOCK)|HAY\s+(?:STOCK\s+)?EN\s+SANTIAGO|DISPONIBLE\s+EN\s+SANTIAGO|MODIFICAR\s+(?:LA\s+|MI\s+)?DIRECCION|CAMBIAR\s+(?:LA\s+|MI\s+)?DIRECCION|YA\s+COMPRE|NUMERO\s+DE\s+ENVIO|NUMERO\s+DE\s+SEGUIMIENTO|QUE\s+HAGO\s+AQUI|MAS\s+FOTOS?)\b/.test(
      upper
    )
  ) {
    return {
      esMensajeEntrega: false,
      comunaDetectada: null,
      modalidadPreferida: null,
    };
  }

  let comunaDetectada = null;
  for (const c of COMUNAS_Y_CIUDADES_CHILE) {
    // Evaluar contra `upper` (sin tildes) para que `\b` funcione siempre en comunas terminadas en vocal con tilde (Maipú, Copiapó, Quilpué, Curicó)
    const rxGlobal = new RegExp(c.patron.source, 'gi');
    const matches = Array.from(upper.matchAll(rxGlobal));
    if (matches.length > 0) {
      // Si la frase menciona región y luego comuna (ej. "region de antofagasta comuna tocopilla"), tomar la última coincidencia específica ("tocopilla")
      const ultimoMatch = matches[matches.length - 1];
      const ciudadSinTilde = String(ultimoMatch[1] || ultimoMatch[0] || '').trim();
      const ciudadOriginal =
        typeof ultimoMatch.index === 'number'
          ? limpio.slice(ultimoMatch.index, ultimoMatch.index + ultimoMatch[0].length).trim()
          : ciudadSinTilde;
      const ciudadCapitalizada = ciudadOriginal
        .toLowerCase()
        .replace(/(?:^|\s)\S/g, (l) => l.toUpperCase());
      const nombreNorm = c.nombre
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      const nombreVisible = nombreNorm.includes(ciudadSinTilde.toUpperCase())
        ? c.nombre
        : `${ciudadCapitalizada} (${c.nombre})`;
      comunaDetectada = {
        ...c,
        nombre: nombreVisible,
      };
      break;
    }
  }

  // Fallback: si el cliente escribió "Envío a <Localidad>" o "Despacho a <Localidad>" con una localidad no listada arriba
  if (!comunaDetectada) {
    const matchLocalidad = limpio.match(
      /\b(?:ENV[IÍ]O|DESPACH[OA]R?|ENVIAR|MANDAR)\s+(?:A|PARA|HACIA|HASTA)\s+(?:LA\s+COMUNA\s+DE\s+|LA\s+CIUDAD\s+DE\s+)?([A-Za-zÁÉÍÓÚáéíóúÑñ]{3,18}(?:\s+[A-Za-zÁÉÍÓÚáéíóúÑñ]{2,18})?)(?=\s+(?:DE|DEL|PARA|POR|CON|Y|CUANTO|VALE|SALE)\b|$|[?.,!])/i
    );
    if (matchLocalidad) {
      const candidatoLoc = matchLocalidad[1].trim();
      const candNorm = candidatoLoc
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      if (
        !/\b(REGION|REGIONES|DOMICILIO|CASA|DIRECCION|SUCURSAL|TIENDA|BODEGA|LOCAL|MOSTRADOR|CHILE|TODO\s+CHILE|MI\s+CASA|MI\s+DIRECCION)\b/.test(
          candNorm
        ) &&
        !contieneRepuestoRealOCodigo(candidatoLoc, [candNorm])
      ) {
        const capLoc = candidatoLoc
          .toLowerCase()
          .replace(/(?:^|\s)\S/g, (l) => l.toUpperCase());
        comunaDetectada = {
          patron: null,
          nombre: `${capLoc} (Regiones)`,
          esRM: false,
        };
      }
    }
  }

  const pideRetiro =
    /\b(PARA\s+RETIRO|QUIERO\s+RETIRAR|LO\s+RETIRO|VOY\s+A\s+RETIRAR|(?:RETIRO|RETIRAR)\s+EN\s+(?:LA\s+|NUESTRA\s+)?(?:TIENDA|SUCURSAL|BODEGA|LA\s+FLORIDA|MOSTRADOR)|PUEDO\s+RETIRAR|CUANDO\s+(?:PUEDO\s+)?RETIRAR|VOY\s+A\s+BUSCAR)\b/.test(
      upper
    ) || /^(RETIRO|RETIRAR|EN\s+TIENDA|LA\s+FLORIDA)$/i.test(upper);

  // Solo activar despacho directo cuando YA dio la comuna/ciudad (si solo dijo "Quiero para envío a región" sin ciudad, lo maneja PIDIO_ENVIO_SIN_COMUNA para preguntarle qué ciudad)
  const pideDespachoConComuna =
    Boolean(comunaDetectada) &&
    /\b(DESPACHO|ENV[IÍ]O|ENVIAR|DOMICILIO|STARKEN|CHILEXPRESS|BLUE\s*EXPRESS)\b/i.test(limpio);

  const esMensajeEntrega = Boolean(comunaDetectada) || pideRetiro || pideDespachoConComuna;

  return {
    esMensajeEntrega,
    comunaDetectada,
    modalidadPreferida: pideRetiro
      ? 'retiro_bodega'
      : comunaDetectada
        ? comunaDetectada.esRM
          ? 'despacho_domicilio'
          : 'despacho_regiones'
        : null,
  };
}

/**
 * Detecta si el mensaje del cliente es un afirmativo corto de confirmación
 * ("sí", "si", "ok", "dale", "bueno", "porfa", "claro", "ya", "listo", "de acuerdo").
 */
function esAfirmativoConfirmacionCorto(texto = '') {
  const raw = String(texto || '').trim();
  if (/^[👍👌✅🙌🤝]+$/u.test(raw)) return true;
  const limpio = raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[¡!¿?.,;]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!limpio) return false;
  return /^(?:si|sii+|ok|okay|oka|okey|dale|bueno|porfa|por\s+favor|claro|ya|listo|de\s+acuerdo|perfecto|me\s+parece|buscalo|busquenlo|puedo\s+esperar)(?:\s+(?:porfa|por\s+favor|dale|gracias|ok|claro|buscalo|busquenlo|me\s+parece|espero|te\s+espero))?$/.test(
    limpio
  );
}

/**
 * Detecta si el cliente está eligiendo una de las variantes empatadas mostradas en el turno anterior
 * (ej. "la primera", "opción 1", "la 2", "la K", "0634K", "la simple", "la completa", "1.3", "018").
 */
function elegirVarianteDesdeRespuestaCliente(texto = '', variantes = []) {
  if (!Array.isArray(variantes) || variantes.length < 2) return null;
  const raw = String(texto || '').trim();
  if (!raw) return null;

  const limpio = normalizarTextoAutomotriz(raw)
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[¡!¿?.,;()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!limpio) return null;

  // 0) Selección de todas/ambas variantes ("las dos", "ambas", "los dos", "todas")
  if (
    /^(?:QUIERO\s+|DAME\s+|LLEVO\s+|AGREGA\s+|ME\s+LLEVO\s+)?(?:LAS\s+DOS|LOS\s+DOS|AMBAS|AMBOS|LAS\s+2|LOS\s+2|TODAS|TODOS)(?:\s+OPCIONES|\s+VARIANTES)?\b/.test(
      limpio
    )
  ) {
    return variantes;
  }

  // 1) Selección por orden / número de opción ("la primera", "opción 1", "la 1", "1", "la segunda", "la 2", "la tercera", "la 3")
  if (
    /^(?:QUIERO\s+|DAME\s+|ME\s+QUEDO\s+CON\s+|ELIJ[OA]\s+)?(?:LA\s+|EL\s+)?(?:OPCION\s+|NUMERO\s+|NRO\s+|#\s*)?(?:1|UNO|PRIMERA|PRIMERO)\b/.test(
      limpio
    )
  ) {
    return variantes[0] || null;
  }
  if (
    /^(?:QUIERO\s+|DAME\s+|ME\s+QUEDO\s+CON\s+|ELIJ[OA]\s+)?(?:LA\s+|EL\s+)?(?:OPCION\s+|NUMERO\s+|NRO\s+|#\s*)?(?:2|DOS|SEGUNDA|SEGUNDO)\b/.test(
      limpio
    )
  ) {
    return variantes[1] || null;
  }
  if (
    /^(?:QUIERO\s+|DAME\s+|ME\s+QUEDO\s+CON\s+|ELIJ[OA]\s+)?(?:LA\s+|EL\s+)?(?:OPCION\s+|NUMERO\s+|NRO\s+|#\s*)?(?:3|TRES|TERCERA|TERCERO)\b/.test(
      limpio
    )
  ) {
    return variantes[2] || null;
  }

  // 2) Selección por letra final del SKU (ej. "la K", "opción P", "la W")
  const matchLetra =
    limpio.match(/^(?:QUIERO\s+|DAME\s+)?(?:LA\s+|EL\s+|OPCION\s+|LETRA\s+|CODIGO\s+)([A-Z])$/) ||
    limpio.match(/^([A-Z])$/);
  if (matchLetra) {
    const letra = matchLetra[1].toUpperCase();
    const porLetra = variantes.filter((v) => {
      const sku = String(v.skuPublicoFrp || v.codigoInterno || '').toUpperCase();
      return sku.endsWith(letra);
    });
    if (porLetra.length === 1) return porLetra[0];
  }

  // 3) Selección por código/sufijo de SKU explícito (ej. "0634K", "007", "008", "018", "041")
  const codigosEnMensaje = limpio.match(/\b([A-Z0-9-]{3,18})\b/g) || [];
  for (const cod of codigosEnMensaje) {
    if (/^(199\d|20[0-2]\d)$/.test(cod)) continue;
    if (!/\d/.test(cod)) continue;
    const porCodigo = variantes.filter((v) => {
      const sku = String(v.skuPublicoFrp || '').toUpperCase();
      const interno = String(v.codigoInterno || '').toUpperCase();
      return sku === cod || interno === cod || sku.endsWith(`-${cod}`) || interno.endsWith(`-${cod}`);
    });
    if (porCodigo.length === 1) return porCodigo[0];
  }

  // 4) Selección por atributo diferenciador (ej. "la simple", "la completa", "ceramica", "semi metalica", "1.3", "1.5", "1.2", "2000mm")
  const ignorar = new Set([
    'LA', 'EL', 'LOS', 'LAS', 'DE', 'DEL', 'CON', 'SIN', 'PARA', 'POR', 'FAVOR', 'PORFA',
    'QUIERO', 'NECESITO', 'DAME', 'ESA', 'ESE', 'OPCION', 'VARIANTE', 'MOTOR', 'CILINDRADA', 'ES', 'UN', 'UNA',
  ]);
  const tokensFiltro = raw
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[¡!¿?.,;()]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !ignorar.has(t));

  if (tokensFiltro.length > 0 && tokensFiltro.length <= 6) {
    const puntuadas = variantes
      .map((v) => {
        const textoVar = `${normalizarTextoAutomotriz(String(v.nombre || ''))} ${v.skuPublicoFrp || ''} ${v.codigoInterno || ''}`
          .toUpperCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');
        let hits = 0;
        for (const tok of tokensFiltro) {
          const esc = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (new RegExp(`\\b${esc}\\b`).test(textoVar)) {
            hits += 2;
          } else if (tok.length >= 4 && textoVar.includes(tok)) {
            hits += 1;
          }
        }
        return { variante: v, hits };
      })
      .sort((a, b) => b.hits - a.hits);

    if (
      puntuadas[0].hits > 0 &&
      (puntuadas.length === 1 || puntuadas[0].hits > puntuadas[1].hits)
    ) {
      return puntuadas[0].variante;
    }
  }

  return null;
}

/**
 * Detecta si el cliente escribió la palabra clave `COMPRAR` o solicita confirmar la compra.
 */
function esIntencionComprar(texto = '') {
  const limpio = String(texto || '')
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (
    /\b(TIENDA\s+FISICA|MANERA\s+FISICA|FORMA\s+FISICA|PRESENCIAL|DONDE\s+PUEDO\s+IR|DONDE\s+ESTAN|DONDE\s+QUEDA|SUCURSAL)\b/.test(
      limpio
    )
  ) {
    return false;
  }
  return (
    limpio === 'COMPRAR' ||
    /\b(QUIERO\s+COMPRAR|COMPRAR\s+TODO|COMPRAR\s+LO\s+QUE\s+HAY|CONFIRMAR\s+COMPRA|CONFIRMAR\s+PEDIDO|LO\s+COMPRO|LO\s+LLEVO|ME\s+LLEVO|ARMAME\s+EL\s+CARRO|GENERA\s+EL\s+CARRO|GENERA\s+EL\s+LINK|ENVIAME\s+EL\s+LINK|MANDAME\s+EL\s+LINK)\b/.test(
      limpio
    )
  );
}

/**
 * Consulta en vivo en Firestore si los tickets de escalamiento (`escalamientos_ia`) o solicitudes de
 * Mesa WhatsApp (`solicitudes_cotizacion_wsp`) asociados a la sesión ya recibieron respuesta del proveedor.
 */
async function verificarRespuestasEnVivoDeProveedores(sesion) {
  const escalamientosAbiertos = Array.isArray(sesion.escalamientosAbiertos)
    ? sesion.escalamientosAbiertos
    : [];
  const solicitudesWspAbiertas = Array.isArray(sesion.solicitudesWspAbiertas)
    ? sesion.solicitudesWspAbiertas
    : [];

  const actualizaciones = [];
  const nuevosItemsCotizados = [];

  for (const escInfo of escalamientosAbiertos) {
    if (!escInfo?.id) continue;
    try {
      const snap = await db.collection(COLECCION_ESCALAMIENTOS).doc(escInfo.id).get();
      if (snap.exists) {
        let data = snap.data();

        const ticketRefEfectivo = data.ticketRef || escInfo.ticketRef || '';
        const esDestinoSoluparts =
          data.nodoAilooId === 'soluparts' ||
          data.tipoDestino === 'nodo_ailoo' ||
          String(data.datasetDestino || escInfo.destino || '').toLowerCase().includes('soluparts');

        // Si sigue pendiente en nuestro Firestore y pertenece a un nodo Ailoo (ej. Soluparts),
        // consultamos en vivo la tabla `soluparts.escalamiento` de BigQuery por si ya respondieron en portal.soluparts.cl/escalamiento
        if (data.estado !== 'respondido' && ticketRefEfectivo && esDestinoSoluparts) {
          try {
            const bqRes = await consultarRespuestasEscalamientosEnBigQuery(
              {
                id: data.nodoAilooId || 'soluparts',
                projectId: 'soluparts-mostrador-prod',
                datasetId: 'soluparts',
                tablaEscalamientos: 'escalamientos',
              },
              [ticketRefEfectivo]
            );
            const matchBq = bqRes?.respuestasPorTicket?.get(String(ticketRefEfectivo).toUpperCase());
            if (matchBq && matchBq.respuestaMostrador) {
              const costoBruto = Number(data.costoBrutoProveedor) || 34500;
              const margen = Number(data.margenPorcentajeAplicado) || 30;
              const precioVentaFrp = calcularPrecioPublicoFrp(costoBruto, margen);
              const skuFrp = data.skuPublicoFrp || escInfo.candidatoSku || `FRP-SOL-${data.ticketRef}`;
              const mensajeFinalCliente = construirMensajeFinalCliente({
                ...data,
                respuestaMostrador: matchBq.respuestaMostrador,
                skuPublicoFrp: skuFrp,
                precioVentaFrp,
              });
              const nowIso = new Date().toISOString();
              const patchBq = {
                estado: 'respondido',
                calceConfirmado: true,
                respuestaMostrador: matchBq.respuestaMostrador,
                respuestaExperto: matchBq.respuestaMostrador,
                respondidoPor: matchBq.respondidoPor || 'Mostrador Soluparts (portal.soluparts.cl)',
                respondidoEn: matchBq.respondidoEn || nowIso,
                skuPublicoFrp: skuFrp,
                precioVentaFrp,
                mensajeFinalCliente,
                updatedAt: nowIso,
              };
              await db.collection(COLECCION_ESCALAMIENTOS).doc(escInfo.id).update(patchBq);
              data = { ...data, ...patchBq };
            }
          } catch {
            // No bloquear si BigQuery demora
          }
        }

        const textoRespuestaExperto = data.respuestaExperto || data.respuestaMostrador || '';
        if (data.estado === 'respondido' && textoRespuestaExperto) {
          const precioNeto = Number(data.precioVentaFrp || data.precioConfirmado || 45000);
          const precioConIva = Math.round(precioNeto * 1.19);
          actualizaciones.push({
            tipo: 'escalamiento_respondido',
            referencia: data.ticketRef || escInfo.ticketRef,
            proveedorNombre: 'Mesa Técnica FácilRepuestos',
            repuesto: data.candidatoNombre || 'Repuesto validado por especialista',
            skuPublicoFrp: data.skuPublicoFrp || escInfo.candidatoSku || `FRP-EXP-${data.ticketRef}`,
            explicacion: sanitizarMensajeHaciaClienteFinal(textoRespuestaExperto),
            precioVentaNeto: precioNeto,
            precioVentaConIva: precioConIva,
          });
          nuevosItemsCotizados.push({
            id: snap.id,
            skuPublicoFrp: data.skuPublicoFrp || escInfo.candidatoSku || `FRP-EXP-${data.ticketRef}`,
            nombre: data.candidatoNombre || 'REPUESTO VALIDADO POR ESPECIALISTA',
            fabricante: 'OEM VERIFICADO',
            origen: 'escalamiento_experto',
            proveedorNombre: data.proveedorNombre || 'Especialista Mostrador',
            stock: 2,
            precioVentaNeto: precioNeto,
            precioVentaConIva: precioConIva,
          });
        }
      }
    } catch {
      // Ignorar error puntual
    }
  }

  for (const wspInfo of solicitudesWspAbiertas) {
    if (!wspInfo?.id) continue;
    try {
      const snap = await db.collection(COLECCION_SOLICITUDES_WSP).doc(wspInfo.id).get();
      if (snap.exists) {
        const data = snap.data();
        const ofertas = Array.isArray(data.ofertasRecibidas) ? data.ofertasRecibidas : [];
        if (data.estado === 'adjudicada' || ofertas.length > 0) {
          const mejorOferta =
            ofertas.find((o) => o.id === data.ofertaGanadoraId) ||
            ofertas.sort((a, b) => Number(a.precioVentaNetoFrp || 0) - Number(b.precioVentaNetoFrp || 0))[0];
          if (mejorOferta) {
            const precioNeto = Number(
              mejorOferta.precioVentaNetoFrp || Math.round(Number(mejorOferta.precioCostoNeto || 35000) * 1.28)
            );
            const precioConIva = Number(mejorOferta.precioVentaConIvaFrp || Math.round(precioNeto * 1.19));
            const sku = data.skuPublicoGenerado || `FRP-WSP-${data.codigoSolicitud}`;
            actualizaciones.push({
              tipo: 'mesa_wsp_respondida',
              referencia: data.codigoSolicitud,
              proveedorNombre: 'Logística Directa FácilRepuestos',
              repuesto: data.repuestoBuscado,
              skuPublicoFrp: sku,
              explicacion: `${mejorOferta.condicion || 'Nuevo'} · Marca ${mejorOferta.marcaRepuesto || 'OEM'} · Disponibilidad confirmada por FácilRepuestos para despacho o retiro en Enrique Olivares 224, La Florida`,
              precioVentaNeto: precioNeto,
              precioVentaConIva: precioConIva,
            });
            nuevosItemsCotizados.push({
              id: snap.id,
              skuPublicoFrp: sku,
              nombre: `${data.repuestoBuscado} (${mejorOferta.marcaRepuesto || 'OEM'})`,
              fabricante: mejorOferta.marcaRepuesto || 'OEM',
              origen: 'mesa_whatsapp',
              proveedorNombre: mejorOferta.proveedorNombre,
              stock: 3,
              precioVentaNeto: precioNeto,
              precioVentaConIva: precioConIva,
            });
          }
        }
      }
    } catch {
      // Ignorar error puntual
    }
  }

  return { actualizaciones, nuevosItemsCotizados };
}

/**
 * Crea un pedido simulado `FRP-PED-*` en `pedidos_agente_omnicanal` para probar el cierre completo
 * en la Vista Web Cliente sin necesitar tarjeta de crédito real ni número final de WhatsApp.
 */
async function crearPedidoSimuladoAgente({
  sesion,
  modalidadEntrega = 'retiro_bodega',
  comunaEntrega = 'La Florida, Santiago (RM)',
  documentoTributario = 'BOLETA',
  datosCliente = null,
  metodoPagoSimulado = 'sandbox_webpay_sin_tarjeta',
  itemsForzados = null,
  cotizacionDespacho = null,
}) {
  const itemsCarrito =
    Array.isArray(itemsForzados) && itemsForzados.length > 0
      ? itemsForzados
      : Array.isArray(sesion.carritoCotizado) && sesion.carritoCotizado.length > 0
        ? sesion.carritoCotizado
        : [];

  if (itemsCarrito.length === 0) {
    return null;
  }

  const nodosActivos = await obtenerNodosDespachoActivos(db);
  const cotizacionDespachoEfectiva =
    cotizacionDespacho ||
    cotizarDespachoAnticipado({
      direccionOComuna: comunaEntrega,
      itemsCarrito,
      nodosActivos,
      modalidad: modalidadEntrega === 'retiro_bodega' ? 'Retiro en tienda' : 'Despacho a domicilio',
    });

  const codigoPedido = `FRP-PED-${Math.floor(100000 + Math.random() * 900000)}`;
  const subtotalNeto = itemsCarrito.reduce((acc, it) => acc + Number(it.precioVentaNeto || 0) * Number(it.cantidad || 1), 0);
  const subtotalRepuestosConIva = itemsCarrito.reduce((acc, it) => acc + Number(it.precioVentaConIva || 0) * Number(it.cantidad || 1), 0);
  const costoDespachoConIva =
    modalidadEntrega === 'retiro_bodega'
      ? 0
      : Number(cotizacionDespachoEfectiva?.costoDespachoConIva || 0);
  const totalConIva = subtotalRepuestosConIva + costoDespachoConIva;
  const now = new Date().toISOString();

  // Crear orden real en WooCommerce (pending) o generar el link directo de Carro de Compra en facilrepuestos.cl
  const carroWoo = await crearPedidoPendienteWooCommerce({
    items: itemsCarrito,
    datosCliente,
    modalidadEntrega,
    comunaEntrega,
    documentoTributario: documentoTributario || 'BOLETA',
    vehiculo: sesion.vehiculoContexto || null,
    codigoPedidoFrp: codigoPedido,
    clienteTelefono: sesion.clienteTelefono || '',
    cotizacionDespacho: cotizacionDespachoEfectiva,
  });

  const nuevoPedido = {
    codigoPedido,
    sesionId: sesion.id,
    canal: sesion.canal || 'web_cliente',
    clienteNombre: datosCliente?.nombre || sesion.clienteNombre || 'Cliente Web FácilRepuestos',
    clienteRut: datosCliente?.rut || null,
    clienteEmail: datosCliente?.email || null,
    clienteTelefono: sesion.clienteTelefono || 'Vista Web Sandbox',
    documentoTributario: documentoTributario || 'BOLETA',
    vehiculo: sesion.vehiculoContexto || null,
    items: itemsCarrito.map((it) => {
      const tallaItem = clasificarTallaLogisticaRepuesto(it);
      return {
        skuPublicoFrp: it.skuPublicoFrp,
        nombre: it.nombre,
        fabricante: it.fabricante || 'OEM',
        origen: it.origen || 'soluparts_ailoo',
        proveedorNombre: 'FácilRepuestos SpA',
        cantidad: Number(it.cantidad || 1),
        precioVentaNeto: Number(it.precioVentaNeto || 0),
        precioVentaConIva: Number(it.precioVentaConIva || 0),
        tallaLogistica: it.tallaLogistica || tallaItem.tallaLogistica,
        pesoTarifableKg: it.pesoTarifableKg || tallaItem.pesoTarifableKg,
        wooProductId: Number(it.wooProductId) || null,
        urlAgregarAlCarroWoo: it.urlAgregarAlCarroWoo || carroWoo.urlAgregarAlCarroWoo,
      };
    }),
    modalidadEntrega,
    comunaEntrega,
    sucursalRetiro:
      modalidadEntrega === 'retiro_bodega'
        ? `Sucursal FácilRepuestos: ${cotizacionDespachoEfectiva?.nodoOrigen?.direccion || 'Enrique Olivares 224, La Florida, Santiago de Chile'}`
        : `${cotizacionDespachoEfectiva?.tituloTarifa || 'Despacho Pre-Pagado FácilRepuestos'} (Salida: ${cotizacionDespachoEfectiva?.nodoOrigen?.direccion || 'Enrique Olivares 224, La Florida'})`,
    cotizacionDespacho: cotizacionDespachoEfectiva,
    costoDespachoConIva,
    subtotalRepuestosConIva,
    metodoPagoSimulado,
    estadoPago: 'pendiente_simulacion',
    estadoLogistico: 'reservado_en_bodega',
    subtotalNeto,
    totalConIva,
    wooOrderId: carroWoo.wooOrderId || null,
    wooOrderKey: carroWoo.wooOrderKey || null,
    urlPagoCheckoutWoo: carroWoo.urlPagoCheckoutWoo,
    urlCarroWooCommerce: carroWoo.urlPagoCheckoutWoo || carroWoo.urlAgregarAlCarroWoo,
    urlCheckoutSimulado: `/chat-cliente?pedido=${codigoPedido}`,
    createdAt: now,
    updatedAt: now,
  };


  const pedRef = await db.collection(COLECCION_PEDIDOS_AGENTE).add(nuevoPedido);
  const pedidoFinal = { id: pedRef.id, ...nuevoPedido };

  // Actualizar CRM WhatsApp con los datos de compra (Nombre, RUT, Email, Patente, Orden)
  await registrarLeadCrmWhatsapp({
    sesion,
    vehiculo: sesion.vehiculoContexto || null,
    candidatos: itemsCarrito,
    pedidoCreado: pedidoFinal,
    datosCliente,
  });

  return pedidoFinal;
}

/**
 * Asegura que el catálogo unificado esté inicializado en memoria.
 * No crea sesiones ficticias ni de canal web (Repuestín opera 100% vía WhatsApp).
 */
async function asegurarDatosInicialesAgente() {
  if (cacheCatalogoAgente.inicializadoDemo) return;
  const { itemsInventario } = await obtenerCatalogoEInteligenciaCacheada();
  if (!itemsInventario || itemsInventario.length === 0) {
    try {
      await sincronizarTodosLosNodosAiloo({ forzar: true });
      await obtenerCatalogoEInteligenciaCacheada({ forzar: true });
    } catch {
      // Ignorar si ya está sincronizando
    }
  }
  cacheCatalogoAgente.inicializadoDemo = true;
}

/**
 * Ejecuta el motor en cascada sobre un mensaje de cliente final, incluyendo todas las mejoras de Luna:
 * - Normalización de typos de marcas chinas y piezas
 * - Anti-duplicación de escalamientos en mensajes "Espero" / "Ok" / "¿Aún nada?" + consulta en vivo
 * - Flujo conversacional de Comuna (Retiro vs Despacho) y cierre `COMPRAR` sin requerir tarjeta real
 * - Pedidos múltiples con stock parcial (cotiza lo disponible + escala a Mesa WSP solo lo faltante)
 */
export async function ejecutarCascadaAgenteOmnicanal({
  sesion,
  textoCliente = '',
  transcripcionAudio = '',
  fotoUrl = '',
  patenteForzada = '',
  vehiculoExtraidoFoto = null,
  lecturaImagenIa = '',
  modoForzado = 'auto', // 'auto' | 'forzar_escalamiento' | 'forzar_mesa_wsp'
}) {
  const esSaludoPuroSinDatos =
    !fotoUrl &&
    !transcripcionAudio &&
    !patenteForzada &&
    !vehiculoExtraidoFoto &&
    !sesion?.vehiculoContexto &&
    !sesion?.repuestoPendienteContexto &&
    (!Array.isArray(sesion?.carritoCotizado) || sesion.carritoCotizado.length === 0) &&
    /^(?:hola|buenas|buenos\s+dias|buenas\s+tardes|buenas\s+noches|alo|ola)[!.,?\s]*$/i.test(
      String(textoCliente || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
    );
  if (esSaludoPuroSinDatos) {
    // En un saludo trivial ("hola"), no bloquear esperando la carga en frío de 7.800+ ítems;
    // disparar precalentamiento en background si aún no se ha inicializado.
    if (!cacheCatalogoAgente.inicializadoDemo) {
      asegurarDatosInicialesAgente().catch(() => null);
    }
  } else {
    await asegurarDatosInicialesAgente();
  }

  // Auto-recuperar vehículo y carrito desde la traza reciente de `sesion.mensajes` si por concurrencia en ráfaga quedaron vacíos en el nivel raíz
  if (Array.isArray(sesion?.mensajes) && sesion.mensajes.length > 0) {
    if (!sesion.vehiculoContexto) {
      const msgVeh = [...sesion.mensajes].reverse().find((m) => m.trazaCascada?.vehiculoDetectado);
      if (msgVeh?.trazaCascada?.vehiculoDetectado) {
        sesion = { ...sesion, vehiculoContexto: msgVeh.trazaCascada.vehiculoDetectado };
      }
    }
    if (
      (!Array.isArray(sesion.carritoCotizado) || sesion.carritoCotizado.length === 0) &&
      !Array.isArray(sesion.variantesPendientesEleccion)
    ) {
      const msgCar = [...sesion.mensajes]
        .reverse()
        .find(
          (m) =>
            Array.isArray(m.trazaCascada?.candidatosInventario) &&
            m.trazaCascada.candidatosInventario.length > 0 &&
            Number(m.trazaCascada?.totalCarritoConIva ?? 1) > 0
        );
      if (msgCar?.trazaCascada?.candidatosInventario) {
        sesion = { ...sesion, carritoCotizado: msgCar.trazaCascada.candidatosInventario };
      }
    }
  }

  // Si el cliente envió una foto en este turno (o escribe "ahí sale la descripción del modelo" refiriéndose a una foto reciente)
  // y aún no viene escaneada, invocar en caliente al lector multimodal Agente 1 (Gemini Vision + Cloud Vision OCR)
  let vehiculoFotoEfectivo = vehiculoExtraidoFoto || null;
  let lecturaFotoEfectiva = String(lecturaImagenIa || '').trim();
  let patenteFotoEfectiva = String(patenteForzada || '').trim();
  let textoExtraidoFoto = '';

  const refiereAFotoPrevia =
    !fotoUrl &&
    /\b(AHI\s+SALE|EN\s+LA\s+FOTO|MIRA\s+LA\s+FOTO|DESCRIPCION\s+DEL\s+MODELO|PADRON|IMAGEN)\b/i.test(
      String(textoCliente || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
    );
  const msgFotoReciente = refiereAFotoPrevia
    ? [...(sesion.mensajes || [])]
        .reverse()
        .find((m) => m.autor === 'cliente' && m.fotoUrl && m.fotoUrl.startsWith('data:image/'))
    : null;
  const fotoParaEscanear = fotoUrl || msgFotoReciente?.fotoUrl || '';

  if (fotoParaEscanear && !vehiculoFotoEfectivo && !lecturaFotoEfectiva) {
    const matchDataUri = String(fotoParaEscanear).match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (matchDataUri) {
      const repuestoCtxActivo =
        sesion?.carritoCotizado?.[sesion.carritoCotizado.length - 1]?.nombre ||
        sesion?.repuestoPendienteContexto?.resumenRepuesto ||
        '';
      const scanIa = await analizarMultimediaClienteAgente1({
        mensajeTexto: textoCliente || '',
        imagenBase64: matchDataUri[2],
        imagenMimeType: matchDataUri[1] || 'image/jpeg',
        vehiculoContexto: sesion?.vehiculoContexto || null,
        repuestoContexto: repuestoCtxActivo,
      }).catch(() => null);
      if (scanIa) {
        vehiculoFotoEfectivo = scanIa.vehiculoExtraidoFoto || null;
        lecturaFotoEfectiva = scanIa.descripcionVisual || scanIa.repuestoDetectado || '';
        patenteFotoEfectiva = patenteFotoEfectiva || scanIa.patenteDetectada || '';
        textoExtraidoFoto = scanIa.textoSintetizadoBusqueda || '';
      }
    }
  }
  const limpiarMarcadorAdjunto = (str = '') =>
    String(str || '')
      .replace(/\[Adjunto enviado por WhatsApp\]/gi, '')
      .replace(/📷\s*\[Fotograf[ií]a enviada por WhatsApp\]/gi, '')
      .replace(/^(?:📷\s*)?Muestra\s+f[ií]sica\s+instalada\s+en\s+el\s+veh[ií]culo\s+correspondiente\s+a\s+/i, '')
      .replace(/^(?:📷\s*)?Muestra\s+f[ií]sica\s+de\s+/i, '')
      .replace(/^📷\s*/i, '')
      .replace(/^🎙️\s*"|"\s*$/g, '')
      .trim();

  const textoClienteLimpio = limpiarMarcadorAdjunto(textoCliente);
  const transcripcionLimpia = limpiarMarcadorAdjunto(transcripcionAudio);
  const textoBrutoBase =
    textoClienteLimpio && transcripcionLimpia && textoClienteLimpio !== transcripcionLimpia
      ? `${textoClienteLimpio} ${transcripcionLimpia}`.trim()
      : textoClienteLimpio || transcripcionLimpia;
  const textoBruto =
    textoBrutoBase && textoExtraidoFoto && !textoBrutoBase.includes(textoExtraidoFoto)
      ? `${textoBrutoBase} ${textoExtraidoFoto}`.trim()
      : textoBrutoBase || textoExtraidoFoto;
  const textoCombinado = normalizarTextoAutomotriz(textoBruto);

  // Limpiar si en `comunaCliente` quedó guardada por error una patente (ej. "RHYC28")
  if (sesion.comunaCliente && /\b[A-Z]{2,4}\d{2,4}\b/i.test(String(sesion.comunaCliente))) {
    sesion = { ...sesion, comunaCliente: null };
  }

  // ─── PASO 0.A: REVISAR SI PROVEEDORES YA RESPONDIERON EN VIVO ──────────────
  const { actualizaciones: respuestasVivas, nuevosItemsCotizados } =
    await verificarRespuestasEnVivoDeProveedores(sesion);

  let carritoActual = Array.isArray(sesion.carritoCotizado) ? [...sesion.carritoCotizado] : [];
  if (nuevosItemsCotizados.length > 0) {
    for (const nuevo of nuevosItemsCotizados) {
      if (!carritoActual.some((c) => c.skuPublicoFrp === nuevo.skuPublicoFrp)) {
        carritoActual.push({ ...nuevo, cantidad: 1 });
      }
    }
  }

  // ─── PASO 0.B2: CONFIRMACIÓN DEL CLIENTE PARA BUSCAR EN MESA DE ABASTECIMIENTO ──
  // Dispara agente4 SOLO si existe `confirmacionMesaWspPendiente` vigente (creada en el turno inmediatamente anterior)
  // Y el mensaje es afirmativo. Si el cliente responde cualquier otra cosa, limpia `confirmacionMesaWspPendiente`.
  const msgsPreviosAgente = Array.isArray(sesion.mensajes)
    ? sesion.mensajes.filter((m) => m.autor === 'agente_ia' || m.rol === 'agente')
    : [];
  const ultMsgAgenteMesa =
    msgsPreviosAgente.length > 0 ? msgsPreviosAgente[msgsPreviosAgente.length - 1] : null;
  const confirmacionMesaEsDelTurnoAnterior =
    Boolean(sesion.confirmacionMesaWspPendiente) &&
    (msgsPreviosAgente.length === 0 ||
      ultMsgAgenteMesa?.trazaCascada?.accionTomada === 'mesa_whatsapp_viva' ||
      ultMsgAgenteMesa?.trazaCascada?.accionTomada === 'cotizacion_parcial_con_mesa_wsp' ||
      /proveedores\s+locales/i.test(String(ultMsgAgenteMesa?.texto || '')));

  const pendMesaVigente = confirmacionMesaEsDelTurnoAnterior
    ? sesion.confirmacionMesaWspPendiente
    : null;
  // Limpiar siempre `confirmacionMesaWspPendiente` de la sesión base para que nunca se arrastre a turnos futuros
  if (sesion.confirmacionMesaWspPendiente) {
    sesion = { ...sesion, confirmacionMesaWspPendiente: null };
  }

  const esAfirmativoTurno = esAfirmativoConfirmacionCorto(textoBruto);

  if (pendMesaVigente && modoForzado === 'auto') {
    const pend = pendMesaVigente;
    const textoLimpioConf = String(textoBruto || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    const confirmaBusqueda = esAfirmativoTurno;
    const rechazaBusqueda =
      /^(no|no\s+gracias|no\s+puedo\s+esperar|paso|dejalo|mejor\s+no|no\s+por\s+ahora)\b[\s.!]*$/i.test(
        textoLimpioConf
      );

    if (confirmaBusqueda) {
      const nowConf = new Date().toISOString();
      const vehiculoPend = pend.vehiculo || sesion.vehiculoContexto || null;
      const provSnap = await db.collection(COLECCION_PROVEEDORES).get();
      const proveedores = provSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((p) => p.activo !== false && p.canalWspActivo !== false && p.telefono);

      const seleccionados = seleccionarTop3ProveedoresMesaWsp({
        proveedores,
        marcaVehiculo: vehiculoPend?.marca || '',
        categoriaRepuesto: pend.categoria || '',
        comunaCliente: sesion.comunaCliente || '',
      });

      const codigoSolicitud = `WSP-${Math.floor(1000 + Math.random() * 9000)}`;
      const repuestoTexto = `${pend.resumenFaltantes} ${vehiculoPend?.marca || ''} ${vehiculoPend?.modelo || ''}`.trim();
      const proveedoresContactados = [];

      for (const p of seleccionados) {
        const mensajeEnviado = construirMensajeSalidaWsp({
          marcaVehiculo: vehiculoPend?.marca || '',
          modeloVehiculo: vehiculoPend?.modelo || '',
          anioVehiculo: vehiculoPend?.anio || '',
          motorVehiculo: vehiculoPend?.motor || '',
          patente: vehiculoPend?.patente || '',
          vin: vehiculoPend?.vin || '',
          repuestoBuscado: pend.resumenFaltantes,
        });

        const envioReal = await enviarMensajeMesaAbastecimientoWhatsapp({
          telefonoDestino: p.telefono,
          texto: mensajeEnviado,
        }).catch(() => null);

        proveedoresContactados.push({
          proveedorId: p.id,
          proveedorNombre: p.nombre,
          contacto: p.contacto || 'Mesón WhatsApp',
          telefono: p.telefono,
          especialidad: p.categoria || p.especialidad || 'Multimarca',
          especialidadMarcas: p.marcas || p.marcasVehiculo || p.marcasEspecialidad || ['MULTIMARCA'],
          marcasVehiculo: p.marcas || p.marcasVehiculo || [],
          estadoContacto: 'enviado',
          modoEnvio: envioReal?.enviado ? 'meta_cloud_api_live' : 'simulacion_meta_local',
          metaMessageId: envioReal?.metaMessageId || `wamid.AUTO.${Date.now()}`,
          mensajeEnviado,
          enviadoEn: nowConf,
          respondidoEn: null,
        });
      }

      const nuevaSolWsp = {
        codigoSolicitud,
        sesionAgenteId: sesion.id,
        clienteTelefonoReal: sesion.clienteTelefono || '',
        comunaCliente: sesion.comunaCliente || null,
        urgenciaCliente: sesion.urgenciaCliente || 'normal',
        solicitante: 'FácilRepuestos SpA (Adquisiciones B2B)',
        estado: 'esperando_respuestas',
        canalCliente: sesion.canal === 'web_cliente' ? 'web' : 'whatsapp',
        clienteNombre: 'FácilRepuestos SpA (Identidad de Cliente Protegida)',
        clienteTelefono: 'CONFIDENCIAL-FRP',
        patente: vehiculoPend?.patente || '',
        vin: vehiculoPend?.vin || '',
        marcaVehiculo: vehiculoPend?.marca || 'POR CONFIRMAR',
        modeloVehiculo: vehiculoPend?.modelo || '',
        anioVehiculo: vehiculoPend?.anio || null,
        motorVehiculo: vehiculoPend?.motor || '',
        categoriaRepuesto: pend.categoria || 'General',
        repuestoBuscado: repuestoTexto,
        codigoReferencia: '',
        notasAdicionales: `Confirmado por cliente para búsqueda con proveedores locales`,
        margenPct: 28,
        escalamientoOrigenId: null,
        proveedoresContactados,
        ofertasRecibidas: [],
        ofertaGanadoraId: null,
        skuPublicoGenerado: null,
        inventarioCreadoId: null,
        conocimientoCreadoId: null,
        mensajeCotizacionCliente: '',
        createdAt: nowConf,
        updatedAt: nowConf,
      };

      const solRef = await db.collection(COLECCION_SOLICITUDES_WSP).add(nuevaSolWsp);
      const solCreada = {
        id: solRef.id,
        codigoSolicitud,
        proveedoresContactados: proveedoresContactados.map((p) => p.proveedorNombre),
        resumenRepuesto: pend.resumenFaltantes,
        patente: vehiculoPend?.patente || '',
      };

      return {
        vehiculoDetectado: vehiculoPend,
        carritoCotizado: carritoActual,
        comunaCliente: sesion.comunaCliente || null,
        modalidadEntrega: sesion.modalidadEntrega || null,
        pedidoActivo: sesion.pedidoActivo || null,
        flujoCompra: null,
        repuestoPendienteContexto: null,
        confirmacionMesaWspPendiente: null,
        escalamientosAbiertos: sesion.escalamientosAbiertos || [],
        solicitudesWspAbiertas: [...(sesion.solicitudesWspAbiertas || []), solCreada],
        respuestaTexto: `¡Perfecto! 👍 Ya lo estamos buscando con nuestros proveedores locales para tu **${
          pend.etiquetaVehiculo || 'vehículo'
        }**. Apenas nos confirmen te enviamos la mejor oferta por este mismo WhatsApp.`,
        trazaCascada: {
          accionTomada: 'mesa_whatsapp_viva_confirmada',
          vehiculoDetectado: vehiculoPend,
          reglasConocimientoAplicadas: [],
          candidatosInventario: carritoActual,
          escalamientoCreado: null,
          solicitudWspCreada: solCreada,
        },
      };
    }

    if (rechazaBusqueda) {
      return {
        vehiculoDetectado: sesion.vehiculoContexto || null,
        carritoCotizado: carritoActual,
        comunaCliente: sesion.comunaCliente || null,
        modalidadEntrega: sesion.modalidadEntrega || null,
        pedidoActivo: sesion.pedidoActivo || null,
        flujoCompra: null,
        repuestoPendienteContexto: null,
        confirmacionMesaWspPendiente: null,
        escalamientosAbiertos: sesion.escalamientosAbiertos || [],
        solicitudesWspAbiertas: sesion.solicitudesWspAbiertas || [],
        respuestaTexto:
          '¡Ningún problema! Si necesitas cotizar otro repuesto más adelante, escríbeme por aquí.',
        trazaCascada: {
          accionTomada: 'mesa_whatsapp_descartada_por_cliente',
          vehiculoDetectado: sesion.vehiculoContexto || null,
          reglasConocimientoAplicadas: [],
          candidatosInventario: carritoActual,
          escalamientoCreado: null,
          solicitudWspCreada: null,
        },
      };
    }
  }

  // ─── PASO 0.B0: ELECCIÓN DE VARIANTE PENDIENTE (PUNTO 16 / FASE 0.1) ────────
  // Si en el turno anterior se mostraron 2 o 3 variantes empatadas sin cargarlas al carrito,
  // y el cliente ahora elige una ("la primera", "la K", "la simple", "la 1.3", etc.),
  // agregamos únicamente esa variante elegida al carrito y mostramos el total actualizado.
  const variantesPendientesActivas =
    Array.isArray(sesion.variantesPendientesEleccion) &&
    sesion.variantesPendientesEleccion.length > 1
      ? sesion.variantesPendientesEleccion
      : null;
  const yaSeConservaronVariantes1Turno = Boolean(
    sesion.variantesPendientesConservar1TurnoConsumido
  );
  if (sesion.variantesPendientesEleccion) {
    sesion = {
      ...sesion,
      variantesPendientesEleccion: null,
      variantesPendientesConservar1TurnoConsumido: false,
    };
  }

  if (variantesPendientesActivas && modoForzado === 'auto') {
    const seleccionVariante = elegirVarianteDesdeRespuestaCliente(
      textoBruto,
      variantesPendientesActivas
    );
    const listaElegidas = Array.isArray(seleccionVariante)
      ? seleccionVariante
      : seleccionVariante
      ? [seleccionVariante]
      : [];

    if (listaElegidas.length > 0) {
      const skusNuevos = new Set(listaElegidas.map((v) => v.skuPublicoFrp));
      const carritoConVariante = [
        ...carritoActual.filter((c) => !skusNuevos.has(c.skuPublicoFrp)),
        ...listaElegidas.map((v) => ({ ...v, cantidad: Number(v.cantidad || 1) })),
      ];
      const totalCarritoIva = carritoConVariante.reduce(
        (acc, it) => acc + Number(it.precioVentaConIva || 0) * Number(it.cantidad || 1),
        0
      );
      const linksCarroVar = construirLinksCarroWooCommerce(carritoConVariante);
      const vehActualVar = sesion.vehiculoContexto || null;
      const etiquetaVehVar = vehActualVar
        ? `${vehActualVar.marca || ''} ${vehActualVar.modelo || ''} ${
            vehActualVar.anio ? `(${vehActualVar.anio})` : ''
          }`.replace(/\s+/g, ' ').trim()
        : 'tu vehículo';
      const lineasElegidas = listaElegidas.map((varianteElegida) => {
        const nomElegidaLimpio = formatearNombreProductoParaVehiculoCliente(varianteElegida.nombre, {
          incluirAplicacionMarca: vehActualVar?.marca || true,
        });
        const stockRealVar = Math.max(1, Number(varianteElegida.stock || 1));
        const txtUnidadesVar =
          stockRealVar === 1
            ? '1 unidad disponible (¡última unidad!)'
            : `${stockRealVar} unidades disponibles`;
        return (
          `• **${nomElegidaLimpio}** (\`${varianteElegida.skuPublicoFrp}\`) — **$${Number(
            varianteElegida.precioVentaConIva || 0
          ).toLocaleString('es-CL')} IVA inc.**\n` +
          `  📦 **Stock disponible:** ${txtUnidadesVar}\n` +
          `  👉 Comprar en tienda: ${varianteElegida.urlProductoWoo}`
        );
      });
      const bloqueCarroUnif =
        carritoConVariante.length > 1 && linksCarroVar?.urlCarroUnificado
          ? `\n\n🛒 **Comprar todos juntos en un solo carro:**\n👉 ${linksCarroVar.urlCarroUnificado}`
          : '';
      const mapTrasladoVar =
        process.env.ALLOW_TEST_OVERRIDES === '1' && sesion?.mapTrasladoOverride !== undefined
          ? sesion.mapTrasladoOverride
          : cacheCatalogoAgente.mapTrasladoNodo !== undefined
            ? cacheCatalogoAgente.mapTrasladoNodo
            : TABLA_MAP_TRASLADO_OFICIAL;
      const bloqueNotaRetiroVar = construirNotaPlazoRetiroTraslado({
        itemsEvaluar: carritoConVariante,
        mapTraslado: mapTrasladoVar,
      });
      const encabezadoSeleccion =
        listaElegidas.length > 1
          ? `¡Perfecto! 🚗 Agregué las **${listaElegidas.length} opciones** seleccionadas a tu cotización para **${etiquetaVehVar}**:`
          : `¡Perfecto! 🚗 Agregué la variante seleccionada a tu cotización para **${etiquetaVehVar}**:`;
      const respuestaVariante =
        `${encabezadoSeleccion}\n\n` +
        `${lineasElegidas.join('\n')}\n\n` +
        `🛒 **Total en tu carrito (${carritoConVariante.length} ${
          carritoConVariante.length === 1 ? 'ítem' : 'ítems'
        }):** **$${totalCarritoIva.toLocaleString('es-CL')} IVA inc.**${bloqueCarroUnif}${bloqueNotaRetiroVar}\n\n` +
        `Puedes finalizar tu compra directo en el link para reservar tu unidad. ¿Tienes alguna duda sobre el repuesto?`;

      return {
        vehiculoDetectado: vehActualVar,
        carritoCotizado: carritoConVariante,
        totalCarritoConIva: totalCarritoIva,
        variantesPendientesEleccion: null,
        variantesPendientesConservar1TurnoConsumido: false,
        comunaCliente: sesion.comunaCliente || null,
        modalidadEntrega: sesion.modalidadEntrega || null,
        pedidoActivo: sesion.pedidoActivo || null,
        flujoCompra: null,
        repuestoPendienteContexto: null,
        confirmacionMesaWspPendiente: null,
        escalamientosAbiertos: sesion.escalamientosAbiertos || [],
        solicitudesWspAbiertas: sesion.solicitudesWspAbiertas || [],
        respuestaTexto: respuestaVariante,
        trazaCascada: {
          accionTomada: 'cotizacion_directa',
          intencionConversacional: 'SELECCION_VARIANTE',
          vehiculoDetectado: vehActualVar,
          geminiDisponible: false,
          totalCarritoConIva: totalCarritoIva,
          reglasConocimientoAplicadas: [],
          candidatosInventario: listaElegidas,
          carroWooCommerce: linksCarroVar,
          escalamientoCreado: null,
          solicitudWspCreada: null,
        },
      };
    }

    // Si el cliente responde solo "ok", "sí", "dale" (o "comprar") tras mostrar opciones numeradas de variantes,
    // pedirle que elija una opción (sin enviar link de compra con carrito vacío y sin ir a mesa de proveedores),
    // manteniendo las variantes pendientes para su respuesta.
    if (esAfirmativoTurno || esIntencionComprar(textoBruto)) {
      const vehActualVar = sesion.vehiculoContexto || null;
      const etiquetaVehVar = vehActualVar
        ? `${vehActualVar.marca || ''} ${vehActualVar.modelo || ''} ${
            vehActualVar.anio ? `(${vehActualVar.anio})` : ''
          }`.replace(/\s+/g, ' ').trim()
        : 'tu vehículo';
      const resumenOpciones = variantesPendientesActivas
        .map((v, idx) => {
          const nomLimpio = formatearNombreProductoParaVehiculoCliente(v.nombre, {
            incluirAplicacionMarca: vehActualVar?.marca || true,
          });
          return `${idx + 1}) **${nomLimpio}** (\`${v.skuPublicoFrp}\`) — **$${Number(
            v.precioVentaConIva || 0
          ).toLocaleString('es-CL')} IVA inc.**`;
        })
        .join('\n');
      const totalCarritoActualIva = carritoActual.reduce(
        (acc, it) => acc + Number(it.precioVentaConIva || 0) * Number(it.cantidad || 1),
        0
      );
      return {
        vehiculoDetectado: vehActualVar,
        carritoCotizado: carritoActual,
        totalCarritoConIva: totalCarritoActualIva,
        variantesPendientesEleccion: variantesPendientesActivas,
        variantesPendientesConservar1TurnoConsumido: false,
        comunaCliente: sesion.comunaCliente || null,
        modalidadEntrega: sesion.modalidadEntrega || null,
        pedidoActivo: sesion.pedidoActivo || null,
        flujoCompra: null,
        repuestoPendienteContexto: sesion.repuestoPendienteContexto || null,
        confirmacionMesaWspPendiente: null,
        escalamientosAbiertos: sesion.escalamientosAbiertos || [],
        solicitudesWspAbiertas: sesion.solicitudesWspAbiertas || [],
        respuestaTexto:
          `¡Perfecto! 🚗 Para agregar el repuesto correcto a tu carrito de **${etiquetaVehVar}**, indícame **cuál de las ${variantesPendientesActivas.length} opciones prefieres** (ej. **"la primera"**, **"opción 2"** o **"ambas"**):\n\n` +
          `${resumenOpciones}`,
        trazaCascada: {
          accionTomada: 'solicitud_eleccion_variante',
          intencionConversacional: 'PREGUNTA_ELECCION_VARIANTE',
          vehiculoDetectado: vehActualVar,
          geminiDisponible: false,
          totalCarritoConIva: totalCarritoActualIva,
          reglasConocimientoAplicadas: [],
          candidatosInventario: [],
          escalamientoCreado: null,
          solicitudWspCreada: null,
        },
      };
    }
  }

  // ─── PASO 0.B: INTENCIÓN DE COMPRA DIRECTA EN TIENDA WORDPRESS (AGENTE 5) ─────
  // Un afirmativo ("sí", "ok", "dale", etc.) con `carritoCotizado` no vacío y sin `confirmacionMesaWspPendiente`
  // se trata como intención de compra (envía link de compra), nunca como mesa de proveedores.
  const estadoFlujoCompra = null;
  const compraFuePausada = false;
  const pidioComprarAhora =
    esIntencionComprar(textoBruto) ||
    (esAfirmativoTurno && carritoActual.length > 0 && !pendMesaVigente);
  const nodosDespachoActivos = await obtenerNodosDespachoActivos(db);

  // Punto 19: Si la sesión tiene un vehículo incompleto (solo marca sin modelo ni patente) y una pieza pendiente
  // (ej. acaba de recibir las opciones por marca de JAC) y el cliente responde "ok" / afirmativo,
  // responder preguntando el modelo exacto o indicando que puede comprar en el link de su modelo (nunca enviar a mesa de proveedores).
  if (
    modoForzado === 'auto' &&
    esAfirmativoTurno &&
    !pendMesaVigente &&
    carritoActual.length === 0 &&
    sesion.repuestoPendienteContexto?.resumenRepuesto &&
    sesion.vehiculoContexto?.marca &&
    sesion.vehiculoContexto.marca !== 'MULTIMARCA' &&
    !sesion.vehiculoContexto?.modelo &&
    !sesion.vehiculoContexto?.patente
  ) {
    const marcaIncompleta = sesion.vehiculoContexto.marca;
    const resumenPend = sesion.repuestoPendienteContexto.resumenRepuesto;
    return {
      vehiculoDetectado: sesion.vehiculoContexto,
      carritoCotizado: [],
      comunaCliente: sesion.comunaCliente || null,
      modalidadEntrega: sesion.modalidadEntrega || null,
      pedidoActivo: sesion.pedidoActivo || null,
      flujoCompra: null,
      repuestoPendienteContexto: sesion.repuestoPendienteContexto,
      confirmacionMesaWspPendiente: null,
      escalamientosAbiertos: sesion.escalamientosAbiertos || [],
      solicitudesWspAbiertas: sesion.solicitudesWspAbiertas || [],
      respuestaTexto: `¡Perfecto! 🚗 Para confirmarte el link exacto de **${resumenPend}** compatible con tu **${marcaIncompleta}**, ¿me indicas qué **modelo y año** es tu vehículo (o la **patente**)? Si ya viste tu modelo en las opciones de arriba, puedes ingresar directo a su link de compra en **facilrepuestos.cl**.`,
      trazaCascada: {
        accionTomada: 'pregunta_modelo_vehiculo_incompleto',
        intencionConversacional: 'PREGUNTA_MODELO_VEHICULO',
        vehiculoDetectado: sesion.vehiculoContexto,
        reglasConocimientoAplicadas: [],
        candidatosInventario: [],
        escalamientoCreado: null,
        solicitudWspCreada: null,
      },
    };
  }

  if (modoForzado === 'auto' && pidioComprarAhora) {
    if (carritoActual.length === 0) {
      return {
        vehiculoDetectado: sesion.vehiculoContexto || null,
        carritoCotizado: [],
        comunaCliente: sesion.comunaCliente || null,
        modalidadEntrega: sesion.modalidadEntrega || null,
        pedidoActivo: sesion.pedidoActivo || null,
        flujoCompra: null,
        repuestoPendienteContexto: null,
        confirmacionMesaWspPendiente: null,
        escalamientosAbiertos: sesion.escalamientosAbiertos || [],
        solicitudesWspAbiertas: sesion.solicitudesWspAbiertas || [],
        respuestaTexto:
          'Aún no tenemos un repuesto cotizado en pantalla. Cuéntame **qué repuesto necesitas** y la **patente** de tu vehículo (o marca, modelo y año) para enviarte el link directo de compra en **facilrepuestos.cl**.',
        trazaCascada: {
          accionTomada: 'flujo_compra_sin_items',
          vehiculoDetectado: sesion.vehiculoContexto || null,
          reglasConocimientoAplicadas: [],
          candidatosInventario: [],
          escalamientoCreado: null,
          solicitudWspCreada: null,
        },
      };
    }

    const linksCarro = construirLinksCarroWooCommerce(carritoActual);
    const lineasLinks = carritoActual.map((it) => {
      const nomLimpio = formatearNombreProductoParaVehiculoCliente(it.nombre);
      return `• **${nomLimpio}** (\`${it.skuPublicoFrp}\`) — **$${Number(it.precioVentaConIva || 0).toLocaleString('es-CL')} IVA inc.**\n  👉 ${it.urlProductoWoo}`;
    });
    const linkCarroMulti =
      carritoActual.length > 1 && linksCarro?.urlCarroUnificado
        ? `\n\n🛒 **Link de tu carro con todos los productos:**\n👉 ${linksCarro.urlCarroUnificado}`
        : '';

    return {
      vehiculoDetectado: sesion.vehiculoContexto || null,
      carritoCotizado: carritoActual,
      comunaCliente: sesion.comunaCliente || null,
      modalidadEntrega: sesion.modalidadEntrega || null,
      pedidoActivo: sesion.pedidoActivo || null,
      flujoCompra: null,
      repuestoPendienteContexto: null,
      confirmacionMesaWspPendiente: null,
      escalamientosAbiertos: sesion.escalamientosAbiertos || [],
      solicitudesWspAbiertas: sesion.solicitudesWspAbiertas || [],
      respuestaTexto:
        `¡Excelente! 🛒 Para realizar tu compra de inmediato (ahí mismo en la página podrás elegir **despacho a tu dirección o retiro en tienda**, ver tu fecha de entrega y pagar con Webpay o transferencia), ingresa directo aquí:\n\n` +
        `${lineasLinks.join('\n')}${linkCarroMulti}\n\n` +
        `Apenas completes tu compra en **facilrepuestos.cl**, el sistema me avisa automáticamente para enviarte la confirmación por este mismo WhatsApp.`,
      trazaCascada: {
        accionTomada: 'cotizacion_directa',
        intencionConversacional: 'INTENCION_COMPRA',
        vehiculoDetectado: sesion.vehiculoContexto || null,
        reglasConocimientoAplicadas: [],
        candidatosInventario: carritoActual,
        escalamientoCreado: null,
        solicitudWspCreada: null,
      },
    };
  }

  // ─── PASO 0.C: ANTI-SPAM DE SEGUIMIENTO ("ESPERO", "GRACIAS", "¿AÚN NADA?") ─
  const tienePendientes =
    (Array.isArray(sesion.escalamientosAbiertos) && sesion.escalamientosAbiertos.length > 0) ||
    (Array.isArray(sesion.solicitudesWspAbiertas) && sesion.solicitudesWspAbiertas.length > 0);

  if (esMensajeSeguimientoOCortesia(textoBruto) && modoForzado === 'auto') {
    if (respuestasVivas.length > 0) {
      const detalleRespuestas = respuestasVivas.map((r) => {
        const nomLimpio = formatearNombreProductoParaVehiculoCliente(r.repuesto);
        return `• **${nomLimpio}** (\`${r.skuPublicoFrp}\`) — **$${r.precioVentaConIva.toLocaleString(
          'es-CL'
        )} IVA inc.**\n  ${r.explicacion}`;
      });
      return {
        vehiculoDetectado: sesion.vehiculoContexto || null,
        carritoCotizado: carritoActual,
        comunaCliente: sesion.comunaCliente || null,
        modalidadEntrega: sesion.modalidadEntrega || null,
        pedidoActivo: sesion.pedidoActivo || null,
        escalamientosAbiertos: [],
        solicitudesWspAbiertas: [],
        respuestaTexto:
          `¡Buenas noticias! 🎉 Ya tenemos confirmado tu repuesto:\n\n` +
          `${detalleRespuestas.join('\n\n')}\n\n` +
          `¿Lo necesitas para **retiro en nuestra sucursal de La Florida** o prefieres **despacho a domicilio / región**?`,
        trazaCascada: {
          accionTomada: 'respuesta_proveedor_en_vivo',
          vehiculoDetectado: sesion.vehiculoContexto || null,
          reglasConocimientoAplicadas: [],
          candidatosInventario: carritoActual,
          escalamientoCreado: null,
          solicitudWspCreada: null,
        },
      };
    }

    if (tienePendientes) {
      return {
        vehiculoDetectado: sesion.vehiculoContexto || null,
        carritoCotizado: carritoActual,
        comunaCliente: sesion.comunaCliente || null,
        modalidadEntrega: sesion.modalidadEntrega || null,
        pedidoActivo: sesion.pedidoActivo || null,
        escalamientosAbiertos: sesion.escalamientosAbiertos || [],
        solicitudesWspAbiertas: sesion.solicitudesWspAbiertas || [],
        respuestaTexto:
          `⏳ Seguimos validando con nuestros proveedores internos. Apenas encontremos tu repuesto te lo confirmaremos por este mismo WhatsApp.`,
        trazaCascada: {
          accionTomada: 'seguimiento_sin_duplicar',
          vehiculoDetectado: sesion.vehiculoContexto || null,
          reglasConocimientoAplicadas: [],
          candidatosInventario: carritoActual,
          escalamientoCreado: null,
          solicitudWspCreada: null,
        },
      };
    }
  }

  // ─── PASO 0.D: SELECCIÓN DE COMUNA / RETIRO EN BODEGA VS DESPACHO ──────────
  const infoEntrega = detectarComunaOModalidadEntrega(textoBruto);
  if (infoEntrega.comunaDetectada?.nombre) {
    sesion.comunaCliente = infoEntrega.comunaDetectada.nombre;
  }
  const infoRepuestoParaEntrega = extraerRepuestoYCategoria(textoBruto, sesion.vehiculoContexto);
  const mencionaPiezaBrutaEnEntrega = contieneRepuestoRealOCodigo(
    textoBruto,
    infoRepuestoParaEntrega.tokensRepuesto
  );

  // Si el cliente dice "Calcula envío a Limache de cinta de airbag" y esa pieza YA está en su carrito cotizado,
  // no es una pieza nueva: filtramos su carrito a esa pieza específica y calculamos el despacho referencial de inmediato.
  const tokensPiezaEntrega = infoRepuestoParaEntrega.tokensRepuesto || [];
  const itemsCarritoCoincidentes =
    tokensPiezaEntrega.length > 0 && carritoActual.length > 0
      ? carritoActual.filter((it) => {
          const nomNorm = String(it.nombre || '')
            .toUpperCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '');
          return tokensPiezaEntrega.some((tok) => nomNorm.includes(tok));
        })
      : [];
  const pideEnvioDeItemYaCotizado =
    mencionaPiezaBrutaEnEntrega &&
    itemsCarritoCoincidentes.length > 0 &&
    tokensPiezaEntrega.every((tok) =>
      itemsCarritoCoincidentes.some((it) =>
        String(it.nombre || '')
          .toUpperCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .includes(tok)
      )
    );

  if (pideEnvioDeItemYaCotizado && itemsCarritoCoincidentes.length < carritoActual.length) {
    carritoActual = itemsCarritoCoincidentes;
  }

  const mencionaPiezaNuevaEnEntrega = mencionaPiezaBrutaEnEntrega && !pideEnvioDeItemYaCotizado;

  if (
    infoEntrega.esMensajeEntrega &&
    !mencionaPiezaNuevaEnEntrega &&
    modoForzado === 'auto'
  ) {
    const nombreComuna =
      infoEntrega.comunaDetectada?.nombre || sesion.comunaCliente || 'Santiago (RM)';
    const modalidad =
      infoEntrega.modalidadPreferida === 'retiro_bodega'
        ? 'retiro_bodega'
        : 'despacho_domicilio';

    // Si en el mismo mensaje el cliente también preguntó por horario o garantía (Agente 1 + Agente 3 en paralelo),
    // construir el bloque complementario para no ignorar la primera mitad de su pregunta.
    const upperMsgEntrega = String(textoBruto || '')
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    const bloquesComplementariosAgente1 = [];
    if (
      /\b(HORARIO|HORARIOS|A\s+QUE\s+HORA\s+ABREN|A\s+QUE\s+HORA\s+CIERRAN|ATIENDEN\s+HOY|ABIERTOS?\s+HOY|SABADO|DOMINGO)\b/.test(
        upperMsgEntrega
      )
    ) {
      const ctxHora = obtenerContextoHoraChile();
      bloquesComplementariosAgente1.push(
        `⏰ **Horario de sucursal (Enrique Olivares 224, La Florida):** Lunes a jueves 09:30 a 18:00 hrs, viernes 09:30 a 17:00 hrs y sábados 09:30 a 14:00 hrs (${
          ctxHora.abierto ? `abiertos ahora hasta las ${ctxHora.cierreHoy}` : 'cerrado en este momento'
        }).`
      );
    }
    if (/\b(GARANTIA|GARANTIAS|DEVOLUCION|DEVOLUCIONES)\b/.test(upperMsgEntrega)) {
      bloquesComplementariosAgente1.push(
        `🛡️ **Garantía:** Todos nuestros repuestos nuevos cuentan con **3 meses de garantía** por falla de fábrica o compatibilidad.`
      );
    }

    if (carritoActual.length === 0) {
      const cotRefSinCarro = cotizarDespachoAnticipado({
        direccionOComuna: nombreComuna,
        itemsCarrito: [],
        nodosActivos: nodosDespachoActivos,
        modalidad: modalidad === 'retiro_bodega' ? 'Retiro en tienda' : 'Despacho a domicilio',
      });
      const baseSinCarro =
        modalidad === 'retiro_bodega'
          ? `📍 **Retiro en nuestra sucursal (Enrique Olivares 224, La Florida — $0 costo de envío)** previa compra y coordinación.\nCuéntame qué **repuesto** necesitas y la **patente** (o marca, modelo y año) de tu vehículo para cotizarte al instante.`
          : `🚚 **Valores referenciales de despacho a ${nombreComuna}** (${cotRefSinCarro.tiempoEstimado || '1 a 2 días hábiles'} vía Starken / Blue Express):\n` +
            `• **Repuestos pequeños / livianos (Talla XS–S, ej. filtros, bujías, cinta airbag, pastillas):** **~$${Number(cotRefSinCarro.costoDespachoConIva || 4990).toLocaleString('es-CL')} IVA inc.** (rango referencial **${cotRefSinCarro.rangoReferencialTexto || '$4.990 a $7.990 IVA inc.'}**)\n` +
            `• **Repuestos medianos (Talla M, ej. discos, amortiguadores, radiador):** **~$7.990 a $11.990 IVA inc.**\n\n` +
            `Cuéntame qué **repuesto** necesitas y para qué **vehículo** (patente o marca, modelo y año) para darte el precio exacto junto con el envío.`;
      const respuestaSinCarro =
        bloquesComplementariosAgente1.length > 0
          ? `${bloquesComplementariosAgente1.join('\n\n')}\n\n${baseSinCarro}`
          : baseSinCarro;

      return {
        vehiculoDetectado: sesion.vehiculoContexto || null,
        carritoCotizado: [],
        variantesPendientesEleccion: !yaSeConservaronVariantes1Turno
          ? variantesPendientesActivas || null
          : null,
        variantesPendientesConservar1TurnoConsumido:
          !yaSeConservaronVariantes1Turno && Boolean(variantesPendientesActivas),
        comunaCliente: nombreComuna,
        modalidadEntrega: modalidad,
        pedidoActivo: sesion.pedidoActivo || null,
        escalamientosAbiertos: sesion.escalamientosAbiertos || [],
        solicitudesWspAbiertas: sesion.solicitudesWspAbiertas || [],
        respuestaTexto: respuestaSinCarro,
        trazaCascada: {
          accionTomada: 'cotizacion_directa',
          vehiculoDetectado: sesion.vehiculoContexto || null,
          reglasConocimientoAplicadas: [],
          candidatosInventario: [],
          escalamientoCreado: null,
          solicitudWspCreada: null,
        },
      };
    }

    const itemsBateriaEntrega = carritoActual.filter((it) => esItemBateriaAutomotriz(it));
    const itemsNoBateriaEntrega = carritoActual.filter((it) => !esItemBateriaAutomotriz(it));
    const soloBateriasEntrega =
      itemsBateriaEntrega.length > 0 && itemsNoBateriaEntrega.length === 0;
    const bateriaConOtrosEntrega =
      itemsBateriaEntrega.length > 0 && itemsNoBateriaEntrega.length > 0;

    const totalIva = carritoActual.reduce((acc, it) => acc + Number(it.precioVentaConIva || 0), 0);
    const ultItem = carritoActual[carritoActual.length - 1];
    const nombreLimpioUlt = formatearNombreProductoParaVehiculoCliente(ultItem?.nombre);

    const mapTrasladoEntrega =
      process.env.ALLOW_TEST_OVERRIDES === '1' && sesion?.mapTrasladoOverride !== undefined
        ? sesion.mapTrasladoOverride
        : cacheCatalogoAgente.mapTrasladoNodo !== undefined
          ? cacheCatalogoAgente.mapTrasladoNodo
          : TABLA_MAP_TRASLADO_OFICIAL;
    const cotizacionRef = cotizarDespachoAnticipado({
      direccionOComuna: nombreComuna,
      itemsCarrito: itemsNoBateriaEntrega.length > 0 ? itemsNoBateriaEntrega : carritoActual,
      nodosActivos: nodosDespachoActivos,
      modalidad: 'Despacho a domicilio',
      mapTraslado: mapTrasladoEntrega,
    });
    const promesaEntrega = calcularPromesaRetiroYDespacho({
      itemsCarrito: carritoActual,
      mapTraslado: mapTrasladoEntrega,
    });
    const costoEnvioRef = Number(cotizacionRef.costoDespachoConIva || 0);
    const rangoRefTxt = cotizacionRef.rangoReferencialTexto
      ? ` (rango referencial **${cotizacionRef.rangoReferencialTexto}**)`
      : '';

    // Si además de consultar envío/retiro el cliente hizo una pregunta sobre el producto en su carrito ("¿es el par y cuánto sale el envío a Maipú?", "¿qué marca es y cuánto demora a Rancagua?"),
    // unir la respuesta del Agente 1 sobre el producto con el cálculo logístico del Agente 3.
    const tienePreguntaAdicionalSobreItem =
      /\b(ES\s+(?:EL\s+|POR\s+)?PAR|VIENE\s+(?:EL\s+|POR\s+)?PAR|SON\s+LOS\s+DOS|VIENE\s+COMPLETO|VIENE\s+CON|ES\s+INDIVIDUAL|QUE\s+MARCA|ORIGEN|CHINO|COREANO|JAPONES|ORIGINAL|ALTERNATIVO|OEM|CUANTOS?\s+QUEDAN|CUANTAS?\s+QUEDAN|STOCK|FOTOS?|IMAGEN|DESCUENTO|REBAJA|SIRVE|CALZA|COMPATIBLE)\b/.test(
        upperMsgEntrega
      );
    if (tienePreguntaAdicionalSobreItem) {
      const respItemAgente1 = construirRespuestaPreguntaSobreProductoCotizado({
        textoCliente: textoBruto,
        carritoCotizado: carritoActual,
        vehiculo: sesion.vehiculoContexto || null,
      });
      if (
        respItemAgente1 &&
        !/^Tengo en pantalla tu cotizaci[oó]n/i.test(String(respItemAgente1).trim())
      ) {
        const respItemSinLinkDuplicado = String(respItemAgente1)
          .split('\n')
          .filter((line) => !line.trim().startsWith('👉'))
          .join('\n')
          .trim();
        if (respItemSinLinkDuplicado) {
          bloquesComplementariosAgente1.unshift(respItemSinLinkDuplicado);
        }
      }
    }

    let respuestaTexto = '';
    if (soloBateriasEntrega) {
      respuestaTexto =
        `📍 **Solo Retiro en La Florida (Baterías):** Por normativa de transporte, las **baterías se entregan exclusivamente con retiro en nuestra sucursal de Enrique Olivares 224, La Florida** (no cuentan con despacho a domicilio ni a regiones).\n` +
        `${promesaEntrega.textoRetiroCarrito}.\n` +
        `👉 Reserva tu **${nombreLimpioUlt}** (\`${ultItem?.skuPublicoFrp}\` — **$${totalIva.toLocaleString('es-CL')} IVA inc.**) para retiro aquí: ${ultItem?.urlProductoWoo}`;
    } else if (modalidad === 'retiro_bodega') {
      respuestaTexto =
        `📍 **Retiro en nuestra sucursal (Enrique Olivares 224, La Florida — $0 costo de envío):**\n` +
        `${promesaEntrega.textoRetiroCarrito}.\n` +
        `Al ingresar al link de tu **${nombreLimpioUlt}** (\`${ultItem?.skuPublicoFrp}\` — **$${totalIva.toLocaleString('es-CL')} IVA inc.**) podrás seleccionar retiro en tienda y finalizar tu compra directo en la web:\n` +
        `👉 ${ultItem?.urlProductoWoo}`;
    } else if (bateriaConOtrosEntrega) {
      const totalSinBateriaIva = itemsNoBateriaEntrega.reduce(
        (acc, it) => acc + Number(it.precioVentaConIva || 0),
        0
      );
      respuestaTexto =
        `⚠️ **Nota sobre la batería:** La **batería** se entrega **exclusivamente con retiro en nuestra sucursal de Enrique Olivares 224, La Florida** (nunca por despacho); el resto de tus productos se despacha en un **pedido aparte**.\n` +
        `🚚 **Valor referencial de envío a ${nombreComuna} (resto del pedido):** **~$${costoEnvioRef.toLocaleString('es-CL')} IVA inc.**${rangoRefTxt} (${cotizacionRef.tiempoEstimado || '1 a 2 días hábiles'}).\n` +
        `• **Productos despachables:** $${totalSinBateriaIva.toLocaleString('es-CL')} IVA inc. → **Total estimado con envío:** **~$${(totalSinBateriaIva + costoEnvioRef).toLocaleString('es-CL')} IVA inc.**`;
    } else {
      const esTrasladoCentroOMixto =
        promesaEntrega.tipoOrigenConsolidado === 'bodega_centro_traslado' ||
        promesaEntrega.tipoOrigenConsolidado === 'mixto_santiago_y_traslado';
      const sufijoTiempoEntrega = esTrasladoCentroOMixto
        ? `(${cotizacionRef.tiempoEstimado})`
        : `(${cotizacionRef.tiempoEstimado || '1 a 2 días hábiles'} vía Starken / Blue Express)`;
      const etiquetaRepuestosCarrito =
        carritoActual.length > 1
          ? carritoActual
              .map((it) => `${formatearNombreProductoParaVehiculoCliente(it.nombre)} [${it.skuPublicoFrp}]`)
              .join(' + ')
          : nombreLimpioUlt;
      respuestaTexto =
        `🚚 **Valor referencial de envío a ${nombreComuna}:** **~$${costoEnvioRef.toLocaleString('es-CL')} IVA inc.**${rangoRefTxt} ${sufijoTiempoEntrega}.\n` +
        `• **Repuesto (${etiquetaRepuestosCarrito}):** $${totalIva.toLocaleString('es-CL')} IVA inc. → **Total estimado referencial con envío:** **~$${(totalIva + costoEnvioRef).toLocaleString('es-CL')} IVA inc.**\n` +
        `👉 Al comprar directamente en el link de la página se calculará tu despacho exacto: ${ultItem?.urlProductoWoo}`;
    }
    if (bloquesComplementariosAgente1.length > 0) {
      respuestaTexto = `${bloquesComplementariosAgente1.join('\n\n')}\n\n${respuestaTexto}`;
    }

    return {
      vehiculoDetectado: sesion.vehiculoContexto || null,
      carritoCotizado: carritoActual,
      variantesPendientesEleccion: !yaSeConservaronVariantes1Turno
        ? variantesPendientesActivas || null
        : null,
      variantesPendientesConservar1TurnoConsumido:
        !yaSeConservaronVariantes1Turno && Boolean(variantesPendientesActivas),
      comunaCliente: nombreComuna,
      modalidadEntrega: modalidad,
      pedidoActivo: sesion.pedidoActivo || null,
      escalamientosAbiertos: sesion.escalamientosAbiertos || [],
      solicitudesWspAbiertas: sesion.solicitudesWspAbiertas || [],
      respuestaTexto,
      trazaCascada: {
        accionTomada: 'cotizacion_directa',
        vehiculoDetectado: sesion.vehiculoContexto || null,
        reglasConocimientoAplicadas: [],
        candidatosInventario: carritoActual,
        escalamientoCreado: null,
        solicitudWspCreada: null,
      },
    };
  }

  // ─── PASO 1: IDENTIFICAR VEHÍCULO POR PATENTE, PADRÓN IA, VIN O TEXTO NORMALIZADO ─────
  const vehiculoExplicitoEnTurno =
    vehiculoFotoEfectivo ||
    (await resolverVehiculoOmnicanal({
      patenteInput: patenteFotoEfectiva,
      textoMensaje: textoCombinado,
      vehiculoActual: null,
    }));
  const MODELOS_GENERICOS_NO_SOBRESCRIBEN = new Set([
    'TRUCK', 'VAN', 'CARGO', 'PICKUP', 'MINIBUS', 'FURGON', 'CAMION', 'CAMIONETA', 'SEDAN', 'SUV', 'BOX', 'CHASIS',
  ]);
  const modExpBase = String(vehiculoExplicitoEnTurno?.modelo || '')
    .trim()
    .toUpperCase()
    .split(/[\s-]+/)[0] || '';
  const modSesBase = String(sesion.vehiculoContexto?.modelo || '')
    .trim()
    .toUpperCase()
    .split(/[\s-]+/)[0] || '';
  const marcaExpUpper = String(vehiculoExplicitoEnTurno?.marca || '').trim().toUpperCase();
  const marcaSesUpper = String(sesion.vehiculoContexto?.marca || '').trim().toUpperCase();
  const marcaExplicitaEnTexto = MARCAS_CONOCIDAS.some((m) =>
    new RegExp(`\\b${m}\\b`, 'i').test(
      normalizarTextoAutomotriz(textoCombinado)
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
    )
  );
  const esMismaMarcaOSinMarcaExplicita =
    !marcaExplicitaEnTexto ||
    !marcaExpUpper ||
    marcaExpUpper === 'MULTIMARCA' ||
    !marcaSesUpper ||
    marcaSesUpper === 'MULTIMARCA' ||
    marcaExpUpper === marcaSesUpper;

  // "TRUCK", "VAN", "CARGO", etc. solo se ignoran cuando la marca del turno es la misma de la sesión o no se menciona marca.
  // Si el cliente menciona explícitamente otra marca (ej. sesión FOTON MIDI, mensaje "ahora busco para mi DFSK Truck"), es un cambio de vehículo normal.
  const esGenericoSobreModeloPrevio =
    Boolean(modSesBase) &&
    Boolean(modExpBase) &&
    MODELOS_GENERICOS_NO_SOBRESCRIBEN.has(modExpBase) &&
    esMismaMarcaOSinMarcaExplicita &&
    !vehiculoExplicitoEnTurno?.patente;

  // Resolución de una pregunta de conflicto pendiente del turno inmediatamente anterior ("El Changan" vs "El Foton")
  const ultimoMsgAgenteConf = Array.isArray(sesion.mensajes)
    ? [...sesion.mensajes].reverse().find((m) => m.autor === 'agente_ia' || m.rol === 'agente')
    : null;
  const conflictoPrevioActivo =
    sesion.vehiculoContexto?.conflictoModelo ||
    (ultimoMsgAgenteConf?.trazaCascada?.accionTomada === 'confirmacion_conflicto_modelo'
      ? ultimoMsgAgenteConf.trazaCascada.conflictoModelo || null
      : null);

  let resolvioConflictoAFavorNuevo = false;
  let resolvioConflictoAFavorPrevio = false;
  if (conflictoPrevioActivo) {
    const upperRespConf = normalizarTextoAutomotriz(textoCombinado)
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    const mNuevo = String(conflictoPrevioActivo.marcaMencionada || '').toUpperCase();
    const modNuevo = String(conflictoPrevioActivo.modeloMencionado || '').toUpperCase();
    const mPrev = String(conflictoPrevioActivo.marcaPrevia || '').toUpperCase();
    const modPrev = String(conflictoPrevioActivo.modeloPrevio || '').toUpperCase();
    const nombraNuevo =
      (mNuevo && new RegExp(`\\b${mNuevo}\\b`).test(upperRespConf)) ||
      (modNuevo && new RegExp(`\\b${modNuevo}\\b`).test(upperRespConf));
    const nombraPrevio =
      (mPrev && new RegExp(`\\b${mPrev}\\b`).test(upperRespConf)) ||
      (modPrev && new RegExp(`\\b${modPrev}\\b`).test(upperRespConf));
    if (nombraNuevo && !nombraPrevio) {
      resolvioConflictoAFavorNuevo = true;
    } else if (nombraPrevio && !nombraNuevo) {
      resolvioConflictoAFavorPrevio = true;
    }
  }

  const infoRepuestoPreliminarTurno = extraerRepuestoYCategoria(textoCombinado, vehiculoExplicitoEnTurno);
  const tienePiezaNuevaEnMensajeActual = contieneRepuestoRealOCodigo(
    textoCombinado,
    infoRepuestoPreliminarTurno.tokensRepuesto
  );
  const pideCambioVehiculoConNuevaBusqueda =
    /\b(AHORA\s+BUSCO|AHORA\s+NECESITO|TAMBIEN\s+BUSCO|PARA\s+OTRO\s+AUTO|PARA\s+MI\s+OTR[OA])\b/i.test(
      textoCombinado
    );

  const cambioDeVehiculoDetectado = resolvioConflictoAFavorPrevio
    ? false
    : resolvioConflictoAFavorNuevo
      ? true
      : esGenericoSobreModeloPrevio
        ? false
        : esCambioDeVehiculoRespectoASesion(
            vehiculoExplicitoEnTurno,
            sesion.vehiculoContexto || null
          );

  let conflictoModeloPendientePregunta = null;
  // Si ya había un modelo resuelto en sesión y el cliente nombra otro modelo sin patente,
  // sin estar resolviendo el conflicto y sin estar pidiendo directamente una pieza nueva con marca explícita ("ahora busco guardafango para mi DFSK Truck"),
  // conservar el modelo previo + el año y preguntar al cliente antes de reemplazarlo.
  if (
    cambioDeVehiculoDetectado &&
    !resolvioConflictoAFavorNuevo &&
    !resolvioConflictoAFavorPrevio &&
    sesion.vehiculoContexto?.modelo &&
    vehiculoExplicitoEnTurno?.modelo &&
    !vehiculoExplicitoEnTurno?.patente &&
    !(
      !esMismaMarcaOSinMarcaExplicita &&
      (MODELOS_GENERICOS_NO_SOBRESCRIBEN.has(modExpBase) ||
        tienePiezaNuevaEnMensajeActual ||
        pideCambioVehiculoConNuevaBusqueda)
    )
  ) {
    conflictoModeloPendientePregunta = {
      marcaPrevia: sesion.vehiculoContexto.marca,
      modeloPrevio: sesion.vehiculoContexto.modelo,
      anioPrevio: sesion.vehiculoContexto.anio || null,
      marcaMencionada: vehiculoExplicitoEnTurno.marca || sesion.vehiculoContexto.marca,
      modeloMencionado: vehiculoExplicitoEnTurno.modelo,
    };
  }
  // Si el cliente cambió a un auto distinto (y no quedó frenado en pregunta de conflicto),
  // limpiar el carrito cotizado del auto anterior, pero rescatar el repuesto que estaba buscando (de repuestoPendienteContexto, confirmacionMesaWspPendiente o carrito previo)
  if (cambioDeVehiculoDetectado && !conflictoModeloPendientePregunta) {
    const piezaActivaRescate = obtenerPiezaBaseActivaEnSesion(sesion);
    const ultItemCarroPrev =
      Array.isArray(sesion.carritoCotizado) && sesion.carritoCotizado.length > 0
        ? sesion.carritoCotizado[sesion.carritoCotizado.length - 1]
        : null;
    const resumenItemCarroPrev = ultItemCarroPrev
      ? String(ultItemCarroPrev.subConsultaResumen || '')
          .trim() ||
        String(ultItemCarroPrev.nombre || '')
          .toUpperCase()
          .split(/\s+PARA\s+/)[0]
          .replace(/\([^)]*\)/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      : '';
    const repuestoRescatadoDePendiente =
      sesion.repuestoPendienteContexto ||
      (sesion.confirmacionMesaWspPendiente?.resumenFaltantes
        ? {
            tokensRepuesto: String(sesion.confirmacionMesaWspPendiente.resumenFaltantes)
              .split(/\s+/)
              .filter(Boolean),
            resumenRepuesto: sesion.confirmacionMesaWspPendiente.resumenFaltantes,
            textoOriginal: sesion.confirmacionMesaWspPendiente.resumenFaltantes,
          }
        : resumenItemCarroPrev
          ? {
              tokensRepuesto: resumenItemCarroPrev.split(/\s+/).filter(Boolean),
              resumenRepuesto: resumenItemCarroPrev,
              textoOriginal: resumenItemCarroPrev,
            }
          : piezaActivaRescate
            ? {
                tokensRepuesto: [piezaActivaRescate],
                resumenRepuesto: piezaActivaRescate,
                textoOriginal: piezaActivaRescate,
              }
            : null);
    carritoActual = [];
    sesion = {
      ...sesion,
      carritoCotizado: [],
      repuestoPendienteContexto: repuestoRescatadoDePendiente,
      confirmacionMesaWspPendiente: null,
    };
  }
  let vehiculo = resolvioConflictoAFavorPrevio
    ? {
        ...(sesion.vehiculoContexto || {}),
        conflictoModelo: undefined,
      }
    : resolvioConflictoAFavorNuevo && conflictoPrevioActivo
      ? {
          patente: '',
          marca: conflictoPrevioActivo.marcaMencionada || vehiculoExplicitoEnTurno?.marca || 'MULTIMARCA',
          modelo: conflictoPrevioActivo.modeloMencionado || vehiculoExplicitoEnTurno?.modelo || '',
          anio: vehiculoExplicitoEnTurno?.anio || null,
          motor: vehiculoExplicitoEnTurno?.motor || '',
          vin: '',
          fuente: 'inferido_mensaje',
        }
      : vehiculoFotoEfectivo ||
        (await resolverVehiculoOmnicanal({
          patenteInput: patenteFotoEfectiva,
          textoMensaje: textoCombinado,
          vehiculoActual:
            cambioDeVehiculoDetectado && !conflictoModeloPendientePregunta
              ? null
              : sesion.vehiculoContexto || null,
        }));

  // Si ya había un vehículo en sesión y el cliente envía padrón o menciona año/motor/VIN sin cambiar de auto,
  // enriquecer el vehículo en sesión con los nuevos datos extraídos sin reemplazar un modelo ya resuelto ni borrar el año
  if (
    (!cambioDeVehiculoDetectado || conflictoModeloPendientePregunta) &&
    !resolvioConflictoAFavorPrevio &&
    sesion.vehiculoContexto &&
    (vehiculoFotoEfectivo || vehiculoExplicitoEnTurno)
  ) {
    const baseV = sesion.vehiculoContexto;
    const extraV = vehiculoFotoEfectivo || vehiculoExplicitoEnTurno || {};
    const extraModBase = String(extraV.modelo || '').trim().toUpperCase().split(/[\s-]+/)[0] || '';
    const baseModBase = String(baseV.modelo || '').trim().toUpperCase().split(/[\s-]+/)[0] || '';
    const conservarModeloBase =
      Boolean(baseV.modelo) &&
      ((MODELOS_GENERICOS_NO_SOBRESCRIBEN.has(extraModBase) && esMismaMarcaOSinMarcaExplicita) ||
        Boolean(conflictoModeloPendientePregunta) ||
        (baseModBase && extraModBase && baseModBase !== extraModBase && !extraV.patente));
    vehiculo = {
      ...baseV,
      ...extraV,
      marca:
        conservarModeloBase && baseV.marca && baseV.marca !== 'MULTIMARCA'
          ? baseV.marca
          : extraV.marca || baseV.marca,
      modelo: conservarModeloBase
        ? baseV.modelo
        : extraV.modelo && String(extraV.modelo).length >= String(baseV.modelo || '').length
          ? extraV.modelo
          : baseV.modelo || extraV.modelo,
      anio: conservarModeloBase ? baseV.anio || extraV.anio || null : extraV.anio || baseV.anio || null,
      motor: extraV.motor || baseV.motor || null,
      vin: extraV.vin || baseV.vin || null,
      patente: extraV.patente || baseV.patente || null,
      ...(conflictoModeloPendientePregunta ? { conflictoModelo: conflictoModeloPendientePregunta } : {}),
    };
  }

  // Si en el turno actual el vehículo todavía no tiene modelo (ej. en un turno anterior dijo "Cherry erinson 5 año 2017"
  // y en este turno solo dijo "Parachoque"), recuperar el modelo desde el historial completo de mensajes del cliente en la sesión.
  if (
    !cambioDeVehiculoDetectado &&
    (!vehiculo || !vehiculo.modelo) &&
    Array.isArray(sesion?.mensajes) &&
    sesion.mensajes.length > 0
  ) {
    const historialTextosCliente = sesion.mensajes
      .filter((m) => m.autor === 'cliente' && m.texto && !/^\[Foto\b/i.test(String(m.texto).trim()))
      .slice(-8)
      .map((m) => String(m.texto))
      .join(' . ');
    if (historialTextosCliente) {
      const vehiculoHistorial = await resolverVehiculoOmnicanal({
        patenteInput: null,
        textoMensaje: historialTextosCliente,
        vehiculoActual: vehiculo || sesion.vehiculoContexto || null,
      });
      if (vehiculoHistorial && (vehiculoHistorial.modelo || vehiculoHistorial.marca)) {
        vehiculo = {
          ...(vehiculo || {}),
          ...vehiculoHistorial,
          marca: (vehiculo && vehiculo.marca) || vehiculoHistorial.marca,
          modelo: (vehiculo && vehiculo.modelo) || vehiculoHistorial.modelo,
          anio: (vehiculo && vehiculo.anio) || vehiculoHistorial.anio || null,
          motor: (vehiculo && vehiculo.motor) || vehiculoHistorial.motor || null,
          vin: (vehiculo && vehiculo.vin) || vehiculoHistorial.vin || null,
          patente: (vehiculo && vehiculo.patente) || vehiculoHistorial.patente || null,
        };
      }
    }
  }

  // Si hubo conflicto de modelo (ej. tenía un vehículo ya resuelto y nombró otro modelo sin patente),
  // conservar el modelo previo y el año, y preguntar al cliente antes de reemplazarlo.
  if (conflictoModeloPendientePregunta && modoForzado === 'auto') {
    const infoRepConf = extraerRepuestoYCategoria(textoCombinado, vehiculo);
    const ultItemCarroConf =
      (Array.isArray(carritoActual) && carritoActual.length > 0
        ? carritoActual[carritoActual.length - 1]
        : null) ||
      (Array.isArray(variantesPendientesActivas) && variantesPendientesActivas.length > 0
        ? variantesPendientesActivas[0]
        : null);
    const resumenItemCarroConf = ultItemCarroConf
      ? String(ultItemCarroConf.subConsultaResumen || '').trim() ||
        String(ultItemCarroConf.nombre || '')
          .toUpperCase()
          .split(/\s+PARA\s+/)[0]
          .replace(/\([^)]*\)/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      : '';
    const repuestoPendienteConf =
      infoRepConf.tokensRepuesto.length > 0 &&
      contieneRepuestoRealOCodigo(textoCombinado, infoRepConf.tokensRepuesto)
        ? {
            tokensRepuesto: infoRepConf.tokensRepuesto,
            resumenRepuesto: infoRepConf.resumenRepuesto,
            textoOriginal: textoBruto,
          }
        : sesion.repuestoPendienteContexto ||
          (resumenItemCarroConf
            ? {
                tokensRepuesto: resumenItemCarroConf.split(/\s+/).filter(Boolean),
                resumenRepuesto: resumenItemCarroConf,
                textoOriginal: resumenItemCarroConf,
              }
            : null);
    const etiquetaPrev = [
      conflictoModeloPendientePregunta.marcaPrevia || conflictoModeloPendientePregunta.marca,
      conflictoModeloPendientePregunta.modeloPrevio,
      conflictoModeloPendientePregunta.anioPrevio
        ? `(${conflictoModeloPendientePregunta.anioPrevio})`
        : '',
    ]
      .filter(Boolean)
      .join(' ');
    const etiquetaNuevo = [
      conflictoModeloPendientePregunta.marcaMencionada || conflictoModeloPendientePregunta.marca,
      conflictoModeloPendientePregunta.modeloMencionado,
    ]
      .filter(Boolean)
      .join(' ');
    const respuestaConflicto = `Tengo registrado tu **${etiquetaPrev}** en esta conversación, pero veo que mencionas **${etiquetaNuevo}**. ¿Buscas el repuesto para tu **${etiquetaPrev}** o prefieres cambiar de vehículo a **${etiquetaNuevo}**?`;
    return {
      vehiculoDetectado: vehiculo,
      carritoCotizado: carritoActual,
      comunaCliente: sesion.comunaCliente || null,
      modalidadEntrega: sesion.modalidadEntrega || null,
      pedidoActivo: sesion.pedidoActivo || null,
      flujoCompra: estadoFlujoCompra,
      repuestoPendienteContexto: repuestoPendienteConf,
      confirmacionMesaWspPendiente: sesion.confirmacionMesaWspPendiente || null,
      escalamientosAbiertos: sesion.escalamientosAbiertos || [],
      solicitudesWspAbiertas: sesion.solicitudesWspAbiertas || [],
      respuestaTexto: respuestaConflicto,
      trazaCascada: {
        accionTomada: 'confirmacion_conflicto_modelo',
        intencionConversacional: 'CONFLICTO_MODELO_VEHICULO',
        vehiculoDetectado: vehiculo,
        conflictoModelo: conflictoModeloPendientePregunta,
        reglasConocimientoAplicadas: [],
        candidatosInventario: [],
        escalamientoCreado: null,
        solicitudWspCreada: null,
      },
    };
  }

  // Si pasaron más de 6 horas (360 min) de inactividad y el cliente ahora pide buscar un repuesto nuevo,
  // no mezclar ni arrastrar el carrito de días anteriores: iniciar el carrito limpio para la cotización de hoy.
  const minutosInactivoActual = calcularMinutosInactividadSesion(sesion);
  const permitirOverridesPrueba = process.env.ALLOW_TEST_OVERRIDES === '1';
  const ahoraMsEfectivo =
    permitirOverridesPrueba && sesion?.ahoraReferenciaIso
      ? new Date(sesion.ahoraReferenciaIso).getTime()
      : Date.now();
  const ultimaSyncEfectiva =
    permitirOverridesPrueba && sesion?.ultimaSincronizacionCatalogoOverride !== undefined
      ? sesion.ultimaSincronizacionCatalogoOverride
      : undefined;
  const ultimaIngestaOrigenEfectiva =
    permitirOverridesPrueba && sesion?.ultimaIngestaOrigenAilooOverride !== undefined
      ? sesion.ultimaIngestaOrigenAilooOverride
      : undefined;
  const forzarRecargaNodoTest = Boolean(
    permitirOverridesPrueba && sesion?.forzarRecargaCacheNodo
  );

  // ─── PASO 1.B: MOTOR DE INTENCIÓN CONTEXTUAL AGENTE 1 (REGLAS + GEMINI 2.5 FLASH) ───
  const analisisNegacionTurno = extraerNegacionesYCorreccionesAgente1(textoCombinado, carritoActual);
  const infoRepuestoActual = extraerRepuestoYCategoria(
    analisisNegacionTurno.textoSinNegaciones,
    vehiculo
  );
  const ahoraReferenciaMs = permitirOverridesPrueba
    ? Number(sesion.ahoraReferenciaMs) ||
      (sesion.ahoraReferenciaIso ? Date.parse(sesion.ahoraReferenciaIso) : 0) ||
      Date.now()
    : Date.now();
  let repuestoPendienteSesionEfectivo =
    minutosInactivoActual <= 30 ? sesion.repuestoPendienteContexto || null : null;
  if (
    !repuestoPendienteSesionEfectivo?.resumenRepuesto &&
    minutosInactivoActual <= 30 &&
    carritoActual.length === 0 &&
    Array.isArray(sesion?.mensajes) &&
    sesion.mensajes.length > 0
  ) {
    for (let idxMsg = sesion.mensajes.length - 1; idxMsg >= 0; idxMsg--) {
      const mAnt = sesion.mensajes[idxMsg];
      if (!mAnt) continue;
      // Si hubo una cotización confirmada en carrito entre ese mensaje y el turno actual (sin ser conflicto de modelo), detener búsqueda
      if (
        !resolvioConflictoAFavorNuevo &&
        !resolvioConflictoAFavorPrevio &&
        (mAnt.autor === 'agente_ia' || mAnt.rol === 'agente') &&
        Array.isArray(mAnt.trazaCascada?.candidatosInventario) &&
        mAnt.trazaCascada.candidatosInventario.length > 0 &&
        Number(mAnt.trazaCascada?.totalCarritoConIva ?? 1) > 0
      ) {
        break;
      }
      if (mAnt.autor !== 'cliente' || !mAnt.texto || /^\[Foto\b/i.test(String(mAnt.texto).trim())) {
        continue;
      }
      const tsMsg = Date.parse(mAnt.creadoEn || '') || 0;
      if (tsMsg > 0 && ahoraReferenciaMs - tsMsg > 30 * 60 * 1000) {
        break;
      }
      const infoAnt = extraerRepuestoYCategoria(String(mAnt.texto || ''), vehiculo);
      if (
        infoAnt.tokensRepuesto.length > 0 &&
        contieneRepuestoRealOCodigo(String(mAnt.texto || ''), infoAnt.tokensRepuesto)
      ) {
        repuestoPendienteSesionEfectivo = {
          tokensRepuesto: infoAnt.tokensRepuesto,
          resumenRepuesto: infoAnt.resumenRepuesto,
          textoOriginal: String(mAnt.texto || ''),
        };
        break;
      }
    }
  }

  const clasificacion = clasificarIntencionConversacional({
    textoBruto: analisisNegacionTurno.textoSinNegaciones,
    vehiculoMensajeActual: vehiculoExplicitoEnTurno,
    vehiculoContextoSesion: sesion.vehiculoContexto || null,
    tokensRepuesto: infoRepuestoActual.tokensRepuesto,
    resumenRepuesto: infoRepuestoActual.resumenRepuesto,
    tieneFoto: Boolean(fotoUrl),
    sesion: {
      ...sesion,
      carritoCotizado: carritoActual,
      repuestoPendienteContexto: repuestoPendienteSesionEfectivo,
    },
  });

  if (
    (resolvioConflictoAFavorNuevo || resolvioConflictoAFavorPrevio) &&
    repuestoPendienteSesionEfectivo?.resumenRepuesto
  ) {
    clasificacion.tipo = 'BUSQUEDA_CATALOGO';
    clasificacion.usarRepuestoPendiente = true;
    clasificacion.repuestoCombinado = repuestoPendienteSesionEfectivo;
  }
  let nluGeminiCrudo = null;
  let geminiDisponibleTurno = false;
  const modoNluGemini = obtenerModoGeminiComponente('GEMINI_NLU_MODO');
  // para asegurar que entendió toda la frase (exclusiones, intención real y comuna si la mencionó).
  if (
    modoNluGemini !== 'off' &&
    modoForzado === 'auto' &&
    String(textoBruto || '').trim().split(/\s+/).length >= 3 &&
    (analisisNegacionTurno.esFraseCorrectiva ||
      clasificacion.tipo === 'PREGUNTA_SOBRE_PRODUCTO_COTIZADO' ||
      clasificacion.tipo === 'SALUDO_O_CONVERSACION_INICIAL' ||
      infoRepuestoActual.tokensRepuesto.length === 0)
  ) {
    const nluGemini = await entenderTurnoClienteConGeminiAgente1({
      textoCliente: textoBruto,
      sesion: { ...sesion, carritoCotizado: carritoActual },
      vehiculoActual: vehiculo,
    });
    nluGeminiCrudo = nluGemini || null;
    if (nluGemini) {
      geminiDisponibleTurno = true;
    }
    if (nluGemini && modoNluGemini === 'on') {
      if (Array.isArray(nluGemini.repuestoBuscado?.palabrasExcluidas)) {
        for (const ex of nluGemini.repuestoBuscado.palabrasExcluidas) {
          const exUp = String(ex || '').trim().toUpperCase();
          if (exUp.length >= 3 && !analisisNegacionTurno.palabrasExcluidas.includes(exUp)) {
            analisisNegacionTurno.palabrasExcluidas.push(exUp);
          }
        }
      }
      if (
        nluGemini.comunaDetectada &&
        typeof nluGemini.comunaDetectada === 'string' &&
        nluGemini.comunaDetectada !== 'null' &&
        !sesion.comunaCliente
      ) {
        const cotCom = cotizarDespachoAnticipado({ direccionOComuna: nluGemini.comunaDetectada });
        if (cotCom?.comunaDetectada) {
          sesion.comunaCliente = cotCom.comunaDetectada;
        }
      }
      if (
        nluGemini.intencion &&
        [
          'CONSULTA_SUCURSAL',
          'CONSULTA_RETIRO_DESPACHO',
          'CONSULTA_HORARIO',
          'CONSULTA_GARANTIAS',
          'ATENCION_HUMANA',
          'ESTADO_PEDIDO',
        ].includes(nluGemini.intencion) &&
        !nluGemini.repuestoBuscado?.tieneRepuesto
      ) {
        clasificacion.tipo = nluGemini.intencion;
      }
    }
  }

  if (analisisNegacionTurno.palabrasExcluidas.length > 0 && carritoActual.length > 0) {
    // Limpiar del carrito cualquier producto rechazado por el cliente (ej. "no los metales" o "pero busco el alternador")
    carritoActual = carritoActual.filter((it) => {
      const nomUpper = String(it.nombre || '')
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      return !analisisNegacionTurno.palabrasExcluidas.some((ex) =>
        new RegExp(`\\b${ex}S?\\b`).test(nomUpper)
      );
    });
  }

  // Si el cliente tiene un producto cotizado en pantalla y plantea una discrepancia o duda física específica
  // que requiere verificar la pieza en bodega/mostrador (ej. "revisa que es de 3 pernos", "la que te mande es de 4 pernos", "si quiero confirmar que sea la misma pieza que necesito"),
  // pasarlo al motor de escalamiento experto (Paso 4 -> Rama B) sobre el producto cotizado.
  const itemCotizadoEnPantalla = carritoActual[carritoActual.length - 1] || null;
  const dudaSobreProductoCotizado = itemCotizadoEnPantalla
    ? detectarDudaTecnicaEscalamiento(textoBruto, Boolean(fotoUrl), itemCotizadoEnPantalla)
    : { requiereValidacionExperta: false };
  const esDudaFisicaEscalableSobreCotizado =
    clasificacion.tipo === 'PREGUNTA_SOBRE_PRODUCTO_COTIZADO' &&
    Boolean(itemCotizadoEnPantalla) &&
    dudaSobreProductoCotizado.requiereValidacionExperta &&
    (!/\b(LE\s+SIRVE|LE\s+HACE|CALZA|COMPATIBLE)\b/i.test(textoBruto) ||
      /\b(CONFIRMAR|MISMA\s+PIEZA|MISMO\s+REPUESTO|IGUAL|PERNOS?|PINES?|ESTRIAS?|DIENTES?|MM|MUESTRA|BODEGA|FOTO)\b/i.test(
        textoBruto
      ));

  if (esDudaFisicaEscalableSobreCotizado) {
    clasificacion.tipo = 'BUSQUEDA_CATALOGO';
    clasificacion.forzarEscalamientoSobreCotizado = true;
  }

  if (
    clasificacion.tipo === 'BUSQUEDA_CATALOGO' &&
    !clasificacion.forzarEscalamientoSobreCotizado &&
    minutosInactivoActual >= 360
  ) {
    carritoActual = [];
  }

  const sufijoCompraPausada = '';

  // Si mientras tanto el mostrador de Soluparts o un proveedor WSP ya respondió un escalamiento abierto de la sesión
  // y el cliente escribe cualquier mensaje de retoma/pregunta ("Hola?", "si quiero confirmar..."), entregar de inmediato la respuesta experta.
  if (respuestasVivas.length > 0 && clasificacion.tipo !== 'BUSQUEDA_CATALOGO' && modoForzado === 'auto') {
    const detalleRespuestas = respuestasVivas.map((r) => {
      const nomLimpio = formatearNombreProductoParaVehiculoCliente(r.repuesto);
      return `• **${nomLimpio}** (\`${r.skuPublicoFrp}\`) — **$${r.precioVentaConIva.toLocaleString(
        'es-CL'
      )} IVA inc.**\n  💬 **Respuesta de Mostrador / Bodega:** ${r.explicacion}`;
    });
    return {
      vehiculoDetectado: vehiculo,
      carritoCotizado: carritoActual,
      comunaCliente: sesion.comunaCliente || null,
      modalidadEntrega: sesion.modalidadEntrega || null,
      pedidoActivo: sesion.pedidoActivo || null,
      escalamientosAbiertos: [],
      solicitudesWspAbiertas: [],
      respuestaTexto:
        `🔔 **¡Ya nos respondieron desde mostrador / bodega sobre tu consulta técnica!**\n\n` +
        `${detalleRespuestas.join('\n\n')}\n\n` +
        `Cuéntame si con esa confirmación te sirve la pieza o si necesitas que busquemos la otra variante para tu vehículo.`,
      trazaCascada: {
        accionTomada: 'respuesta_proveedor_en_vivo',
        intencionConversacional: clasificacion.tipo,
        vehiculoDetectado: vehiculo,
        reglasConocimientoAplicadas: [],
        candidatosInventario: carritoActual,
        escalamientoCreado: null,
        solicitudWspCreada: null,
      },
    };
  }

  if (clasificacion.tipo !== 'BUSQUEDA_CATALOGO' && modoForzado === 'auto') {
    const ctxHora = obtenerContextoHoraChile();
    let hechoBase = '';
    let accionTomadaConv = 'intencion_contextual_agente1';
    let pedidoActualizado = sesion.pedidoActivo || null;
    let repuestoPendienteNuevo = repuestoPendienteSesionEfectivo || null;
    let reiniciarVehiculo = false;

    if (clasificacion.tipo === 'SALUDO_RETOMA_CON_COTIZACION_PREVIA') {
      accionTomadaConv = 'saludo_retoma_conversacion';
      hechoBase = construirRespuestaAgente1Recepcion({
        intencion: 'SALUDO_RETOMA_CON_COTIZACION_PREVIA',
        vehiculo,
        carritoCotizado: carritoActual,
        textoCliente: textoBruto,
        minutosInactivo: clasificacion.minutosInactivo || 0,
      });
    } else if (clasificacion.tipo === 'PREGUNTA_SOBRE_PRODUCTO_COTIZADO') {
      accionTomadaConv = 'respuesta_contextual_producto_cotizado';
      const tsNodo = await obtenerTimestampsNodoSolupartsCacheado({
        forzar: forzarRecargaNodoTest,
        ahoraMs: ahoraMsEfectivo,
      });
      const ultimaSincronizacionCatalogoConv =
        ultimaSyncEfectiva !== undefined ? ultimaSyncEfectiva : tsNodo.ultimaSincronizacionCatalogo;
      const ultimaIngestaOrigenAilooConv =
        ultimaIngestaOrigenEfectiva !== undefined
          ? ultimaIngestaOrigenEfectiva
          : tsNodo.ultimaIngestaOrigenAiloo ?? null;
      const mapTrasladoConv =
        permitirOverridesPrueba && sesion?.mapTrasladoOverride !== undefined
          ? sesion.mapTrasladoOverride
          : tsNodo.mapTrasladoNodo !== undefined
            ? tsNodo.mapTrasladoNodo
            : TABLA_MAP_TRASLADO_OFICIAL;
      hechoBase = construirRespuestaPreguntaSobreProductoCotizado({
        textoCliente: textoBruto,
        carritoCotizado: carritoActual,
        vehiculo,
        consultaCambioAnio: clasificacion.consultaCambioAnio || null,
        lecturaImagenIa: lecturaFotoEfectiva || null,
        vehiculoExtraidoFoto: vehiculoFotoEfectivo || null,
        ultimaIngestaOrigenAiloo: ultimaIngestaOrigenAilooConv,
        ultimaSincronizacionCatalogo: ultimaSincronizacionCatalogoConv,
        ahoraMs: ahoraMsEfectivo,
        mapTraslado: mapTrasladoConv,
      });
    } else if (clasificacion.tipo === 'PIDIO_ENVIO_SIN_COMUNA') {
      accionTomadaConv = 'solicitud_comuna_para_envio';
      hechoBase = construirRespuestaAgente1Recepcion({
        intencion: 'PIDIO_ENVIO_SIN_COMUNA',
        vehiculo,
        carritoCotizado: carritoActual,
        textoCliente: textoBruto,
      });
    } else if (clasificacion.tipo === 'MODIFICAR_DIRECCION_ENVIO') {
      accionTomadaConv = 'postventa_modificar_direccion';
      hechoBase = construirRespuestaAgente1Recepcion({
        intencion: 'MODIFICAR_DIRECCION_ENVIO',
        vehiculo,
        carritoCotizado: carritoActual,
        textoCliente: textoBruto,
      });
    } else if (clasificacion.tipo === 'CANCELAR_PEDIDO') {
      accionTomadaConv = 'cancelacion_pedido';
      const teniaCotizacionActiva = carritoActual.length > 0 || Boolean(repuestoPendienteNuevo);
      const ultCotizado = carritoActual[carritoActual.length - 1];
      const nomDescartado = ultCotizado
        ? formatearNombreProductoParaVehiculoCliente(ultCotizado.nombre)
        : '';
      const vehTxtCancel = [vehiculo?.marca, vehiculo?.modelo, vehiculo?.anio]
        .filter((x) => x && x !== 'MULTIMARCA')
        .join(' ');

      // Limpiar la cotización / carrito activo para que si el cliente vuelve a hablar o saludar no le repita el repuesto descartado
      carritoActual = [];
      repuestoPendienteNuevo = null;
      if (clasificacion.reiniciarVehiculoTambien) {
        reiniciarVehiculo = true;
        vehiculo = null;
      }

      if (pedidoActualizado && pedidoActualizado.estadoPago === 'pendiente_simulacion') {
        pedidoActualizado = {
          ...pedidoActualizado,
          estadoPago: 'cancelado',
          estadoLogistico: 'cancelado_por_cliente',
          updatedAt: new Date().toISOString(),
        };
        if (pedidoActualizado.id) {
          await db
            .collection(COLECCION_PEDIDOS_AGENTE)
            .doc(pedidoActualizado.id)
            .update({
              estadoPago: 'cancelado',
              estadoLogistico: 'cancelado_por_cliente',
              updatedAt: pedidoActualizado.updatedAt,
            })
            .catch(() => null);
        }
        hechoBase = `¡Listo, no te preocupes! Dejé cancelado tu pedido \`${pedidoActualizado.codigoPedido}\` y limpié la cotización. Si necesitas buscar otro repuesto, dime qué pieza buscas y para qué vehículo.`;
      } else if (clasificacion.reiniciarVehiculoTambien) {
        hechoBase =
          '¡Listo! Dejé limpia la conversación para comenzar una **nueva cotización** desde cero. 🚗 Cuéntame **qué repuesto necesitas** y la **patente** del vehículo (o marca, modelo y año) para revisarlo al tiro.';
      } else if (teniaCotizacionActiva) {
        hechoBase = `¡Comprendido, no te preocupes! Dejé descartada la cotización${
          nomDescartado ? ` del **${nomDescartado}**` : ''
        }${vehTxtCancel ? ` para tu **${vehTxtCancel}**` : ''}. Si quieres cotizar otro repuesto (para este mismo auto u otro), dime cuál necesitas y lo vemos al tiro.`;
      } else {
        hechoBase =
          '¡Todo limpio! Cuéntame qué repuesto estás buscando y para qué vehículo (patente o marca, modelo y año) para ayudarte.';
      }
    } else if (clasificacion.tipo === 'ESTADO_PEDIDO') {
      accionTomadaConv = 'consulta_estado_pedido';
      // Buscar si el webhook de WooCommerce ya dejó registrada una Orden # en los mensajes de la sesión (ej. Orden #26903)
      const textoHistorialOrden = [...(sesion.mensajes || [])]
        .reverse()
        .map((m) => String(m.texto || ''))
        .find((txt) => /Orden\s+\*\*#(\d+)\*\*/i.test(txt) || /Orden\s+#(\d+)/i.test(txt));
      const matchOrdenWoo = textoHistorialOrden
        ? textoHistorialOrden.match(/Orden\s+\*\*#(\d+)\*\*/i) ||
          textoHistorialOrden.match(/Orden\s+#(\d+)/i)
        : null;

      if (matchOrdenWoo) {
        const numOrdenWoo = matchOrdenWoo[1];
        carritoActual = [];
        repuestoPendienteNuevo = null;
        hechoBase =
          `🎉 **¡Muchas gracias por tu compra!** Confirmado: ya tenemos registrada y pagada tu **Orden #${numOrdenWoo}** en **facilrepuestos.cl**.\n` +
          `Nuestro equipo ya está preparando tu pedido y te avisaremos por este mismo WhatsApp apenas salga a despacho o esté listo para retiro.`;
      } else if (pedidoActualizado) {
        carritoActual = [];
        hechoBase =
          `🎉 **¡Muchas gracias por tu compra!** Tu pedido \`${pedidoActualizado.codigoPedido}\` por **$${Number(
            pedidoActualizado.totalConIva || 0
          ).toLocaleString('es-CL')} IVA inc.** está registrado (${
            pedidoActualizado.modalidadEntrega === 'retiro_bodega'
              ? 'Retiro previa coordinación en Enrique Olivares 224, La Florida'
              : `Despacho a ${pedidoActualizado.comunaEntrega || 'domicilio'}`
          }). Apenas el transporte genere la orden de seguimiento te enviaremos la actualización por este mismo WhatsApp.`;
      } else {
        hechoBase =
          `🎉 **¡Muchas gracias por tu compra en facilrepuestos.cl!** Ya notifiqué a nuestro equipo de despacho para que revise tu orden y te confirme la preparación / seguimiento por este mismo WhatsApp.\n` +
          `Si quieres que la vincule al tiro, déjame escrito aquí tu **número de pedido web o tu RUT**.`;
      }
    } else if (clasificacion.tipo === 'ATENCION_HUMANA') {
      accionTomadaConv = 'derivacion_ejecutivo_humano';
      hechoBase = ctxHora.abierto
        ? '👨‍💼 Ya dejé aviso prioritario a un asistente humano de FácilRepuestos para que tome tu conversación ahora mismo por este WhatsApp. Cuéntame en un mensaje qué necesitas resolver para que te responda directo.'
        : '👨‍💼 Dejé tu conversación marcada como prioritaria para que un ejecutivo humano de FácilRepuestos te responda a primera hora (atendemos Lunes a Jueves 9:30 a 18:00, Viernes 9:30 a 17:00 y Sábado 9:30 a 14:00). Déjame escrito tu requerimiento aquí mismo.';
    } else if (clasificacion.tipo === 'CONSULTA_GARANTIAS') {
      accionTomadaConv = 'consulta_garantias';
      hechoBase =
        'Todos nuestros repuestos nuevos cuentan con **3 meses de garantía legal** presentando tu boleta o factura (y cambio directo en caso de no calzar, sin uso y en su empaque original).';
    } else if (clasificacion.tipo === 'CONSULTA_HORARIO') {
      accionTomadaConv = 'consulta_horario';
      hechoBase =
        `Nuestro horario en **Enrique Olivares 224, La Florida** es: **Lunes a Jueves** 9:30 a 18:00 hrs, **Viernes** 9:30 a 17:00 hrs y **Sábado** 9:30 a 14:00 hrs.`;
    } else if (clasificacion.tipo === 'CONSULTA_RETIRO_DESPACHO') {
      accionTomadaConv = 'consulta_retiro_despacho';
      const itemsBateriaCons = carritoActual.filter((it) => esItemBateriaAutomotriz(it));
      const itemsNoBateriaCons = carritoActual.filter((it) => !esItemBateriaAutomotriz(it));
      const mapTrasladoCons =
        permitirOverridesPrueba && sesion?.mapTrasladoOverride !== undefined
          ? sesion.mapTrasladoOverride
          : cacheCatalogoAgente.mapTrasladoNodo !== undefined
            ? cacheCatalogoAgente.mapTrasladoNodo
            : TABLA_MAP_TRASLADO_OFICIAL;
      const prom = calcularPromesaRetiroYDespacho({
        itemsCarrito: carritoActual,
        mapTraslado: mapTrasladoCons,
      });
      if (itemsBateriaCons.length > 0 && itemsNoBateriaCons.length === 0) {
        const ultBat = itemsBateriaCons[itemsBateriaCons.length - 1];
        hechoBase =
          `📍 **Solo Retiro en La Florida (Baterías):** Por normativa de transporte, las **baterías se entregan exclusivamente con retiro en nuestra sucursal de Enrique Olivares 224, La Florida** y nunca por despacho.\n` +
          `• **Horario de retiro:** ${prom.textoRetiroCarrito}.\n` +
          (ultBat?.urlProductoWoo ? `👉 Reservar para retiro aquí: ${ultBat.urlProductoWoo}` : '');
      } else {
        const notaBatAparte =
          itemsBateriaCons.length > 0
            ? `\n⚠️ **Nota sobre la batería:** La **batería** tiene **solo retiro en Enrique Olivares 224, La Florida** (nunca despacho); el resto de tus productos se despacha en un **pedido aparte**.`
            : '';
        const preguntaSiIncluyeEnvio =
          /\b(INCLUIDO|INCLUYE|CON\s+ENV[IÍ]O|ENV[IÍ]O\s+APARTE|ENV[IÍ]O\s+GRATIS)\b/i.test(
            textoBruto
          ) && /\b(ENV[IÍ]O|DESPACHO)\b/i.test(textoBruto);
        const preguntaPorEnvio = /\b(ENV[IÍ]O|ENVIAN|DESPACHO|DESPACHAN|DELIVERY|LLEGA|LLEGAR)\b/i.test(
          textoBruto
        );
        const baseItemsEnvio = itemsNoBateriaCons.length > 0 ? itemsNoBateriaCons : carritoActual;
        if (preguntaSiIncluyeEnvio) {
          const ultItemEnv = baseItemsEnvio[baseItemsEnvio.length - 1];
          const totalRepuestosIva = baseItemsEnvio.reduce(
            (acc, it) => acc + Number(it.precioVentaConIva || 0),
            0
          );
          if (sesion.comunaCliente && baseItemsEnvio.length > 0) {
            const cotRef = cotizarDespachoAnticipado({
              direccionOComuna: sesion.comunaCliente,
              itemsCarrito: baseItemsEnvio,
              nodosActivos: nodosDespachoActivos,
              modalidad: 'Despacho a domicilio',
              mapTraslado: mapTrasladoCons,
            });
            const costoEnv = Number(cotRef.costoDespachoConIva || 0);
            hechoBase =
              `El valor cotizado (**$${totalRepuestosIva.toLocaleString('es-CL')} IVA inc.**) corresponde solo al repuesto; **el envío se calcula aparte** según la comuna o región.\n` +
              `• **Envío a ${sesion.comunaCliente}:** **$${costoEnv.toLocaleString('es-CL')} IVA inc.** (${cotRef.tiempoEstimado || '24 a 48 hrs'}) → **Total con envío:** **$${(totalRepuestosIva + costoEnv).toLocaleString('es-CL')} IVA inc.**\n` +
              `• **Retiro en tienda (Enrique Olivares 224, La Florida):** **$0 costo de envío** (${prom.textoRetiroCarrito}).${notaBatAparte}\n` +
              (ultItemEnv?.urlProductoWoo ? `👉 Comprar directo aquí: ${ultItemEnv.urlProductoWoo}` : '');
          } else {
            const esTrasladoCentroOMixtoCons =
              prom.tipoOrigenConsolidado === 'bodega_centro_traslado' ||
              prom.tipoOrigenConsolidado === 'mixto_santiago_y_traslado';
            const sufijoPlazoRm = esTrasladoCentroOMixtoCons
              ? `(${prom.promesaDespachoSantiagoCorta})`
              : '(24 a 48 hrs hábiles)';
            const sufijoPlazoCentro = esTrasladoCentroOMixtoCons
              ? `(${prom.promesaDespachoSantiagoCorta})`
              : '(1 a 2 días hábiles)';
            const sufijoPlazoSurNorte = esTrasladoCentroOMixtoCons
              ? `(${prom.promesaDespachoSantiagoCorta})`
              : '(2 a 4 días hábiles)';
            hechoBase =
              `El valor cotizado${totalRepuestosIva > 0 ? ` (**$${totalRepuestosIva.toLocaleString('es-CL')} IVA inc.**)` : ''} corresponde solo al repuesto; **el envío no va incluido** y se calcula aparte según tu comuna o ciudad (o tiene **$0 costo** si eliges retiro en nuestra tienda de **Enrique Olivares 224, La Florida**: ${prom.textoRetiroCarrito}):${notaBatAparte}\n` +
              `• **Santiago (RM):** valor referencial **$3.990 a $6.990 IVA inc.** ${sufijoPlazoRm}\n` +
              `• **Zona Centro (V, VI, VII, IV Región):** valor referencial **~$4.990 a $7.990 IVA inc.** ${sufijoPlazoCentro}\n` +
              `• **Zona Sur y Norte:** valor referencial **~$5.990 a $10.490 IVA inc.** ${sufijoPlazoSurNorte}\n\n` +
              `¿A qué **comuna o ciudad** necesitas el despacho para darte el valor referencial exacto de tu envío ahora mismo?`;
          }
        } else if (preguntaPorEnvio) {
          if (sesion.comunaCliente && baseItemsEnvio.length > 0) {
            const cotRef = cotizarDespachoAnticipado({
              direccionOComuna: sesion.comunaCliente,
              itemsCarrito: baseItemsEnvio,
              nodosActivos: nodosDespachoActivos,
              modalidad: 'Despacho a domicilio',
              mapTraslado: mapTrasladoCons,
            });
            const costoEnv = Number(cotRef.costoDespachoConIva || 0);
            const rangoTxt = cotRef.rangoReferencialTexto
              ? ` (rango referencial **${cotRef.rangoReferencialTexto}**)`
              : '';
            const totalRepuestosIva = baseItemsEnvio.reduce(
              (acc, it) => acc + Number(it.precioVentaConIva || 0),
              0
            );
            const ultItemEnv = baseItemsEnvio[baseItemsEnvio.length - 1];
            hechoBase =
              `🚚 **Valor referencial de envío a ${sesion.comunaCliente}:** **~$${costoEnv.toLocaleString('es-CL')} IVA inc.**${rangoTxt} (${cotRef.tiempoEstimado || '24 a 48 hrs'}).\n` +
              `• **Repuesto:** $${totalRepuestosIva.toLocaleString('es-CL')} IVA inc. → **Total estimado referencial con envío:** **~$${(totalRepuestosIva + costoEnv).toLocaleString('es-CL')} IVA inc.**${notaBatAparte}\n` +
              (ultItemEnv?.urlProductoWoo
                ? `👉 Puedes comprarlo directo aquí: ${ultItemEnv.urlProductoWoo}`
                : '');
          } else {
            const cotRmRef = cotizarDespachoAnticipado({
              direccionOComuna: 'Santiago Centro (RM)',
              itemsCarrito: baseItemsEnvio,
              nodosActivos: nodosDespachoActivos,
              modalidad: 'Despacho a domicilio',
              mapTraslado: mapTrasladoCons,
            });
            const cotCentroRef = cotizarDespachoAnticipado({
              direccionOComuna: 'Valparaíso (V Región)',
              itemsCarrito: baseItemsEnvio,
              nodosActivos: nodosDespachoActivos,
              modalidad: 'Despacho a domicilio',
              mapTraslado: mapTrasladoCons,
            });
            const cotRegRef = cotizarDespachoAnticipado({
              direccionOComuna: 'Concepción (VIII Región)',
              itemsCarrito: baseItemsEnvio,
              nodosActivos: nodosDespachoActivos,
              modalidad: 'Despacho a domicilio',
              mapTraslado: mapTrasladoCons,
            });
            const esTrasladoCentroOMixtoEnv =
              prom.tipoOrigenConsolidado === 'bodega_centro_traslado' ||
              prom.tipoOrigenConsolidado === 'mixto_santiago_y_traslado';
            const plazoRmTxt = esTrasladoCentroOMixtoEnv
              ? prom.promesaDespachoSantiagoCorta
              : '24 a 48 hrs hábiles';
            const plazoCentroTxt = esTrasladoCentroOMixtoEnv
              ? prom.promesaDespachoSantiagoCorta
              : '1 a 2 días hábiles vía Starken / Blue Express';
            const plazoRegTxt = esTrasladoCentroOMixtoEnv
              ? prom.promesaDespachoSantiagoCorta
              : '2 a 4 días hábiles';
            hechoBase =
              `🚚 **Tiempos y valores referenciales de envío / despacho:**\n` +
              `• **Santiago (RM):** **~$${Number(cotRmRef.costoDespachoConIva || 3990).toLocaleString('es-CL')} IVA inc.** (rango referencial **${cotRmRef.rangoReferencialTexto || '$3.990 a $5.990 IVA inc.'}** · ${plazoRmTxt}).\n` +
              `• **Zona Centro (V, VI, VII y IV Región — ej. Viña del Mar, Valparaíso, Curicó, Talca, Coquimbo):** **~$${Number(cotCentroRef.costoDespachoConIva || 4990).toLocaleString('es-CL')} IVA inc.** (rango referencial **${cotCentroRef.rangoReferencialTexto || '$4.990 a $7.990 IVA inc.'}** · ${plazoCentroTxt}).\n` +
              `• **Zona Sur y Norte (Concepción, Temuco, Pto. Montt, Antofagasta, Iquique):** **~$${Number(cotRegRef.costoDespachoConIva || 5990).toLocaleString('es-CL')} IVA inc.** (rango referencial **${cotRegRef.rangoReferencialTexto || '$5.990 a $10.490 IVA inc.'}** · ${plazoRegTxt}).\n` +
              (carritoActual.length > 0
                ? `• **Retiro sin costo en La Florida (Enrique Olivares 224):** ${prom.textoRetiroCarrito}.${notaBatAparte}\n\n`
                : '\n') +
              `¿A qué **comuna o ciudad** necesitas el envío para calcularte el valor referencial de tu comuna ahora mismo?`;
          }
        } else {
          hechoBase =
            carritoActual.length > 0
              ? `📍 **Para el repuesto de tu cotización:** ${prom.textoRetiroCarrito}${notaBatAparte}\n¿Prefieres retirarlo en nuestra tienda de La Florida o que te calculemos el envío a tu comuna/ciudad?`
              : `${prom.resumenReglasCliente}`;
        }
      }
    } else if (clasificacion.tipo === 'CONSULTA_SUCURSAL') {
      accionTomadaConv = 'consulta_sucursal';
      const mapTrasladoSuc =
        permitirOverridesPrueba && sesion?.mapTrasladoOverride !== undefined
          ? sesion.mapTrasladoOverride
          : cacheCatalogoAgente.mapTrasladoNodo !== undefined
            ? cacheCatalogoAgente.mapTrasladoNodo
            : TABLA_MAP_TRASLADO_OFICIAL;
      const promSuc = calcularPromesaRetiroYDespacho({
        itemsCarrito: carritoActual,
        mapTraslado: mapTrasladoSuc,
      });
      const ultItemSuc = carritoActual[carritoActual.length - 1];
      const nomItemSuc = ultItemSuc
        ? formatearNombreProductoParaVehiculoCliente(ultItemSuc.nombre)
        : '';
      const mencionaDrMotors = /\bDR\.?\s*MOTORS?\b/i.test(textoBruto);
      const preguntaPagoOnlineVsTienda =
        /\b(PAGAR\s+ON\s*LINE|PAGAR\s+ONLINE|PAGAR\s+EN\s+(?:LA\s+)?(?:TIENDA|SUCURSAL|LOCAL|MESON)|PAGAR\s+(?:ALL[AÁ]|AYA|ACA|PRESENCIAL|AL\s+RETIRAR)|CANCELAR\s+(?:ALL[AÁ]|AYA|ACA|EN\s+TIENDA|EN\s+EL\s+LOCAL|PRESENCIAL|AL\s+RETIRAR)|RETIRAR\s+PRESENCIAL|RETIRAR\s+ENSEGUIDA)\b/i.test(
          textoBruto
        );
      const prefijoDrMotors = mencionaDrMotors
        ? `¡Sí! Nuestro punto de retiro está ubicado en **Enrique Olivares 224, La Florida** (en la misma ubicación de **Dr. Motors**). 📍\n`
        : '';
      const aclaracionPagoPreviaCoordinacion = preguntaPagoOnlineVsTienda
        ? `Sí, **la compra y el pago se realizan primero online en nuestra web** y luego retiras en nuestro punto de entrega de **Enrique Olivares 224, La Florida** (no realizamos cobro ni entrega inmediata en mesón sin compra previa, ya que al confirmar tu compra trasladamos el repuesto desde nuestras bodegas en Santiago para dejártelo listo a tu nombre). 📦\n`
        : `${prefijoDrMotors}En **facilrepuestos.cl** operamos conectados con **múltiples bodegas en Santiago**, por lo que **todo repuesto se entrega con previa compra online y coordinación** en nuestro punto de retiro (**Enrique Olivares 224, La Florida**) o vía despacho a domicilio (así dejamos tu pieza trasladada y reservada a tu nombre antes de que vayas). 📦\n`;
      hechoBase =
        carritoActual.length > 0
          ? `${aclaracionPagoPreviaCoordinacion}` +
            `• **Horario estimado de retiro (Enrique Olivares 224, La Florida):** ${promSuc.textoRetiroCarrito}.\n` +
            `👉 Para reservar tu unidad y coordinar el retiro o despacho de tu **${nomItemSuc || 'repuesto'}** (\`${ultItemSuc?.skuPublicoFrp || ''}\`), realiza la compra directo aquí: ${ultItemSuc?.urlProductoWoo || 'https://facilrepuestos.cl'}`
          : `${aclaracionPagoPreviaCoordinacion}`;
    } else if (clasificacion.tipo === 'SOLO_VEHICULO_SIN_REPUESTO') {
      accionTomadaConv = 'vehiculo_identificado_esperando_repuesto';
      hechoBase = construirRespuestaAgente1Recepcion({
        intencion: 'SOLO_VEHICULO_SIN_REPUESTO',
        vehiculo,
        repuestoDetectado: repuestoPendienteNuevo,
        carritoCotizado: carritoActual,
        textoCliente: textoBruto,
        lecturaImagenIa: lecturaFotoEfectiva,
      });
    } else if (clasificacion.tipo === 'SOLO_REPUESTO_SIN_VEHICULO') {
      accionTomadaConv = 'repuesto_identificado_esperando_vehiculo';
      repuestoPendienteNuevo = clasificacion.repuestoDetectado || {
        tokensRepuesto: infoRepuestoActual.tokensRepuesto,
        resumenRepuesto: infoRepuestoActual.resumenRepuesto,
        textoOriginal: textoBruto,
      };
      hechoBase = construirRespuestaAgente1Recepcion({
        intencion: 'SOLO_REPUESTO_SIN_VEHICULO',
        vehiculo,
        repuestoDetectado: repuestoPendienteNuevo,
        carritoCotizado: carritoActual,
        textoCliente: textoBruto,
        lecturaImagenIa: lecturaFotoEfectiva,
      });
    } else if (clasificacion.tipo === 'FOTO_SIN_REPUESTO_IDENTIFICADO') {
      accionTomadaConv = 'foto_recibida_esperando_confirmacion_pieza';
      hechoBase = construirRespuestaAgente1Recepcion({
        intencion: 'FOTO_SIN_REPUESTO_IDENTIFICADO',
        vehiculo,
        repuestoDetectado: repuestoPendienteNuevo,
        carritoCotizado: carritoActual,
        textoCliente: textoBruto,
        lecturaImagenIa: lecturaFotoEfectiva,
      });
    } else {
      accionTomadaConv = 'saludo_conversacional';
      hechoBase = construirRespuestaAgente1Recepcion({
        intencion: 'SALUDO_O_CONVERSACION_INICIAL',
        vehiculo,
        repuestoDetectado: repuestoPendienteNuevo,
        carritoCotizado: carritoActual,
        textoCliente: textoBruto,
      });
    }

    // Registrar en CRM WhatsApp incluso si solo dio vehículo o repuesto parcial
    await registrarLeadCrmWhatsapp({
      sesion,
      vehiculo,
      subConsultas: repuestoPendienteNuevo ? [repuestoPendienteNuevo] : [],
    });

    const fichaCarritoActiva = carritoActual
      .map(
        (c) =>
          `• SKU: ${c.skuPublicoFrp} | Nombre completo: ${c.nombre} | Precio IVA inc.: $${Number(
            c.precioVentaConIva || 0
          ).toLocaleString('es-CL')} | Stock disponible: ${c.stock || 1} | Años: ${c.anioDesde || 'todos'}-${
            c.anioHasta || 'todos'
          } | Link compra: ${c.urlProductoWoo}`
      )
      .join('\n');

    const respuestaNatural = (await redactarRespuestaConGeminiLuna({
      textoCliente: textoBruto,
      historialMensajes: sesion.mensajes || [],
      contextoSituacion: `INTENCIÓN DETECTADA: ${clasificacion.tipo}\nVEHÍCULO DEL CLIENTE: ${
        vehiculo ? `${vehiculo.marca || ''} ${vehiculo.modelo || ''} ${vehiculo.anio || ''}`.trim() : 'No especificado'
      }\nPRODUCTOS ACTIVOS COTIZADOS EN PANTALLA:\n${
        fichaCarritoActiva || 'Ninguno'
      }\nRESPUESTA BASE OBLIGATORIA A TRANSMITIR:\n${hechoBase}`,
      skusPermitidos: carritoActual.map((c) => c.skuPublicoFrp),
      respuestaFallback: hechoBase,
      intencion: clasificacion.tipo,
    })).replace(/f[áa]cilrepuestos\.cl/gi, 'facilrepuestos.cl');

    const pideFotoEnMensaje = /\b(FOTO|FOTOS|IMAGEN|IMAGENES|VERLO|MOSTRAR)\b/i.test(textoBruto);

    return {
      vehiculoDetectado: vehiculo,
      reiniciarVehiculo,
      carritoCotizado: carritoActual,
      variantesPendientesEleccion:
        reiniciarVehiculo || yaSeConservaronVariantes1Turno
          ? null
          : variantesPendientesActivas || null,
      variantesPendientesConservar1TurnoConsumido:
        !reiniciarVehiculo &&
        !yaSeConservaronVariantes1Turno &&
        Boolean(variantesPendientesActivas),
      comunaCliente: reiniciarVehiculo ? null : sesion.comunaCliente || null,
      modalidadEntrega: reiniciarVehiculo ? null : sesion.modalidadEntrega || null,
      pedidoActivo: pedidoActualizado,
      flujoCompra: estadoFlujoCompra,
      repuestoPendienteContexto: repuestoPendienteNuevo,
      confirmacionMesaWspPendiente: reiniciarVehiculo ? null : sesion.confirmacionMesaWspPendiente || null,
      escalamientosAbiertos: sesion.escalamientosAbiertos || [],
      solicitudesWspAbiertas: sesion.solicitudesWspAbiertas || [],
      respuestaTexto: `${respuestaNatural}${sufijoCompraPausada}`,
      trazaCascada: {
        accionTomada: accionTomadaConv,
        intencionConversacional: clasificacion.tipo,
        vehiculoDetectado: vehiculo,
        nluGemini: nluGeminiCrudo,
        geminiDisponible: geminiDisponibleTurno,
        reglasConocimientoAplicadas: [],
        candidatosInventario: pideFotoEnMensaje ? carritoActual : [],
        escalamientoCreado: null,
        solicitudWspCreada: null,
      },
    };
  }

  // Si veníamos de un turno anterior donde el cliente pidió el repuesto y ahora dio el vehículo/patente, combinamos ambos:
  const textoRepuestoPrevio =
    clasificacion.repuestoCombinado?.textoOriginal ||
    clasificacion.repuestoCombinado?.resumenRepuesto ||
    '';
  const textoBusquedaEfectivo =
    clasificacion.forzarEscalamientoSobreCotizado &&
    itemCotizadoEnPantalla &&
    !contieneRepuestoRealOCodigo(textoBruto, infoRepuestoActual.tokensRepuesto)
      ? formatearNombreProductoParaVehiculoCliente(itemCotizadoEnPantalla.nombre)
      : textoRepuestoPrevio
      ? normalizarTextoAutomotriz(`${textoRepuestoPrevio} ${textoCombinado}`)
      : textoCombinado;

  // ─── PASO 2 Y 3: SOPORTE MULTI-ÍTEM (CATÁLOGO UNIFICADO + MEMORIA IA) ──────
  // Carga perezosa: solo los turnos que llegan a búsqueda de catálogo cargan/refrescan los 7.800+ ítems.
  const subConsultas = extraerMultiplesRepuestos(textoBusquedaEfectivo, vehiculo, carritoActual);

  const {
    todasReglas,
    itemsInventario,
    indiceFitmentFrp,
    ultimaSincronizacionCatalogo: ultimaSyncCache,
    ultimaIngestaOrigenAiloo: ultimaOrigenCache,
    mapTrasladoNodo: mapTrasladoNodoCache,
  } = await obtenerCatalogoEInteligenciaCacheada({
    refrescarSoloNodo: forzarRecargaNodoTest,
    ahoraMs: ahoraMsEfectivo,
  });
  const ultimaSincronizacionCatalogo =
    ultimaSyncEfectiva !== undefined ? ultimaSyncEfectiva : ultimaSyncCache;
  const ultimaIngestaOrigenAiloo =
    ultimaIngestaOrigenEfectiva !== undefined
      ? ultimaIngestaOrigenEfectiva
      : ultimaOrigenCache ?? null;
  const mapTrasladoEfectivo =
    permitirOverridesPrueba && sesion?.mapTrasladoOverride !== undefined
      ? sesion.mapTrasladoOverride
      : mapTrasladoNodoCache !== undefined
        ? mapTrasladoNodoCache
        : TABLA_MAP_TRASLADO_OFICIAL;
  const diasHabilesTrasladoCentro =
    calcularDiasHabilesTrasladoBodegaCentro(mapTrasladoEfectivo);
  const puedeUsarStockTrasladoCentro =
    Number.isFinite(diasHabilesTrasladoCentro) && diasHabilesTrasladoCentro > 0;

  const reglasAplicadasGlobal = [];
  const candidatosEncontradosGlobal = [];
  const subConsultasSinStock = [];
  const trazaBusquedaPorSub = [];
  let hayVariantesEmpatadasGlobal = false;
  const baseUrlTienda = obtenerUrlBaseTiendaWoo();

  for (const sub of subConsultas) {
    // 2.A) Buscar en Memoria Técnica Aprendida (`conocimiento_aprendido_ia`)
    const reglasSub = todasReglas
      .map((regla) => {
        let score = 0;
        const rMarca = String(regla.marcaVehiculo || '').toUpperCase();
        const rModelo = String(regla.modeloVehiculo || '').toUpperCase();
        if (vehiculo?.marca && rMarca === vehiculo.marca) score += 4;
        if (vehiculo?.modelo && rModelo && rModelo.includes(vehiculo.modelo)) score += 5;

        const textoRegla = [
          regla.nombreRepuesto,
          regla.explicacionExperta,
          regla.respuestaValidada,
          regla.preguntaResumen,
          regla.skuPublicoFrp,
          Array.isArray(regla.terminosClave)
            ? regla.terminosClave.join(' ')
            : String(regla.terminosClave || ''),
        ]
          .join(' ')
          .toUpperCase();

        for (const tok of sub.tokensRepuesto) {
          if (textoRegla.includes(tok)) score += 3;
        }
        return { regla, score };
      })
      .filter((x) => x.score >= 6)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2);

    for (const r of reglasSub) {
      if (!reglasAplicadasGlobal.some((x) => x.id === r.regla.id)) {
        reglasAplicadasGlobal.push({
          id: r.regla.id,
          skuPublicoFrp: r.regla.skuPublicoFrp || '',
          nombreRepuesto: r.regla.nombreRepuesto || '',
          explicacionExperta: r.regla.explicacionExperta || '',
          proveedorNombre: r.regla.proveedorNombre || '',
          proveedorNombreCliente: 'Bodega FácilRepuestos',
          precioVentaFrp: Number(r.regla.precioVentaFrp || 0),
        });
      }
    }

    // 3.A) Buscar en Catálogo Unificado Multi-Proveedor (`inventario`)
    const skuBuscadoExplicito =
      sub.tokensRepuesto.find((t) => /^FRP-[A-Z]{3}-[A-Z0-9-]+$/i.test(t)) || '';
    const piezasClaveEnSub = Array.from(
      new Set(
        sub.tokensRepuesto
          .map((t) => {
            const sing = normalizarTokenPiezaSingular(t);
            if (PIEZAS_CLAVE_NOMBRE.includes(t)) return t === 'MASA' ? 'MAZA' : t;
            if (PIEZAS_CLAVE_NOMBRE.includes(sing)) return sing;
            return null;
          })
          .filter(Boolean)
      )
    );
    const pideReversa = sub.tokensRepuesto.includes('REVERSA');
    let pideIzquierdo = sub.tokensRepuesto.some((t) => /^(IZQUIERD[OA]S?|LH|PILOTO|CONDUCTOR)$/.test(t));
    let pideDerecho = sub.tokensRepuesto.some((t) => /^(DERECH[OA]S?|RH|COPILOTO|ACOMPANANTE)$/.test(t));
    let pideDelantero = sub.tokensRepuesto.some((t) => /^DELANTER[OA]S?$/.test(t));
    let pideTrasero = sub.tokensRepuesto.some((t) => /^TRASER[OA]S?$/.test(t));

    // Herencia de lado/posición en correcciones: si el cliente corrige la pieza ("No quiero el parachoque solo marco bisel")
    // sin volver a escribir el lado ("derecho" / "izquierdo") que ya había indicado en un mensaje previo de la misma sesión, heredarlo.
    if (!pideIzquierdo && !pideDerecho && Array.isArray(sesion?.mensajes) && sesion.mensajes.length > 0) {
      const textosPreviosCliente = sesion.mensajes
        .filter((m) => m.autor === 'cliente' && m.texto && !/^\[Adjunto|^📷/i.test(String(m.texto).trim()))
        .slice(-6)
        .map((m) => normalizarTextoAutomotriz(String(m.texto)).toUpperCase())
        .join(' ');
      const habiaDerecho = /\b(DERECH[OA]S?|RH|COPILOTO)\b/.test(textosPreviosCliente);
      const habiaIzquierdo = /\b(IZQUIERD[OA]S?|LH|PILOTO)\b/.test(textosPreviosCliente);
      if (habiaDerecho && !habiaIzquierdo) pideDerecho = true;
      else if (habiaIzquierdo && !habiaDerecho) pideIzquierdo = true;
    }

    const mencionaDosDePiezaEnOriginal =
      /(?:^|[^\d.])2\s+(?:JUEGOS?|PARES?|UNIDADES?|TAPABARROS?|GUARDAFANGOS?|GUARDABARROS?|OPTICOS?|FAROLES?|FOCOS?|NEBLINEROS?|ESPEJOS?|MOLDURAS?|BISELES?|MARCOS?|AMORTIGUADORES?|BANDEJAS?|MENSULAS?|DISCOS?|MAZAS?|RODAMIENTOS?)\b/i.test(
        textoBrutoBase || sub.fragmentoOriginal || ''
      );
    const mencionaPluralLadosEnOriginal =
      !pideIzquierdo &&
      !pideDerecho &&
      (mencionaDosDePiezaEnOriginal ||
        /\b(DELANTER[OA]S|TRASER[OA]S|GUARDAFANGOS|GUARDABARROS|TAPABARROS|AMBOS|AMBAS|PAR)\b/i.test(
          textoBrutoBase || sub.fragmentoOriginal || ''
        ));
    const esConsultaGuardafangoOTapabarro =
      !pideIzquierdo &&
      !pideDerecho &&
      mencionaPluralLadosEnOriginal &&
      sub.tokensRepuesto.some((t) => /^(TAPABARROS?|GUARDAFANGOS?|GUARDABARROS?)$/.test(t));
    const pideAmbosLados = pideIzquierdo && pideDerecho;
    const pideParODos =
      pideAmbosLados ||
      esConsultaGuardafangoOTapabarro ||
      (!pideIzquierdo &&
        !pideDerecho &&
        (mencionaDosDePiezaEnOriginal ||
          /\b(DOS|PAR|AMBOS|AMBAS)\b/i.test(sub.fragmentoOriginal || '') ||
          (mencionaPluralLadosEnOriginal &&
            sub.tokensRepuesto.some((t) =>
              /^(TAPABARROS?|GUARDAFANGOS?|GUARDABARROS?|OPTICOS?|FAROLES?|FOCOS?|NEBLINEROS?|ESPEJOS?|MOLDURAS?|BISELES?|MARCOS?|AMORTIGUADORES?|BANDEJAS?)$/.test(
                t
              )
            )) ||
          sub.tokensRepuesto.includes('MENSULA')));

    // Validador estricto del Agente 2 (aplicado tanto al catálogo local como a los SKUs sugeridos por el Co-Piloto de Luna):
    // 1) Bloquea cualquier palabra o SKU excluido explícitamente por el cliente ("no los metales", "no quiero el parachoque solo marco bisel").
    // 2) Exige que el sustantivo principal (cabeza) del producto coincida con la familia pedida (y nunca devuelva un PARACHOQUE completo cuando piden MARCO/BISEL/MOLDURA/REJILLA/MENSULA).
    // 3) Descarta de raíz lados opuestos (IZQUIERDO vs DERECHO) y posiciones opuestas (DELANTERO vs TRASERO).
    const cumpleReglasEstrictasAgente2 = (nombrePiezaSinVeh = '', skuCandidato = '') => {
      const piezaUpper = String(nombrePiezaSinVeh || '').trim();
      if (!piezaUpper) return false;

      if (
        skuCandidato &&
        Array.isArray(sub.skusExcluidos) &&
        sub.skusExcluidos.includes(String(skuCandidato).toUpperCase())
      ) {
        return false;
      }

      // Regla A: Exclusiones explícitas del cliente (Agente 1 -> Agente 2)
      if (Array.isArray(sub.palabrasExcluidas) && sub.palabrasExcluidas.length > 0) {
        const contieneExcluida = sub.palabrasExcluidas.some((ex) =>
          new RegExp(`\\b${ex}S?\\b`).test(piezaUpper)
        );
        if (contieneExcluida) return false;
      }

      // Regla B: Validación de Sustantivo Principal (Cabeza de pieza)
      const sinPrefijoSet = piezaUpper.replace(/^(?:JUEGO|SET|KIT|PAR)\s+(?:DE\s+)?/, '').trim();
      const cabezaProducto = sinPrefijoSet.split(/[\s-]+/)[0] || '';

      // Regla B.1: Si el cliente menciona cualquier sub-pieza de carrocería (MARCO, BISEL, MOLDURA, REJILLA, GRILLA, MENSULA, SOPORTE, CROMADO, REFLECTANTE, ALMA),
      // jamás devolver el PARACHOQUE completo aunque la frase diga "marco bisel derecho parachoque".
      const SUBPIEZAS_PARACHOQUE = [
        'MARCO', 'BISEL', 'MOLDURA', 'EMBELLECEDOR', 'CROMADO',
        'REJILLA', 'GRILLA', 'MENSULA', 'SOPORTE', 'REFLECTANTE', 'ALMA', 'REFUERZO', 'SPOILER', 'LIP',
      ];
      if (
        (cabezaProducto === 'PARACHOQUE' || cabezaProducto === 'PARACHOQUES') &&
        sub.tokensRepuesto.some((t) => SUBPIEZAS_PARACHOQUE.includes(t))
      ) {
        return false;
      }

      // Regla B.2: Si el cliente pide explícitamente "MARCO" (ej. "marco bisel", "No es el bisel neblinero sino el marco bisel"),
      // y el producto empieza por "BISEL NEBLINERO" sin ser MARCO ni MOLDURA, priorizar MOLDURA MARCO.
      if (
        sub.esFraseCorrectiva &&
        sub.tokensRepuesto.includes('MARCO') &&
        cabezaProducto === 'BISEL' &&
        !/\b(MARCO|MOLDURA)\b/.test(piezaUpper)
      ) {
        return false;
      }

      const CABEZAS_SUBPIEZA_ESTRICTO = [
        { cabezas: ['CORREA', 'CORREAS'], requiereAlguno: ['CORREA', 'CORREAS', 'PK'] },
        { cabezas: ['POLEA', 'POLEAS'], requiereAlguno: ['POLEA', 'POLEAS', 'TENSOR'] },
        { cabezas: ['TENSOR', 'TENSORES'], requiereAlguno: ['TENSOR', 'TENSORES', 'POLEA'] },
        { cabezas: ['METAL', 'METALES'], requiereAlguno: ['METAL', 'METALES', 'BANCADA'] },
        { cabezas: ['SOPORTE', 'SOPORTES'], requiereAlguno: ['SOPORTE', 'SOPORTES'] },
        { cabezas: ['MENSULA', 'MENSULAS'], requiereAlguno: ['MENSULA', 'MENSULAS', 'SOPORTE', 'SOPORTES'] },
        { cabezas: ['MANGUERA', 'MANGUERAS', 'CANERIA', 'CANERIAS'], requiereAlguno: ['MANGUERA', 'CANERIA', 'TUBO', 'FLEXIBLE'] },
        { cabezas: ['DEPOSITO', 'RESERVORIO'], requiereAlguno: ['DEPOSITO', 'RESERVORIO', 'BOTELLA', 'ENVASE'] },
        { cabezas: ['TAPA', 'TAPAS'], requiereAlguno: ['TAPA', 'TAPAS'] },
        { cabezas: ['SENSOR', 'SENSORES', 'BULBO', 'SONDA'], requiereAlguno: ['SENSOR', 'BULBO', 'SONDA', 'FLUJOMETRO', 'TPS', 'CKP', 'CMP', 'MAP', 'MAF', 'ABS', 'OXIGENO', 'LAMBDA'] },
        { cabezas: ['EMPAQUETADURA', 'EMPAQUETADURAS'], requiereAlguno: ['EMPAQUETADURA', 'EMPAQUETADURAS', 'JUNTA'] },
        { cabezas: ['RETEN', 'RETENES'], requiereAlguno: ['RETEN', 'RETENES', 'SELLOS'] },
        { cabezas: ['BUJE', 'BUJES'], requiereAlguno: ['BUJE', 'BUJES', 'GOMA'] },
        { cabezas: ['GUARDAPOLVO', 'GUARDAPOLVOS'], requiereAlguno: ['GUARDAPOLVO', 'FUELLE'] },
        { cabezas: ['HORQUILLA', 'HORQUILLAS'], requiereAlguno: ['HORQUILLA'] },
        { cabezas: ['PIOLA', 'PIOLAS', 'CABLE', 'CABLES'], requiereAlguno: ['PIOLA', 'CABLE', 'SELECTORA'] },
        { cabezas: ['MOLDURA', 'MOLDURAS'], requiereAlguno: ['MOLDURA', 'MOLDURAS'] },
        { cabezas: ['MARCO', 'MARCOS'], requiereAlguno: ['MARCO', 'MARCOS'] },
        { cabezas: ['BISEL', 'BISELES'], requiereAlguno: ['BISEL', 'BISELES'] },
        { cabezas: ['EMBELLECEDOR', 'EMBELLECEDORES'], requiereAlguno: ['EMBELLECEDOR', 'EMBELLECEDORES'] },
        { cabezas: ['CROMADO', 'CROMADOS'], requiereAlguno: ['CROMADO', 'CROMADOS'] },
        { cabezas: ['REJILLA', 'GRILLA'], requiereAlguno: ['REJILLA', 'GRILLA', 'MASCARA'] },
        { cabezas: ['REFLECTANTE', 'PASADOR'], requiereAlguno: [cabezaProducto] },
      ];
      for (const reglaCab of CABEZAS_SUBPIEZA_ESTRICTO) {
        if (reglaCab.cabezas.includes(cabezaProducto)) {
          const clienteLaPidio = sub.tokensRepuesto.some((t) => reglaCab.requiereAlguno.includes(t));
          if (!clienteLaPidio) return false;
        }
      }

      // Regla B.3: Si el cliente pide un componente específico (ej. "piola de embrague", "bomba de freno", "disco de freno", "sensor de cigüeñal"),
      // el ítem del catálogo NO puede tener como cabeza el sustantivo del subsistema ("KIT EMBRAGUE", "FRENO", "CIGUEÑAL") sin ser el componente pedido.
      const COMPONENTES_EXIGEN_CABEZA = [
        { pedido: ['PIOLA', 'PIOLAS', 'CABLE', 'CABLES'], cabezasValidas: ['PIOLA', 'PIOLAS', 'CABLE', 'CABLES'] },
        { pedido: ['BOMBA', 'BOMBAS', 'BOMBIN', 'CILINDRO'], cabezasValidas: ['BOMBA', 'BOMBAS', 'BOMBIN', 'CILINDRO'] },
        { pedido: ['PASTILLA', 'PASTILLAS'], cabezasValidas: ['PASTILLA', 'PASTILLAS'] },
        { pedido: ['HORQUILLA', 'HORQUILLAS'], cabezasValidas: ['HORQUILLA', 'HORQUILLAS'] },
        { pedido: ['RODAMIENTO', 'RODAMIENTOS'], cabezasValidas: ['RODAMIENTO', 'RODAMIENTOS', 'MAZA', 'MAZAS'] },
        { pedido: ['SENSOR', 'SENSORES', 'BULBO', 'SONDA'], cabezasValidas: ['SENSOR', 'SENSORES', 'BULBO', 'SONDA', 'FLUJOMETRO'] },
      ];
      for (const comp of COMPONENTES_EXIGEN_CABEZA) {
        if (sub.tokensRepuesto.some((t) => comp.pedido.includes(t))) {
          if (!comp.cabezasValidas.includes(cabezaProducto)) return false;
        }
      }

      // Regla C: Descarte absoluto por Lado opuesto (Izquierdo/LH vs Derecho/RH) y Posición opuesta (Delantero vs Trasero)
      const esIzq = /\b(IZQUIERDO|IZQUIERDA|LH)\b/.test(piezaUpper);
      const esDer = /\b(DERECHO|DERECHA|RH)\b/.test(piezaUpper);
      if (pideIzquierdo && !pideDerecho && esDer && !esIzq) return false;
      if (pideDerecho && !pideIzquierdo && esIzq && !esDer) return false;

      const esDel = /\b(DELANTERO|DELANTERA|FRONTAL)\b/.test(piezaUpper);
      const esTras = /\b(TRASERO|TRASERA)\b/.test(piezaUpper);
      if (pideDelantero && !pideTrasero && esTras && !esDel) return false;
      if (pideTrasero && !pideDelantero && esDel && !esTras) return false;

      return true;
    };

    const modeloVehRaw = normalizarTextoAutomotriz(String(vehiculo?.modelo || ''))
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();
    const marcaVehUpper = String(vehiculo?.marca || '').toUpperCase().trim();
    const modeloTokens = modeloVehRaw
      .split(/[\s-]+/)
      .filter(
        (tok) =>
          Boolean(tok) &&
          !/^\d\.\d(?:T|L)?$/i.test(tok) &&
          (!TOKENS_NO_SUBMODELO_VEHICULO.has(tok) || (tok === 'GS' && marcaVehUpper === 'MG')) &&
          !(marcaVehUpper === 'MG' && tok === 'MG')
      );
    const modeloBaseToken = modeloTokens[0] || '';
    const modeloSubToken = modeloTokens.length > 1 ? modeloTokens[1] : '';
    const esSoloMarcaSinModelo = Boolean(
      vehiculo?.marca && vehiculo.marca !== 'MULTIMARCA' && !modeloBaseToken && !vehiculo?.patente
    );
    const equivalenciasModeloFamilia = {
      JS2: ['JS2', 'S2'],
      S2: ['S2', 'JS2'],
      JS3: ['JS3', 'S3'],
      S3: ['S3', 'JS3'],
      JS4: ['JS4', 'S4'],
      S4: ['S4', 'JS4'],
    };
    const tokensModeloAceptados = modeloBaseToken
      ? equivalenciasModeloFamilia[modeloBaseToken] || [modeloBaseToken]
      : [];

    const SINONIMOS_PIEZAS_CATALOGO = {
      GUARDABARRO: ['TAPABARRO', 'GUARDAFANGO', 'GUARDABARRO'],
      TAPABARRO: ['TAPABARRO', 'GUARDAFANGO', 'GUARDABARRO'],
      GUARDAFANGO: ['GUARDAFANGO', 'TAPABARRO', 'GUARDABARRO'],
      FOCO: ['OPTICO', 'FAROL', 'FOCO', 'NEBLINERO'],
      OPTICO: ['OPTICO', 'FAROL', 'FOCO'],
      FAROL: ['FAROL', 'OPTICO', 'FOCO'],
      CABLE: ['PIOLA', 'CABLE'],
      PIOLA: ['PIOLA', 'CABLE'],
      REJILLA: ['REJILLA', 'GRILLA', 'MASCARA'],
      GRILLA: ['GRILLA', 'MASCARA', 'REJILLA'],
      MASCARA: ['MASCARA', 'GRILLA', 'REJILLA'],
      BOMBA: ['BOMBA', 'BOMBIN', 'CILINDRO'],
      BOMBIN: ['BOMBIN', 'BOMBA', 'CILINDRO'],
      CILINDRO: ['CILINDRO', 'BOMBIN', 'BOMBA'],
      RODAMIENTO: ['RODAMIENTO', 'MAZA'],
      MAZA: ['MAZA', 'RODAMIENTO'],
      PALIER: ['PALIER', 'SEMIEJE', 'EJE', 'HOMOCINETICA', 'TRIPOIDE'],
      SEMIEJE: ['SEMIEJE', 'PALIER', 'EJE', 'HOMOCINETICA', 'TRIPOIDE'],
      HOMOCINETICA: ['HOMOCINETICA', 'SEMIEJE', 'PALIER', 'EJE'],
      EJE: ['EJE', 'SEMIEJE', 'PALIER', 'HOMOCINETICA'],
      SONDA: ['SONDA', 'SENSOR'],
      SENSOR: ['SENSOR', 'SONDA', 'BULBO'],
      PASTILLAS: ['PASTILLAS', 'PASTILLA'],
      PASTILLA: ['PASTILLA', 'PASTILLAS'],
      PARABRISAS: ['PARABRISAS', 'PARABRISA'],
      PARABRISA: ['PARABRISA', 'PARABRISAS'],
      PORTALON: ['PORTALON', 'MALETERO'],
      MALETERO: ['MALETERO', 'PORTALON'],
      MANGUETA: ['MANGUETA', 'PORTAMAZA', 'MUNON'],
      PORTAMAZA: ['PORTAMAZA', 'MANGUETA', 'MUNON'],
      MUNON: ['MUNON', 'MANGUETA', 'PORTAMAZA'],
      ELECTROVENTILADOR: ['ELECTROVENTILADOR', 'VENTILADOR'],
      VENTILADOR: ['VENTILADOR', 'ELECTROVENTILADOR'],
      EMPAQUETADURA: ['EMPAQUETADURA', 'JUNTA', 'EMPAQUE'],
    };

    const obtenerVariantesTokenPieza = (tok = '') => {
      const upperTok = String(tok || '').toUpperCase().trim();
      const sing = normalizarTokenPiezaSingular(upperTok);
      return Array.from(
        new Set([
          upperTok,
          sing,
          ...(SINONIMOS_PIEZAS_CATALOGO[upperTok] || []),
          ...(SINONIMOS_PIEZAS_CATALOGO[sing] || []),
        ])
      ).filter(Boolean);
    };

    const evaluadosSub = itemsInventario
      .map((item) => {
        let scoreRepuesto = 0;
        let scoreVehiculo = 0;

        const nombreItemNorm = normalizarTextoAutomotriz(String(item.nombre || ''))
          .toUpperCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');
        const skuItemUpper = String(item.skuPublicoFrp || '').toUpperCase();

        // Si el cliente pegó o consultó por un SKU explícito (ej. FRP-SOL-PIO-REV-001), devolver exactamente ese SKU
        if (skuBuscadoExplicito) {
          if (skuItemUpper === skuBuscadoExplicito) {
            return { item, scoreRepuesto: 60, scoreVehiculo: 20, scoreTotal: 80 };
          }
          return { item, scoreRepuesto: -50, scoreVehiculo: 0, scoreTotal: -50 };
        }

        // Evaluar la pieza buscada únicamente contra el nombre real de la pieza ANTES de "PARA <vehículos>"
        // para que "8 VALVULAS" o "CON TURBO" en la lista de vehículos compatibles no haga match falso con una válvula o un turbo.
        const nombrePiezaSinVehiculos = nombreItemNorm.split(/\s+PARA\s+/)[0].trim();

        // Aplicar bloqueo duro de las 3 Reglas del Agente 2 (palabras/SKUs excluidos, cabeza de pieza y lado/posición opuesta)
        if (!cumpleReglasEstrictasAgente2(nombrePiezaSinVehiculos, skuItemUpper)) {
          return { item, scoreRepuesto: -50, scoreVehiculo: 0, scoreTotal: -50 };
        }

        // Si la consulta menciona una pieza específica (ej. PARACHOQUE, NEBLINERO, MENSULA, PIOLA, TAPABARRO/GUARDAFANGO),
        // exigir que el nombre de la pieza (antes de "PARA") contenga alguna de las variantes/sinónimos de la pieza buscada.
        if (piezasClaveEnSub.length > 0) {
          const coincidePiezaEnNombre = piezasClaveEnSub.some((pieza) =>
            obtenerVariantesTokenPieza(pieza).some((variante) =>
              nombrePiezaSinVehiculos.includes(variante)
            )
          );
          if (!coincidePiezaEnNombre) {
            return { item, scoreRepuesto: -20, scoreVehiculo: 0, scoreTotal: -20 };
          }
          if (pideReversa) {
            if (nombreItemNorm.includes('REVERSA')) {
              scoreRepuesto += 8;
            } else {
              scoreRepuesto -= 6;
            }
          }
          // Evitar que al pedir "PARACHOQUE" devuelva un "CROMADO PARACHOQUE" o "MARCO BISEL NEBLINERO"
          if (
            piezasClaveEnSub.includes('PARACHOQUE') &&
            !sub.tokensRepuesto.includes('CROMADO') &&
            !sub.tokensRepuesto.includes('MOLDURA') &&
            !sub.tokensRepuesto.includes('EMBELLECEDOR') &&
            !sub.tokensRepuesto.includes('REJILLA') &&
            !sub.tokensRepuesto.includes('MENSULA') &&
            /^(CROMADO|MOLDURA|SOPORTE|MENSULA|REJILLA|EMBELLECEDOR|REFLECTANTE)\b/.test(nombrePiezaSinVehiculos)
          ) {
            scoreRepuesto -= 15;
          }
          if (
            piezasClaveEnSub.includes('NEBLINERO') &&
            !sub.tokensRepuesto.includes('MARCO') &&
            !sub.tokensRepuesto.includes('BISEL') &&
            !sub.tokensRepuesto.includes('CROMADO') &&
            !sub.tokensRepuesto.includes('REFLECTANTE') &&
            /^(MARCO|BISEL|TAPA|CROMADO|REFLECTANTE|EMBELLECEDOR)\b/.test(nombrePiezaSinVehiculos)
          ) {
            scoreRepuesto -= 15;
          }
        }

        // ─── FILTRO ESTRICTO DE SUBSISTEMA PARA PIEZAS COMPUESTAS EN TODO EL CATÁLOGO ───
        const subQueryStr = sub.tokensRepuesto.join(' ');
        const SUBSISTEMAS_EXCLUSIVOS = [
          {
            cabeza: /\b(BOMBA|BOMBIN|CILINDRO)\b/,
            subtipos: [
              /\b(FRENOS?|SERVOFRENO)\b/,
              /\bEMBRAGUES?\b/,
              /\b(AGUAS?|REFRIGERANTE)\b/,
              /\bACEITES?\b/,
              /\b(BENCINA|COMBUSTIBLE|GASOLINA|PETROLEO|DIESEL)\b/,
              /\b(DIRECCION|HIDRAULIC[OA])\b/,
            ],
          },
          {
            cabeza: /\bFILTROS?\b/,
            subtipos: [
              /\bACEITES?\b/,
              /\b(CABINA|POLEN|HABITACULO|ACONDICIONADO)\b/,
              /\bAIRE\b/,
              /\b(COMBUSTIBLE|BENCINA|PETROLEO|DIESEL|DECANTADOR)\b/,
              /\b(CAJA|TRANSMISION|ATF)\b/,
            ],
          },
          {
            cabeza: /\b(SENSOR|SENSORES|SONDA|BULBO)\b/,
            subtipos: [
              /\b(OXIGENO|LAMBDA)\b/,
              /\bABS\b/,
              /\b(TEMPERATURA|AGUA)\b/,
              /\b(CIGUENAL|CKP)\b/,
              /\b(LEVAS?|CMP)\b/,
              /\b(RETROCESO|REVERSA)\b/,
              /\bVELOCIDAD\b/,
              /\b(MAP|MAF|FLUJO|FLUJOMETRO)\b/,
              /\bTPS\b/,
              /\bPRESION\b/,
            ],
          },
          {
            cabeza: /\bSOPORTES?\b/,
            subtipos: [
              /\bMOTOR\b/,
              /\b(CAJA|TRANSMISION)\b/,
              /\b(PARACHOQUES?|MENSULA)\b/,
              /\bRADIADOR\b/,
              /\b(AMORTIGUADOR|CAZOLETA)\b/,
              /\bCARDAN\b/,
              /\bESCAPE\b/,
            ],
          },
          {
            cabeza: /\bDISCOS?\b/,
            subtipos: [/\bFRENOS?\b/, /\bEMBRAGUES?\b/],
          },
          {
            cabeza: /\bPIOLAS?\b/,
            subtipos: [
              /\bFRENOS?\b/,
              /\bEMBRAGUES?\b/,
              /\b(CAMBIOS?|SELECTORA)\b/,
              /\bACELERADOR\b/,
              /\bCAPOT\b/,
              /\b(PUERTA|MANILLA)\b/,
              /\b(PORTALON|MALETERO)\b/,
            ],
          },
          {
            cabeza: /\bCORREAS?\b/,
            subtipos: [
              /\bDISTRIBUCION\b/,
              /\b(ALTERNADOR|ACCESORIOS?|MULTICANAL|PK)\b/,
              /\bDIRECCION\b/,
            ],
          },
          {
            cabeza: /\bMETAL(?:ES)?\b/,
            subtipos: [/\bBIELA\b/, /\bBANCADA\b/, /\bAXIAL(?:ES)?\b/],
          },
          {
            cabeza: /\bRODAMIENTOS?\b/,
            subtipos: [
              /\bEMPUJE\b/,
              /\b(MAZA|RUEDA)\b/,
              /\bCAZOLETA\b/,
              /\bPILOTO\b/,
            ],
          },
          {
            cabeza: /\bMOTOR\b/,
            subtipos: [
              /\b(PARTIDA|ARRANQUE)\b/,
              /\bLIMPIAPARABRISAS\b/,
              /\bALZAVIDRIOS?\b/,
              /\b(CALEFACCION|SOPLADOR)\b/,
            ],
          },
          {
            cabeza: /\bMANILLAS?\b/,
            subtipos: [
              /\b(EXTERIOR|EXTERNA)\b/,
              /\b(INTERIOR|INTERNA)\b/,
              /\b(PORTALON|MALETERO)\b/,
            ],
          },
          {
            cabeza: /\bBANDEJAS?\b/,
            subtipos: [/\bSUPERIOR\b/, /\bINFERIOR\b/],
          },
          {
            cabeza: /\bRADIADOR\b/,
            subtipos: [/\bCALEFACCION\b/, /\bAGUA\b/],
          },
          {
            cabeza: /\bRETEN(?:ES)?\b/,
            subtipos: [
              /\bCIGUENAL\b/,
              /\bLEVAS?\b/,
              /\bVALVULAS?\b/,
              /\b(RUEDA|MAZA)\b/,
              /\b(CAJA|EJE|COLA)\b/,
              /\bDIFERENCIAL\b/,
              /\bDISTRIBUCION\b/,
            ],
          },
          {
            cabeza: /\bVALVULAS?\b/,
            subtipos: [
              /\bPCV\b/,
              /\bADMISION\b/,
              /\bESCAPE\b/,
              /\bIAC\b/,
              /\bEGR\b/,
              /\bTERMOSTATICA\b/,
              /\bEXPANSION\b/,
            ],
          },
          {
            cabeza: /\bMOLDURAS?\b/,
            subtipos: [
              /\bRUEDAS?\b/,
              /\bPUERTAS?\b/,
              /\bPARACHOQUES?\b/,
              /\bNEBLINEROS?\b/,
              /\bMASCARAS?\b/,
              /\bPORTALON(?:ES)?\b/,
              /\bREJILLAS?\b/,
            ],
          },
        ];

        for (const reglaSub of SUBSISTEMAS_EXCLUSIVOS) {
          if (reglaSub.cabeza.test(subQueryStr)) {
            const subtipoPedido = reglaSub.subtipos.find((rx) => rx.test(subQueryStr));
            if (subtipoPedido) {
              if (subtipoPedido.test(nombrePiezaSinVehiculos)) {
                scoreRepuesto += 8;
              } else {
                // El cliente especificó el subsistema y el nombre de la pieza NO corresponde a ese subsistema
                return { item, scoreRepuesto: -30, scoreVehiculo: 0, scoreTotal: -30 };
              }
            }
          }
        }

        const codigosEquivalentesStr = Array.isArray(item.equivalencias)
          ? item.equivalencias.map((e) => `${e.fabricante || ''} ${e.codigo || ''}`).join(' ')
          : '';
        const modelosDictStr =
          item.modelosCompatibles && typeof item.modelosCompatibles === 'object' && !Array.isArray(item.modelosCompatibles)
            ? Object.values(item.modelosCompatibles)
                .flat()
                .map((m) => String(m))
                .join(' ')
            : '';

        const textoItem = normalizarTextoAutomotriz(
          [
            item.nombre,
            item.descripcion,
            item.categoria,
            item.subcategoria,
            item.subcategoriaDetalle,
            item.tipoPieza,
            item.codigo,
            item.codigoProducto,
            codigosEquivalentesStr,
            modelosDictStr,
            item.skuPublicoFrp,
            item.fabricante,
          ].join(' ')
        )
          .toUpperCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');

        for (const tok of sub.tokensRepuesto) {
          const variantesTok = obtenerVariantesTokenPieza(tok);
          if (variantesTok.some((v) => nombrePiezaSinVehiculos.includes(v))) {
            scoreRepuesto += 5;
          } else if (tok !== 'KIT' && variantesTok.some((v) => textoItem.includes(v))) {
            scoreRepuesto += 3;
          }
        }

        // Si la subconsulta pide específicamente ANILLOS (sin pedir PISTON), priorizar el juego de anillos suelto sobre el juego de pistón con anillos
        if (
          (sub.tokensRepuesto.includes('ANILLO') || sub.tokensRepuesto.includes('ANILLOS')) &&
          !sub.tokensRepuesto.includes('PISTON') &&
          /^ANILLOS?\b/.test(nombreItemNorm)
        ) {
          scoreRepuesto += 4;
        }
        // Si pide PISTON (y no PASADOR), evitar que gane un "PASADOR DE PISTON" suelto sobre el "JUEGO PISTON"
        if (
          sub.tokensRepuesto.includes('PISTON') &&
          !sub.tokensRepuesto.includes('PASADOR') &&
          /^(?:JUEGO\s+)?PASADOR\b/.test(nombreItemNorm)
        ) {
          scoreRepuesto -= 15;
        }

        // Filtro direccional Izquierdo (Piloto / LH) vs Derecho (Copiloto / RH)
        const itemEsIzq = /\b(IZQUIERDO|IZQUIERDA|LH)\b/.test(nombreItemNorm);
        const itemEsDer = /\b(DERECHO|DERECHA|RH)\b/.test(nombreItemNorm);
        if (pideIzquierdo && !pideDerecho) {
          if (itemEsDer && !itemEsIzq) scoreRepuesto -= 20;
          if (itemEsIzq) scoreRepuesto += 6;
        } else if (pideDerecho && !pideIzquierdo) {
          if (itemEsIzq && !itemEsDer) scoreRepuesto -= 20;
          if (itemEsDer) scoreRepuesto += 6;
        }

        // Filtro direccional Delantero (Frontal) vs Trasero
        const itemEsDel = /\b(DELANTERO|DELANTERA)\b/.test(nombreItemNorm);
        const itemEsTras = /\b(TRASERO|TRASERA)\b/.test(nombreItemNorm);
        if (pideDelantero && !pideTrasero) {
          if (itemEsTras && !itemEsDel) scoreRepuesto -= 20;
          if (itemEsDel) scoreRepuesto += 5;
        } else if (pideTrasero && !pideDelantero) {
          if (itemEsDel && !itemEsTras) scoreRepuesto -= 20;
          if (itemEsTras) scoreRepuesto += 5;
        } else if (itemEsDel && !itemEsTras) {
          // Cuando el cliente no especifica posición (ej. "disco de frenos"), priorizar por defecto el DELANTERO (igual que Luna)
          scoreRepuesto += 2;
        }

        if (/\bCOMPLETO\b/.test(nombreItemNorm)) {
          scoreRepuesto += 2;
        }

        const marcasItem = Array.isArray(item.marcasCompatibles)
          ? item.marcasCompatibles.map((m) => String(m).toUpperCase())
          : String(item.marcasCompatibles || '')
              .toUpperCase()
              .split(/[,;/]+/)
              .map((s) => s.trim())
              .filter(Boolean);
        const modelosItem = Array.isArray(item.modelosCompatibles)
          ? item.modelosCompatibles.map((m) => String(m).toUpperCase())
          : item.modelosCompatibles && typeof item.modelosCompatibles === 'object'
            ? Object.values(item.modelosCompatibles)
                .flat()
                .map((m) => String(m).toUpperCase())
            : String(item.modelosCompatibles || '')
                .toUpperCase()
                .split(/[,;/]+/)
                .map((s) => s.trim())
                .filter(Boolean);

        // Respaldo acotado por título: solo evaluar la sección del vehículo que viene DESPUÉS de " PARA "
        // (nunca antes, donde está el nombre de la pieza), y únicamente cuando marcasItem o modelosItem están vacíos.
        const partesParaItem = nombreItemNorm.split(/\s+PARA\s+/);
        const textoVehiculoPostPara =
          partesParaItem.length > 1 ? partesParaItem.slice(1).join(' ').trim() : '';

        const matchExactoBasePre =
          modeloBaseToken &&
          (modelosItem.some(
            (m) => m === modeloBaseToken || new RegExp(`\\b${modeloBaseToken}\\b`).test(m)
          ) ||
            (modelosItem.length === 0 &&
              Boolean(textoVehiculoPostPara) &&
              new RegExp(`\\b${modeloBaseToken}\\b`).test(textoVehiculoPostPara)));

        if (vehiculo?.marca && vehiculo.marca !== 'MULTIMARCA') {
          if (
            marcasItem.includes(vehiculo.marca) ||
            (marcasItem.length === 0 &&
              Boolean(textoVehiculoPostPara) &&
              (new RegExp(`\\b${vehiculo.marca}\\b`).test(textoVehiculoPostPara) ||
                matchExactoBasePre))
          ) {
            scoreVehiculo += 4;
          } else if (marcasItem.length > 0 && !marcasItem.includes('MULTIMARCA')) {
            scoreVehiculo -= 10;
          }
        }

        if (vehiculo?.modelo) {
          const matchExactoBase = matchExactoBasePre;
          const matchSubToken =
            modeloSubToken &&
            (modelosItem.some((m) => new RegExp(`\\b${modeloSubToken}\\b`).test(m)) ||
              (modelosItem.length === 0 &&
                Boolean(textoVehiculoPostPara) &&
                new RegExp(`\\b${modeloSubToken}\\b`).test(textoVehiculoPostPara)));
          const matchFamilia =
            tokensModeloAceptados.some(
              (tokMod) =>
                modelosItem.some((m) => m === tokMod || new RegExp(`\\b${tokMod}\\b`).test(m)) ||
                (modelosItem.length === 0 &&
                  Boolean(textoVehiculoPostPara) &&
                  new RegExp(`\\b${tokMod}\\b`).test(textoVehiculoPostPara))
            ) ||
            modelosItem.some((m) => m.includes(vehiculo.modelo) || vehiculo.modelo.includes(m)) ||
            (modelosItem.length === 0 &&
              Boolean(textoVehiculoPostPara) &&
              textoVehiculoPostPara.includes(vehiculo.modelo));

          if (matchExactoBase && (!modeloSubToken || matchSubToken)) {
            scoreVehiculo += modeloSubToken ? 14 : 8;
          } else if (matchExactoBase && modeloSubToken && !matchSubToken) {
            // Penalizar solo cuando modelosCompatibles (o el sufijo post-"PARA" si modelosItem está vacío) especifica otro submodelo
            const regexOtroSubmodelo = new RegExp(`\\b${modeloBaseToken}\\s+(?:X\\d|XL|S\\d+|PRO|MAX|PLUS|\\d)\\b`);
            const especificaOtroSub =
              modelosItem.length > 0
                ? modelosItem.some((m) => regexOtroSubmodelo.test(m))
                : Boolean(textoVehiculoPostPara) && regexOtroSubmodelo.test(textoVehiculoPostPara);
            if (especificaOtroSub) {
              scoreVehiculo -= 6;
            } else {
              scoreVehiculo += 8;
            }
          } else if (matchFamilia) {
            scoreVehiculo += 5;
          } else if (!marcasItem.includes('MULTIMARCA')) {
            scoreVehiculo -= 12;
          }
        }

        // Si el vehículo tiene cilindrada (ej. "1.6") y hay variantes por motor en el título (ej. "KONECT 1.5" vs "KONECT 1.6"),
        // premiar la cilindrada exacta y despriorizar la otra cilindrada.
        const matchCilindradaVeh = String(vehiculo?.motor || '').match(/\b(\d\.\d)\b/);
        if (matchCilindradaVeh) {
          const cilVeh = matchCilindradaVeh[1];
          const cilEscapada = cilVeh.replace('.', '\\.');
          const itemTieneCilVeh = new RegExp(`\\b${cilEscapada}(?:T|L)?\\b`).test(nombreItemNorm);
          const itemTieneOtraCil =
            /\b[123]\.\d(?:T|L)?\b/.test(nombreItemNorm) && !itemTieneCilVeh;
          if (itemTieneCilVeh) {
            scoreVehiculo += 5;
          } else if (itemTieneOtraCil) {
            scoreVehiculo -= 4;
          }
        }

        // Si map_traslado no tiene dato o no se puede calcular N (puedeUsarStockTrasladoCentro === false),
        // no prometer plazo: los ítems con stock solo en bodega centro se tratan como sin stock (0) y van a mesa de proveedores.
        // Además (Punto 3): una batería sin stock en Santiago se trata como sin stock inmediato y va a la mesa de proveedores, aunque tenga stock en Rancagua.
        const esBateriaItemEval = esItemBateriaAutomotriz(item);
        const stockRancaguaEfectivo =
          !esBateriaItemEval && puedeUsarStockTrasladoCentro
            ? Number(item.stockRancagua || 0)
            : 0;
        const stockSinSerena =
          item.nodoAilooId === 'soluparts' &&
          (item.stockSantiago !== undefined || item.stockRancagua !== undefined)
            ? Math.max(0, Number(item.stockSantiago || 0) + stockRancaguaEfectivo)
            : esBateriaItemEval && item.stockSantiago !== undefined
              ? Math.max(0, Number(item.stockSantiago || 0))
              : Number(item.stock || 0);

        return {
          item,
          stockSinSerena,
          scoreRepuesto,
          scoreVehiculo,
          scoreTotal: scoreRepuesto + scoreVehiculo,
        };
      });

    const conteoFilasTrasFiltroVehiculoSub = evaluadosSub.filter(
      (c) => c.stockSinSerena > 0 && c.scoreVehiculo >= 0
    ).length;
    const filtradosSub = evaluadosSub
      .filter(
        (c) =>
          c.scoreRepuesto >= 4 &&
          c.scoreVehiculo >= 0 &&
          c.scoreTotal >= 8 &&
          c.stockSinSerena > 0
      )
      .sort((a, b) => b.scoreTotal - a.scoreTotal);
    const conteoFilasTrasFiltroPalabrasSub = filtradosSub.length;
    const top10ScoringSub = [...evaluadosSub]
      .filter((c) => c.stockSinSerena > 0 && c.scoreRepuesto > 0)
      .sort((a, b) => b.scoreTotal - a.scoreTotal)
      .slice(0, 10)
      .map((c) => ({
        skuPublicoFrp: c.item.skuPublicoFrp || c.item.codigo || '',
        codigo: c.item.codigo || '',
        nombre: c.item.nombre || '',
        scoreRepuesto: c.scoreRepuesto,
        scoreVehiculo: c.scoreVehiculo,
        scoreTotal: c.scoreTotal,
      }));

    const tieneDiferenciaVarianteEnEmpate = (listaEmpatados = []) => {
      if (listaEmpatados.length < 2) return false;
      const patronVariante =
        /\b(SIMPLE|COMPLETA|COMPLETO|OLD|NEW|[123]\.\d(?:T|L)?|\d{2,4}\s*(?:MM|CM|DIENTES|PINES|ESTRIAS|PERNOS)|CON\s+ABS|SIN\s+ABS|MECANIC[OA]|HIDRAULIC[OA]|ELECTRIC[OA]|MANUAL)\b/gi;
      const firmas = new Set(
        listaEmpatados.map((c) => {
          const nom = String(c.item.nombre || '').toUpperCase();
          const matches = Array.from(
            new Set((nom.match(patronVariante) || []).map((m) => m.replace(/\s+/g, ' ').trim()))
          ).sort();
          return matches.join('|') || nom;
        })
      );
      return firmas.size > 1;
    };

    const maxScoreSub = filtradosSub.length > 0 ? filtradosSub[0].scoreTotal : 0;
    const empatadosTopSub =
      filtradosSub.length > 1
        ? filtradosSub.filter((c) => c.scoreTotal === maxScoreSub)
        : [];
    const hayEmpateVariantesSub =
      !esSoloMarcaSinModelo &&
      !esConsultaGuardafangoOTapabarro &&
      !pideParODos &&
      tieneDiferenciaVarianteEnEmpate(empatadosTopSub);
    if (hayEmpateVariantesSub) {
      hayVariantesEmpatadasGlobal = true;
    }

    const candidatosSub = hayEmpateVariantesSub
      ? empatadosTopSub.slice(0, 3)
      : filtradosSub.slice(
          0,
          esSoloMarcaSinModelo
            ? 5
            : esConsultaGuardafangoOTapabarro
            ? 4
            : pideParODos
            ? 2
            : 1
        );

    let trazaSeleccionGeminiSub = null;
    let trazaCerebroLunaSub = null;

    // ─── MOTOR HÍBRIDO LUNA-FIRST + MULTI-PROVEEDOR (ALTERNATIVA 1) ──────────
    // Consultamos en vivo al cerebro de Luna (`soluparts-chat` sobre BigQuery `v_agente_catalogo` con `sesionId` persistente)
    // cuando no hay candidatos locales, cuando es solo marca sin modelo, cuando el cliente corrige/niega una pieza
    // o cuando la frase combina múltiples sustantivos de piezas (ej. "marco bisel negro derecho parachoque").
    // Los ítems de Stock Propio Olivares 224 o Proveedores Locales ERP (`nodoAilooId !== 'soluparts'`) mantienen siempre el 1° lugar.
    const requiereCerebroLuna =
      !skuBuscadoExplicito &&
      (candidatosSub.length === 0 ||
        esSoloMarcaSinModelo ||
        sub.esFraseCorrectiva ||
        (Array.isArray(sub.palabrasExcluidas) && sub.palabrasExcluidas.length > 0));

    if (requiereCerebroLuna) {
      // 1) Selector Semántico Nativo de Repuestín sobre `v_agente_catalogo_frp` (funciona para las 74 marcas de WordPress y cualquier proveedor nuevo):
      //    Gemini lee la frase completa del cliente + todas las piezas con stock del vehículo y elige el SKU exacto.
      const piezasVehiculoIndice =
        vehiculo?.marca && vehiculo?.modelo
          ? consultarPiezasVehiculoEnIndice({
              indice: indiceFitmentFrp,
              marca: vehiculo.marca,
              modelo: vehiculo.modelo,
              anio: vehiculo.anio,
              soloConStock: true,
            })
          : [];

      const modoSelectorGemini = obtenerModoGeminiComponente('GEMINI_SELECTOR_MODO');
      const [seleccionNativaFrp, consultaCopiloto] = await Promise.all([
        modoSelectorGemini !== 'off' && piezasVehiculoIndice.length > 0
          ? seleccionarPiezaConGeminiSobreCatalogoVehiculo({
              textoCliente: textoBrutoBase || sub.fragmentoOriginal || sub.resumenRepuesto || textoBusquedaEfectivo,
              vehiculo,
              piezasDelVehiculo: piezasVehiculoIndice,
            })
          : Promise.resolve(null),
        consultarCerebroLunaSoluparts({
          sesionId: sesion?.id || '',
          textoConsulta: textoBrutoBase || sub.fragmentoOriginal || sub.resumenRepuesto || textoBusquedaEfectivo,
          vehiculo,
          itemsInventario,
        }),
      ]);
      if (seleccionNativaFrp) {
        geminiDisponibleTurno = true;
      }
      trazaSeleccionGeminiSub = seleccionNativaFrp || null;
      trazaCerebroLunaSub = consultaCopiloto
        ? {
            skusDetectados: consultaCopiloto.skusDetectados || [],
            itemsEncontradosSkus: (consultaCopiloto.itemsEncontrados || []).map(
              (it) => it.skuPublicoFrp || it.codigo
            ),
            respuestaTexto: consultaCopiloto.respuestaTexto || null,
          }
        : null;

      const itemsNativosSeleccionados =
        modoSelectorGemini === 'on' &&
        seleccionNativaFrp &&
        Array.isArray(seleccionNativaFrp.skusSeleccionados) &&
        seleccionNativaFrp.skusSeleccionados.length > 0
          ? seleccionNativaFrp.skusSeleccionados
              .map((skuSel) =>
                itemsInventario.find(
                  (it) => String(it.skuPublicoFrp || '').toUpperCase() === String(skuSel).toUpperCase()
                )
              )
              .filter(Boolean)
          : [];

      const itemsCombinadosIa = [
        ...itemsNativosSeleccionados,
        ...(consultaCopiloto.itemsEncontrados || []).filter(
          (itL) => !itemsNativosSeleccionados.some((itN) => itN.id === itL.id)
        ),
      ];

      if (itemsCombinadosIa.length > 0 && piezasClaveEnSub.length > 0 && sub.tokensRepuesto.length > 0) {
        const limiteOpciones = esSoloMarcaSinModelo ? 5 : pideParODos ? 2 : 1;
        const nuevosDesdeLuna = itemsCombinadosIa
          .filter((item) => {
            if (
              esItemBateriaAutomotriz(item) &&
              item.stockSantiago !== undefined &&
              Number(item.stockSantiago || 0) <= 0
            ) {
              return false;
            }
            if (
              !puedeUsarStockTrasladoCentro &&
              item.nodoAilooId === 'soluparts' &&
              (item.stockSantiago !== undefined || item.stockRancagua !== undefined) &&
              Number(item.stockSantiago || 0) <= 0 &&
              Number(item.stockRancagua || 0) > 0
            ) {
              return false;
            }
            const nomNorm = normalizarTextoAutomotriz(String(item.nombre || ''))
              .toUpperCase()
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '');
            const nomPiezaSinVeh = nomNorm.split(/\s+PARA\s+/)[0].trim();
            if (!cumpleReglasEstrictasAgente2(nomPiezaSinVeh, item.skuPublicoFrp)) return false;
            // Exigir que el nombre de la pieza (antes de "PARA") contenga TODOS los tokens clave de pieza pedidos
            // y los tokens del repuesto pedido (con sus variantes/sinónimos), bloqueando cualquier override parcial (ej. EJE LEVA ADMISION por CUERPO ACELERACION).
            const cumplePiezasClave = piezasClaveEnSub.every((pieza) =>
              obtenerVariantesTokenPieza(pieza).some((variante) =>
                new RegExp(`\\b${variante}S?\\b`).test(nomPiezaSinVeh)
              )
            );
            if (!cumplePiezasClave) return false;
            const tokensSustantivosSub = sub.tokensRepuesto.filter(
              (t) =>
                !/^(DELANTER[OA]S?|TRASER[OA]S?|IZQUIERD[OA]S?|DERECH[OA]S?|LH|RH|PILOTO|COPILOTO|CONDUCTOR|ACOMPANANTE|LADO|SUPERIOR|INFERIOR|COMPLETO|COMPLETA|KIT|SET|JUEGO|PAR)$/.test(
                  t
                )
            );
            return tokensSustantivosSub.every((tok) =>
              obtenerVariantesTokenPieza(tok).some((variante) =>
                new RegExp(`\\b${variante}S?\\b`).test(nomPiezaSinVeh)
              )
            );
          })
          .slice(0, limiteOpciones)
          .map((item) => ({
            item,
            scoreRepuesto: 20,
            scoreVehiculo: 15,
            scoreTotal: 35,
          }));
        if (nuevosDesdeLuna.length > 0) {
          // Conservar primero cualquier candidato de Stock Propio Olivares 224 o Proveedor ERP Local (no-Soluparts),
          // y para Soluparts priorizar la selección semántica de `v_agente_catalogo_frp` + Luna.
          const candidatosNoSoluparts = candidatosSub.filter((c) => c.item.nodoAilooId !== 'soluparts');
          const combinadosHibridos = [...candidatosNoSoluparts];
          for (const cLuna of nuevosDesdeLuna) {
            if (!combinadosHibridos.some((c) => c.item.id === cLuna.item.id)) {
              combinadosHibridos.push(cLuna);
            }
          }
          for (const cLocal of candidatosSub) {
            if (
              combinadosHibridos.length < limiteOpciones &&
              !combinadosHibridos.some((c) => c.item.id === cLocal.item.id)
            ) {
              combinadosHibridos.push(cLocal);
            }
          }
          candidatosSub.splice(0, candidatosSub.length, ...combinadosHibridos.slice(0, limiteOpciones));
        }
      }
    }

    if (candidatosSub.length > 0) {
      for (const { item } of candidatosSub) {
        if (candidatosEncontradosGlobal.some((x) => x.id === item.id)) continue;
        const costo = Number(item.precioCompra || 0);
        // Regla oficial: en el catálogo unificado, `precioVenta` es el precio de venta final publicado en WooCommerce (`facilrepuestos.cl`).
        // Para Soluparts (`margenPct = 0`), `precioVenta === precioCompra` y ya es el precio final al público.
        const precioPublicoFinal = Number(item.precioVenta || costo || 0);
        const precioNetoReferencia = Math.round(precioPublicoFinal / 1.19);
        const margenPct =
          item.margenPct !== undefined
            ? Number(item.margenPct)
            : Number(item.margenAplicadoPct || 0);
        const origen =
          item.nodoAilooId === 'soluparts'
            ? 'soluparts_ailoo'
            : item.origenCatalogo === 'mesa_whatsapp_etapa3' || item.esProductoTemporalWsp
              ? 'mesa_whatsapp'
              : item.proveedorId
                ? 'portal_proveedor_local'
                : 'stock_propio';
        const skuPub = item.skuPublicoFrp || `FRP-LOC-${item.codigo}`;
        const wooProductId = Number(item.wooProductId) || null;
        const urlProductoWoo = wooProductId
          ? `${baseUrlTienda}/?p=${wooProductId}`
          : `${baseUrlTienda}/?s=${encodeURIComponent(skuPub)}&post_type=product`;
        const urlAgregarAlCarroWoo = wooProductId
          ? `${baseUrlTienda}/?add-to-cart=${wooProductId}&quantity=1`
          : urlProductoWoo;

        const imgEfectivaCand = resolverImagenEfectivaProducto(item);
        const imagenUrlCand =
          item.imagenUrl ||
          imgEfectivaCand?.url ||
          (item.nodoAilooId === 'soluparts' && item.idAiloo
            ? `https://www.soluparts.cl/Content/products/${item.idAiloo}_600.jpg`
            : '');

        const stockSantiagoCand =
          item.nodoAilooId === 'soluparts' &&
          (item.stockSantiago !== undefined || item.stockRancagua !== undefined)
            ? Math.max(0, Number(item.stockSantiago || 0))
            : Math.max(0, Number(item.stockSantiago ?? item.stock ?? 0));
        const stockRancaguaCand =
          item.nodoAilooId === 'soluparts' &&
          (item.stockSantiago !== undefined || item.stockRancagua !== undefined)
            ? Math.max(0, Number(item.stockRancagua || 0))
            : Math.max(0, Number(item.stockRancagua || 0));
        const esSoloTrasladoCentroCand =
          item.nodoAilooId === 'soluparts' &&
          !esItemBateriaAutomotriz(item) &&
          (item.stockSantiago !== undefined || item.stockRancagua !== undefined) &&
          stockSantiagoCand <= 0 &&
          stockRancaguaCand > 0;

        candidatosEncontradosGlobal.push({
          id: item.id,
          codigoInterno: item.codigo,
          skuPublicoFrp: skuPub,
          nombre: item.nombre,
          fabricante: item.fabricante || 'OEM',
          categoria: item.categoria || '',
          subcategoria: item.subcategoria || '',
          subcategoriaDetalle: item.subcategoriaDetalle || '',
          origen,
          nodoAilooId: item.nodoAilooId || null,
          proveedorId: item.proveedorId || null,
          proveedorNombre:
            item.proveedorNombre ||
            item.proveedor ||
            (item.nodoAilooId === 'soluparts'
              ? 'Soluparts (Ailoo Enterprise)'
              : 'Bodega Local FácilRepuestos'),
          proveedorNombreCliente: 'Bodega FácilRepuestos',
          stock:
            item.nodoAilooId === 'soluparts' &&
            (item.stockSantiago !== undefined || item.stockRancagua !== undefined)
              ? Math.max(0, stockSantiagoCand + stockRancaguaCand)
              : Number(item.stock || 0),
          stockSantiago: stockSantiagoCand,
          stockRancagua: stockRancaguaCand,
          soloBodegaCentroTraslado: esSoloTrasladoCentroCand,
          diasHabilesTrasladoRetiro: esSoloTrasladoCentroCand
            ? diasHabilesTrasladoCentro
            : null,
          ubicacion: String(item.ubicacion || item.ubicacionBodega || '').trim(),
          cantidad: 1,
          precioCostoProveedor: costo,
          margenPct,
          precioVentaNeto: precioNetoReferencia,
          precioVentaConIva: precioPublicoFinal,
          wooProductId,
          urlProductoWoo,
          urlAgregarAlCarroWoo,
          imagenUrl: imagenUrlCand,
          anioDesde: Number(item.anioDesde || 0) || null,
          anioHasta: Number(item.anioHasta || 0) || null,
          anioVehiculoCotizado: Number(vehiculo?.anio || 0) || null,
          subConsultaResumen: sub.resumenRepuesto,
          ultimaIngestaAiloo:
            ultimaSyncEfectiva !== undefined
              ? ultimaSyncEfectiva
              : item.nodoAilooId === 'soluparts'
              ? item.ultimaIngestaAiloo || item.updatedAt || null
              : item.ultimaIngestaAiloo || null,
          ultimaSincronizacionCatalogo:
            item.nodoAilooId === 'soluparts'
              ? ultimaSincronizacionCatalogo ||
                (ultimaSyncEfectiva === undefined ? item.ultimaIngestaAiloo : null) ||
                null
              : null,
          ultimaIngestaOrigenAiloo:
            item.nodoAilooId === 'soluparts' ? ultimaIngestaOrigenAiloo || null : null,
        });
      }

      // Si el cliente pidió ambos lados ("izquierdo y derecho", guardafangos/tapabarros sin lado o plural "delanteros")
      // y solo encontramos stock de uno de los dos lados, registrar el lado faltante en `subConsultasSinStock`
      // para avisarle explícitamente que ese lado no tiene stock y ofrecer buscarlo con proveedores.
      if (pideAmbosLados || esConsultaGuardafangoOTapabarro || pideParODos) {
        const hayIzqEncontrado = candidatosSub.some((c) =>
          /\b(IZQUIERDO|IZQUIERDA|LH)\b/i.test(String(c.item.nombre || ''))
        );
        const hayDerEncontrado = candidatosSub.some((c) =>
          /\b(DERECHO|DERECHA|RH)\b/i.test(String(c.item.nombre || ''))
        );
        const baseTokensSinLado = sub.tokensRepuesto.filter(
          (t) => !/^(IZQUIERD[OA]S?|DERECH[OA]S?|LH|RH|PILOTO|COPILOTO)$/.test(t)
        );
        if (hayIzqEncontrado && !hayDerEncontrado) {
          subConsultasSinStock.push({
            ...sub,
            tokensRepuesto: [...baseTokensSinLado, 'DERECHO'],
            resumenRepuesto: `${baseTokensSinLado.join(' ')} LADO DERECHO (RH)`.trim(),
          });
        } else if (hayDerEncontrado && !hayIzqEncontrado) {
          subConsultasSinStock.push({
            ...sub,
            tokensRepuesto: [...baseTokensSinLado, 'IZQUIERDO'],
            resumenRepuesto: `${baseTokensSinLado.join(' ')} LADO IZQUIERDO (LH)`.trim(),
          });
        }
      }
    } else if (reglasSub.length === 0) {
      subConsultasSinStock.push(sub);
    }

    trazaBusquedaPorSub.push({
      resumenRepuesto: sub.resumenRepuesto,
      tokensRepuesto: sub.tokensRepuesto,
      conteoFilasTrasFiltroVehiculo: conteoFilasTrasFiltroVehiculoSub,
      conteoFilasTrasFiltroPalabras: conteoFilasTrasFiltroPalabrasSub,
      top10Scoring: top10ScoringSub,
      salidaSeleccionGemini: trazaSeleccionGeminiSub,
      salidaCerebroLuna: trazaCerebroLunaSub,
    });
  }

  const principalSub = subConsultas[0];
  const resumenRepuesto =
    clasificacion.forzarEscalamientoSobreCotizado &&
    itemCotizadoEnPantalla &&
    !contieneRepuestoRealOCodigo(textoBruto, principalSub.tokensRepuesto)
      ? formatearNombreProductoParaVehiculoCliente(itemCotizadoEnPantalla.nombre)
      : principalSub.resumenRepuesto;
  const categoria = principalSub.categoria;

  // ─── PASO 4: EVALUACIÓN DE LA CASCADA (SOPORTA STOCK PARCIAL MULTI-ÍTEM) ──
  const candidatoParaEvaluarDuda =
    candidatosEncontradosGlobal[0] || carritoActual[carritoActual.length - 1] || null;
  const dudaTecnica = detectarDudaTecnicaEscalamiento(
    textoCombinado,
    Boolean(fotoUrl),
    candidatoParaEvaluarDuda
  );
  const medidaPreguntada = (textoCombinado.toUpperCase().match(/\b(\d{2,3}\s*MM)\b/) || [])[1] || '';
  const yaResueltoEnMemoria =
    reglasAplicadasGlobal.length > 0 &&
    (!medidaPreguntada ||
      reglasAplicadasGlobal.some((r) =>
        String(r.explicacionExperta || '')
          .toUpperCase()
          .includes(medidaPreguntada.replace(/\s+/g, ''))
      ));

  let accionTomada = 'cotizacion_directa';
  if (modoForzado === 'forzar_escalamiento' || clasificacion.forzarEscalamientoSobreCotizado) {
    accionTomada = 'escalamiento_experto';
  } else if (modoForzado === 'forzar_mesa_wsp') {
    accionTomada = 'mesa_whatsapp_viva';
  } else if (dudaTecnica.requiereValidacionExperta && !yaResueltoEnMemoria) {
    accionTomada = 'escalamiento_experto';
  } else if (candidatosEncontradosGlobal.length > 0 && subConsultasSinStock.length > 0) {
    // MEJORA LUNA (Casos C01, C08, C12, C51): Stock parcial en pedido múltiple
    accionTomada = 'cotizacion_parcial_con_mesa_wsp';
  } else if (candidatosEncontradosGlobal.length === 0 && !yaResueltoEnMemoria) {
    accionTomada = 'mesa_whatsapp_viva';
  }

  const now = new Date().toISOString();
  let escalamientoCreado = null;
  let solicitudWspCreada = null;
  let respuestaTexto = '';

  const etiquetaVehiculo = vehiculo
    ? `${vehiculo.marca} ${vehiculo.modelo || ''} ${vehiculo.anio ? `(${vehiculo.anio})` : ''}${
        vehiculo.motor ? ` · Motor ${vehiculo.motor}` : ''
      }${vehiculo.patente ? ` [Patente ${vehiculo.patente}]` : ''}${
        vehiculo.vin ? ` · VIN ${vehiculo.vin}` : ''
      }`.trim()
    : 'Vehículo en consulta';

  // Agente 1: Perfilar urgencia y comuna del cliente si la mencionó en este turno
  const perfilCliente = perfilarNecesidadYComunaCliente({
    textoCliente: textoBruto,
    sesion,
  });
  if (perfilCliente.comunaCliente && !sesion.comunaCliente) {
    sesion.comunaCliente = perfilCliente.comunaCliente;
  }

  const esVehiculoIncompletoSinModelo = Boolean(
    !vehiculo || (!vehiculo.modelo && !vehiculo.patente)
  );
  const esOpcionesPorModeloSinModeloEspecifico = Boolean(
    vehiculo?.marca &&
      vehiculo.marca !== 'MULTIMARCA' &&
      !vehiculo?.modelo &&
      !vehiculo?.patente &&
      candidatosEncontradosGlobal.length >= 1 &&
      subConsultas.length === 1
  );
  const esVariantesEmpatadasSinElegir = Boolean(
    hayVariantesEmpatadasGlobal &&
      candidatosEncontradosGlobal.length > 1 &&
      !esOpcionesPorModeloSinModeloEspecifico
  );

  // Agente 6: Evaluar si el cliente está sumando un repuesto adicional sobre un carrito previo.
  // Si hay variantes empatadas de la misma pieza (Fase 0.1), NO entran al carrito hasta que el cliente elija una.
  const fusionAgente6 = fusionarPedidoAdicionalEnCarrito({
    textoCliente: textoBruto,
    carritoPrevio: carritoActual,
    nuevosCandidatos: candidatosEncontradosGlobal,
  });
  if (
    candidatosEncontradosGlobal.length > 0 &&
    !clasificacion.forzarEscalamientoSobreCotizado &&
    !esOpcionesPorModeloSinModeloEspecifico &&
    !esVariantesEmpatadasSinElegir
  ) {
    carritoActual = fusionAgente6.carritoConsolidado;
  }

  const totalCarritoConIva = carritoActual.reduce(
    (acc, it) => acc + Number(it.precioVentaConIva || 0) * Number(it.cantidad || 1),
    0
  );
  const linksCarroCotizacion = construirLinksCarroWooCommerce(carritoActual);

  const notaRespuestasPrevias =
    respuestasVivas.length > 0
      ? `🔔 **Actualización en vivo de tu consulta anterior:** Confirmamos **${respuestasVivas[0].repuesto}** (\`${respuestasVivas[0].skuPublicoFrp}\`) a **$${respuestasVivas[0].precioVentaConIva.toLocaleString('es-CL')} IVA inc.**\n\n`
      : '';

  // ─── RAMA A: COTIZACIÓN DIRECTA (ORQUESTADA CON AGENTES 2, 3 Y 6) ──────────
  if (accionTomada === 'cotizacion_directa') {
    const notaAprendida =
      reglasAplicadasGlobal.length > 0
        ? `\n\n🧠 **Nota Técnica:** ${sanitizarMensajeHaciaClienteFinal(reglasAplicadasGlobal[0].explicacionExperta)}`
        : '';

    if (candidatosEncontradosGlobal.length > 0) {
      respuestaTexto = redactarCotizacionOrquestada({
        etiquetaVehiculo,
        candidatosNuevos: candidatosEncontradosGlobal,
        carritoConsolidado: carritoActual,
        esPedidoAdicional:
          fusionAgente6.esPedidoAdicional &&
          !esOpcionesPorModeloSinModeloEspecifico &&
          !esVariantesEmpatadasSinElegir,
        urlCarroUnificado: linksCarroCotizacion?.urlCarroUnificado || null,
        notaRespuestasPrevias,
        notaAprendida,
        comunaCliente: infoEntrega.comunaDetectada?.nombre || sesion.comunaCliente || null,
        esOpcionesPorModeloSinModeloEspecifico,
        marcaVehiculo: vehiculo?.marca || '',
        motorVehiculo: vehiculo?.motor || '',
        ultimaIngestaOrigenAiloo,
        ultimaSincronizacionCatalogo,
        ahoraMs: ahoraMsEfectivo,
        mapTraslado: mapTrasladoEfectivo,
      });
    } else if (reglasAplicadasGlobal.length > 0) {
      const r = reglasAplicadasGlobal[0];
      const conIva = Math.round(r.precioVentaFrp || 0);
      const nombreLimpioRegla = formatearNombreProductoParaVehiculoCliente(r.nombreRepuesto);
      respuestaTexto =
        `${notaRespuestasPrevias}¡Lo encontré! 🚗 Compatible con tu **${etiquetaVehiculo}**:\n\n` +
        `• **${nombreLimpioRegla}** (\`${r.skuPublicoFrp}\`)${
          r.precioVentaFrp > 0
            ? ` — **$${conIva.toLocaleString('es-CL')} IVA inc.**`
            : ''
        }\n🧠 **Detalle:** ${sanitizarMensajeHaciaClienteFinal(r.explicacionExperta)}\n\n` +
        `¿Lo necesitas para **retiro en nuestra sucursal de La Florida** o prefieres **despacho a domicilio / región**?`;
    }
  }

  // ─── RAMA B: ESCALAMIENTO EXPERTO AUTOMÁTICO CON ENRUTAMIENTO POR ORIGEN (AGENTE 2) ──
  // REGLA DE TRES CANALES:
  //   1. Si el producto es de Soluparts -> se carga en Soluparts (`soluparts-mostrador-prod.soluparts.escalamientos`).
  //   2. Si el producto es de otro proveedor con Portal ERP -> se carga en el Portal ERP de ese proveedor (`tipoDestino = 'proveedor_local'`, `proveedorId`).
  //   3. Si es una cotización de un tercero por WSP de la Mesa de Abastecimiento -> se traspasa el escalamiento por WhatsApp desde el +56950960294 a esos números específicos.
  if (accionTomada === 'escalamiento_experto') {
    const mejorCandidato =
      (clasificacion.forzarEscalamientoSobreCotizado && itemCotizadoEnPantalla) ||
      candidatosEncontradosGlobal[0] ||
      carritoActual[carritoActual.length - 1] ||
      carritoActual[0] ||
      null;
    const rutaEscalamiento = resolverRutaEscalamientoAgente2({
      mejorCandidato,
      solicitudesWspAbiertas: sesion.solicitudesWspAbiertas || [],
    });

    // Deduplicación anti-spam (Mejora C25/C36 Luna): si ya existe un escalamiento abierto en la sesión para el mismo repuesto/vehículo
    // y no es un nuevo requerimiento de confirmación explícita ni ya fue respondido, reutilizarlo
    const existente =
      !clasificacion.forzarEscalamientoSobreCotizado && respuestasVivas.length === 0
        ? (sesion.escalamientosAbiertos || []).find(
            (e) =>
              e.resumenRepuesto === resumenRepuesto &&
              (e.patente || '') === (vehiculo?.patente || '')
          )
        : null;

    if (existente) {
      escalamientoCreado = existente;
      respuestaTexto =
        `⏳ Estamos validando con nuestros proveedores internos para tu **${etiquetaVehiculo}**; apenas tengamos confirmado tu repuesto te avisaremos por este mismo WhatsApp.`;
    } else if (rutaEscalamiento.canalEscalamiento === 'traspaso_wsp_mesa') {
      // Canal 3: Cotización de un tercero por WhatsApp de la Mesa de Abastecimiento -> Traspasar el escalamiento por WhatsApp a esos números específicos
      const ticketRef = `ESC-WSP-${Math.floor(1000 + Math.random() * 9000)}`;
      const dudaLimpia = sanitizarTextoParaProveedor(textoCliente || transcripcionAudio || dudaTecnica.motivo);
      const provSnap = await db.collection(COLECCION_PROVEEDORES).get();
      const todosProveedores = provSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((p) => p.activo !== false && p.canalWspActivo === true && p.telefono);

      // Si había una solicitud WSP activa o el producto temporal indica el proveedorId, usar esos números específicos; si no, seleccionar el Top 3 de la Mesa WSP
      let destinatariosWsp = [];
      if (mejorCandidato?.proveedorId) {
        destinatariosWsp = todosProveedores.filter((p) => p.id === mejorCandidato.proveedorId);
      }
      if (destinatariosWsp.length === 0 && Array.isArray(sesion.solicitudesWspAbiertas) && sesion.solicitudesWspAbiertas.length > 0) {
        const ultSolId = sesion.solicitudesWspAbiertas[sesion.solicitudesWspAbiertas.length - 1]?.id;
        if (ultSolId) {
          const solDoc = await db.collection(COLECCION_SOLICITUDES_WSP).doc(ultSolId).get().catch(() => null);
          if (solDoc?.exists) {
            const contactos = solDoc.data()?.proveedoresContactados || [];
            destinatariosWsp = contactos
              .filter((c) => c.telefono)
              .map((c) => ({ id: c.proveedorId, nombre: c.proveedorNombre, telefono: c.telefono }));
          }
        }
      }
      if (destinatariosWsp.length === 0) {
        destinatariosWsp = seleccionarTop3ProveedoresMesaWsp({
          proveedores: todosProveedores,
          marcaVehiculo: vehiculo?.marca || '',
          categoriaRepuesto: categoria || '',
          comunaCliente: sesion.comunaCliente || '',
        });
      }

      const textoTraspasoWsp =
        `Estimado, sobre ${mejorCandidato?.nombre || resumenRepuesto} para ${etiquetaVehiculo}, necesitamos confirmar un detalle técnico: "${dudaLimpia}". ¿Me confirmas por favor si aplica?`;

      for (const dest of destinatariosWsp) {
        if (!dest.telefono) continue;
        await enviarMensajeMesaAbastecimientoWhatsapp({
          telefonoDestino: dest.telefono,
          texto: textoTraspasoWsp,
        }).catch(() => null);
      }

      escalamientoCreado = {
        id: ticketRef,
        ticketRef,
        destino: `WhatsApp Proveedores Mesa (${destinatariosWsp.map((d) => d.nombre).join(', ') || '+56950960294'})`,
        candidatoSku: mejorCandidato?.skuPublicoFrp || '',
        resumenRepuesto,
        patente: vehiculo?.patente || '',
      };

      respuestaTexto =
        `🚗 Ya le traspasamos tu consulta técnica directamente por WhatsApp al proveedor especialista para tu **${etiquetaVehiculo}**. Apenas nos confirme te avisamos por aquí.`;
    } else {
      // Canal 1 (Soluparts -> soluparts-mostrador-prod.soluparts.escalamientos) o Canal 2 (Otro proveedor ERP -> su propio Portal Proveedor)
      const esNodoSoluparts = rutaEscalamiento.canalEscalamiento === 'nodo_soluparts';
      const nodoAilooId = esNodoSoluparts ? 'soluparts' : null;
      const ticketRef = `ESC-${Math.floor(100000 + Math.random() * 900000)}`;
      const mensajeSanitizado = sanitizarTextoParaProveedor(textoCliente || transcripcionAudio);
      const audioSanitizado = sanitizarTextoParaProveedor(transcripcionAudio || '');
      const motivoSanitizado = sanitizarTextoParaProveedor(
        dudaTecnica.motivo ||
          `Confirmar compatibilidad técnica exacta de ${resumenRepuesto} para ${etiquetaVehiculo}`
      );

      const historialPrevio = Array.isArray(sesion.mensajes) ? sesion.mensajes.slice(-6) : [];
      const formatearHora = (iso) => {
        try {
          return new Date(iso || Date.now()).toLocaleTimeString('es-CL', {
            hour: '2-digit',
            minute: '2-digit',
          });
        } catch {
          return '';
        }
      };
      const historialConversacion = [
        ...historialPrevio.map((m) => ({
          hora: formatearHora(m.creadoEn),
          rol: m.rol === 'cliente' ? 'cliente' : 'agente',
          autor: m.rol === 'cliente' ? 'Cliente' : 'Asistente',
          texto: sanitizarTextoParaProveedor(m.texto || ''),
          envioFoto: Boolean(m.fotoUrl),
        })),
        {
          hora: formatearHora(now),
          rol: 'cliente',
          autor: 'Cliente',
          texto: mensajeSanitizado,
          envioFoto: Boolean(fotoUrl),
        },
      ];

      const nuevoEsc = {
        ticketRef,
        sesionAgenteId: sesion.id,
        clienteTelefono: sesion.clienteTelefono || '',
        clienteNombre: sesion.clienteNombre || '',
        solicitante: 'Consulta Técnica Mostrador',
        canalOrigen: sesion.canal === 'web_cliente' ? 'web' : 'whatsapp',
        estado: 'pendiente',
        prioridad: 'alta',
        tipoDestino: esNodoSoluparts ? 'nodo_ailoo' : 'proveedor_local',
        nodoAilooId,
        datasetDestino: esNodoSoluparts
          ? 'soluparts-mostrador-prod.soluparts.escalamientos'
          : null,
        proveedorId: esNodoSoluparts ? 'soluparts' : rutaEscalamiento.proveedorId,
        proveedorNombre: esNodoSoluparts
          ? 'Soluparts (Ailoo Enterprise)'
          : rutaEscalamiento.proveedorNombre,
        patente: vehiculo?.patente || '',
        vinVehiculo: vehiculo?.vin || '',
        marcaVehiculo: vehiculo?.marca || 'POR CONFIRMAR',
        modeloVehiculo: vehiculo?.modelo || '',
        anioVehiculo: vehiculo?.anio ? String(vehiculo.anio) : '',
        motorVehiculo: vehiculo?.motor || '',
        mensajeCliente: mensajeSanitizado,
        transcripcionAudio: audioSanitizado,
        imagenUrl: fotoUrl || '',
        fotoMuestraUrl: fotoUrl || '',
        pistaGemini: fotoUrl ? (audioSanitizado || motivoSanitizado) : '',
        historialConversacion,
        motivoEscalamiento: motivoSanitizado,
        candidatoInventarioId: mejorCandidato?.id || null,
        candidatoCodigo: mejorCandidato?.codigoInterno || '',
        candidatoNombre: mejorCandidato?.nombre || resumenRepuesto,
        precioCostoProveedor: Number(mejorCandidato?.precioCostoProveedor || 0),
        creadoEn: now,
        actualizadoEn: now,
      };

      const escRef = await db.collection(COLECCION_ESCALAMIENTOS).add(nuevoEsc);

      if (esNodoSoluparts) {
        await despacharEscalamientoANodoAiloo(
          {
            id: 'soluparts',
            projectId: 'soluparts-mostrador-prod',
            datasetId: 'soluparts',
            tablaEscalamientos: 'escalamientos',
          },
          { id: escRef.id, ...nuevoEsc }
        ).catch(() => null);
      }

      escalamientoCreado = {
        id: escRef.id,
        ticketRef,
        destino: nuevoEsc.datasetDestino || nuevoEsc.proveedorNombre,
        candidatoSku: mejorCandidato?.skuPublicoFrp || '',
        resumenRepuesto,
        patente: vehiculo?.patente || '',
      };

      if (clasificacion.forzarEscalamientoSobreCotizado && mejorCandidato) {
        const nomCortoEsc = formatearNombreProductoParaVehiculoCliente(mejorCandidato.nombre);
        respuestaTexto =
          `🔍 **¡Muy buena observación!** Ya escalé tu consulta técnica a **mostrador / bodega** (Ticket \`${ticketRef}\`) para verificar físicamente en la pieza **${nomCortoEsc}** (\`${mejorCandidato.skuPublicoFrp}\`) el detalle que me indicas con tu **${etiquetaVehiculo}**.\n` +
          `⏳ Apenas me confirmen desde bodega te aviso por este mismo WhatsApp.`;
      } else if (candidatosEncontradosGlobal.length > 0) {
        const cotizacionBase = redactarCotizacionOrquestada({
          etiquetaVehiculo,
          candidatosNuevos: candidatosEncontradosGlobal,
          carritoConsolidado: carritoActual,
          esPedidoAdicional: fusionAgente6.esPedidoAdicional,
          urlCarroUnificado: linksCarroCotizacion?.urlCarroUnificado || null,
          notaRespuestasPrevias,
          notaAprendida: '',
          comunaCliente: infoEntrega.comunaDetectada?.nombre || sesion.comunaCliente || null,
          ultimaIngestaOrigenAiloo,
          ultimaSincronizacionCatalogo,
          ahoraMs: ahoraMsEfectivo,
        });
        respuestaTexto =
          `${cotizacionBase}\n\n` +
          `🔍 **Validación física en mostrador (Ticket \`${ticketRef}\`):** Además, dejé escalada tu especificación técnica a **bodega / mostrador** para confirmar el calce físico exacto con tu **${etiquetaVehiculo}**; apenas me respondan te aviso por este mismo WhatsApp.`;
      } else {
        respuestaTexto =
          `🚗 Identifiqué tu **${etiquetaVehiculo}**. Estamos validando con nuestros proveedores internos (Ticket \`${ticketRef}\`) para confirmarte el repuesto exacto; apenas lo encontremos te lo confirmaremos por este mismo WhatsApp.`;
      }
    }
  }

  // ─── RAMA C Y D: SIN STOCK DIRECTO -> PREGUNTAR AL CLIENTE SI DESEA QUE BUSQUEMOS CON PROVEEDORES LOCALES ─
  let confirmacionMesaWspPendienteNueva = null;
  if (accionTomada === 'mesa_whatsapp_viva' || accionTomada === 'cotizacion_parcial_con_mesa_wsp') {
    const faltantes =
      accionTomada === 'cotizacion_parcial_con_mesa_wsp' && subConsultasSinStock.length > 0
        ? subConsultasSinStock
        : subConsultas;
    const resumenFaltantes = faltantes.map((f) => f.resumenRepuesto).join(' + ');

    // Si es disparo manual forzado desde el simulador (`forzar_mesa_wsp`), enviar directo;
    // en conversación real (`auto`), primero preguntar al cliente si puede esperar y quiere que busquemos con proveedores locales.
    if (modoForzado === 'forzar_mesa_wsp') {
      const provSnap = await db.collection(COLECCION_PROVEEDORES).get();
      const proveedores = provSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((p) => p.activo !== false && p.canalWspActivo !== false && p.telefono);

      const seleccionados = seleccionarTop3ProveedoresMesaWsp({
        proveedores,
        marcaVehiculo: vehiculo?.marca || '',
        categoriaRepuesto: categoria || '',
        comunaCliente: sesion.comunaCliente || '',
      });

      const codigoSolicitud = `WSP-${Math.floor(1000 + Math.random() * 9000)}`;
      const repuestoTexto = `${resumenFaltantes} ${vehiculo?.marca || ''} ${vehiculo?.modelo || ''}`.trim();
      const proveedoresContactados = [];

      for (const p of seleccionados) {
        const mensajeEnviado = construirMensajeSalidaWsp({
          marcaVehiculo: vehiculo?.marca || '',
          modeloVehiculo: vehiculo?.modelo || '',
          anioVehiculo: vehiculo?.anio || '',
          motorVehiculo: vehiculo?.motor || '',
          patente: vehiculo?.patente || '',
          vin: vehiculo?.vin || '',
          repuestoBuscado: resumenFaltantes,
        });

        const envioReal = await enviarMensajeMesaAbastecimientoWhatsapp({
          telefonoDestino: p.telefono,
          texto: mensajeEnviado,
        }).catch(() => null);

        proveedoresContactados.push({
          proveedorId: p.id,
          proveedorNombre: p.nombre,
          contacto: p.contacto || 'Mesón WhatsApp',
          telefono: p.telefono,
          especialidad: p.categoria || p.especialidad || 'Multimarca',
          especialidadMarcas: p.marcas || p.marcasVehiculo || p.marcasEspecialidad || ['MULTIMARCA'],
          marcasVehiculo: p.marcas || p.marcasVehiculo || [],
          estadoContacto: 'enviado',
          modoEnvio: envioReal?.enviado ? 'meta_cloud_api_live' : 'simulacion_meta_local',
          metaMessageId: envioReal?.metaMessageId || `wamid.AUTO.${Date.now()}`,
          mensajeEnviado,
          enviadoEn: now,
          respondidoEn: null,
        });
      }

      const nuevaSolWsp = {
        codigoSolicitud,
        sesionAgenteId: sesion.id,
        clienteTelefonoReal: sesion.clienteTelefono || '',
        comunaCliente: sesion.comunaCliente || null,
        urgenciaCliente: perfilCliente.urgencia || 'normal',
        solicitante: 'FácilRepuestos SpA (Adquisiciones B2B)',
        estado: 'esperando_respuestas',
        canalCliente: sesion.canal === 'web_cliente' ? 'web' : 'whatsapp',
        clienteNombre: 'FácilRepuestos SpA (Identidad de Cliente Protegida)',
        clienteTelefono: 'CONFIDENCIAL-FRP',
        patente: vehiculo?.patente || '',
        vin: vehiculo?.vin || '',
        marcaVehiculo: vehiculo?.marca || 'POR CONFIRMAR',
        modeloVehiculo: vehiculo?.modelo || '',
        anioVehiculo: vehiculo?.anio || null,
        motorVehiculo: vehiculo?.motor || '',
        categoriaRepuesto: categoria,
        repuestoBuscado: repuestoTexto,
        codigoReferencia: '',
        notasAdicionales: `Solicitud B2B FácilRepuestos`,
        margenPct: 28,
        escalamientoOrigenId: null,
        proveedoresContactados,
        ofertasRecibidas: [],
        ofertaGanadoraId: null,
        skuPublicoGenerado: null,
        inventarioCreadoId: null,
        conocimientoCreadoId: null,
        mensajeCotizacionCliente: '',
        createdAt: now,
        updatedAt: now,
      };

      const solRef = await db.collection(COLECCION_SOLICITUDES_WSP).add(nuevaSolWsp);
      solicitudWspCreada = {
        id: solRef.id,
        codigoSolicitud,
        proveedoresContactados: proveedoresContactados.map((p) => p.proveedorNombre),
        resumenRepuesto: resumenFaltantes,
        patente: vehiculo?.patente || '',
      };
      respuestaTexto = `¡Perfecto! 👍 Ya lo estamos buscando con nuestros proveedores locales para tu **${etiquetaVehiculo}**. Apenas nos confirmen te enviamos la mejor oferta por aquí.`;
    } else {
      // Guardar pendiente de confirmación del cliente antes de disparar a la Mesa de Abastecimiento
      confirmacionMesaWspPendienteNueva = {
        resumenFaltantes,
        categoria,
        vehiculo,
        etiquetaVehiculo,
        creadoEn: now,
      };

      if (accionTomada === 'cotizacion_parcial_con_mesa_wsp') {
        let algunItemParcialDesactualizadoMas12h = false;
        const lineasDisponibles = candidatosEncontradosGlobal.map((c) => {
          const nomLimpio = formatearNombreProductoParaVehiculoCliente(c.nombre);
          const stockReal = Math.max(1, Number(c.stock || 1));
          const txtUnidades =
            stockReal === 1 ? '1 unidad disponible (¡última unidad!)' : `${stockReal} unidades disponibles`;
          const frescura = calcularFrescuraStockItem(c, {
            ultimaIngestaOrigenAiloo,
            ultimaSincronizacionCatalogo,
            ahoraMs: ahoraMsEfectivo,
          });
          if (frescura.requiereConfirmacionEquipo) {
            algunItemParcialDesactualizadoMas12h = true;
          }
          const lineaStock = frescura.construirLineaStock({ txtUnidades });
          return `• **${nomLimpio}** (\`${c.skuPublicoFrp}\`) — **$${c.precioVentaConIva.toLocaleString(
            'es-CL'
          )} IVA inc.**\n${lineaStock}  👉 Ver y comprar en tienda: ${c.urlProductoWoo}`;
        });
        const introParcial = algunItemParcialDesactualizadoMas12h
          ? `¡Lo encontré en catálogo! 🚗 Para tu **${etiquetaVehiculo}** tenemos registrado (sujeto a confirmación con nuestro equipo):\n\n`
          : `¡Lo encontré! 🚗 Para tu **${etiquetaVehiculo}** tenemos disponible:\n\n`;
        const notaRetiroParcial = construirNotaPlazoRetiroTraslado({
          itemsEvaluar: candidatosEncontradosGlobal,
          mapTraslado: mapTrasladoEfectivo,
        });
        respuestaTexto =
          `${introParcial}` +
          `${lineasDisponibles.join('\n')}${notaRetiroParcial}\n\n` +
          `Sobre **${resumenFaltantes}**, no lo tenemos en stock en este momento. ¿Te parece si lo buscamos con proveedores locales y te enviamos la mejor oferta?`;
      } else {
        const notaCarritoPrevioActivo =
          carritoActual.length > 0
            ? `\n_(Mantenemos en tu cotización ${carritoActual
                .map(
                  (it) =>
                    `**${formatearNombreProductoParaVehiculoCliente(it.nombre)}** (\`${it.skuPublicoFrp}\` — **$${Number(
                      it.precioVentaConIva || 0
                    ).toLocaleString('es-CL')} IVA inc.**)`
                )
                .join(' y ')} que ya teníamos listo)_`
            : '';
        respuestaTexto =
          `En este momento no tenemos **${resumenFaltantes}** para tu **${etiquetaVehiculo}** en stock.${notaCarritoPrevioActivo}\n\n¿Te parece si buscamos **${resumenFaltantes}** con nuestros proveedores locales y te enviamos la mejor oferta?`;
      }
    }
  }

  // Si en este turno se escaneó un padrón o foto de repuesto con IA, confirmar explícitamente al inicio lo que Repuestín leyó de la imagen
  if (vehiculoFotoEfectivo) {
    const encabezadoPadron = `📋 **¡Escaneé el documento de tu vehículo!** Identifiqué: **${etiquetaVehiculo}** (confírmame si algún dato difiere).\n\n`;
    if (respuestaTexto && !respuestaTexto.includes('Escaneé')) {
      respuestaTexto = `${encabezadoPadron}${respuestaTexto}`;
    }
  } else if (fotoUrl && lecturaFotoEfectiva && respuestaTexto && !respuestaTexto.includes('Analicé')) {
    respuestaTexto = `📸 **Revisé tu foto y veo:** ${lecturaFotoEfectiva}.\n\n${respuestaTexto}`;
  }

  // Registrar automáticamente en el CRM WhatsApp (Teléfono + Patente + Vehículo + Repuestos)
  await registrarLeadCrmWhatsapp({
    sesion,
    vehiculo,
    subConsultas,
    candidatos: candidatosEncontradosGlobal,
  });

  if (accionTomada === 'cotizacion_directa' && respuestaTexto) {
    respuestaTexto = await redactarRespuestaConGeminiLuna({
      textoCliente: textoBusquedaEfectivo,
      historialMensajes: sesion.mensajes || [],
      contextoSituacion: `COTIZACIÓN DIRECTA CONFIRMADA EN CATÁLOGO PARA ${etiquetaVehiculo}:\n${respuestaTexto}`,
      skusPermitidos: [
        ...candidatosEncontradosGlobal.map((c) => c.skuPublicoFrp),
        ...reglasAplicadasGlobal.map((r) => r.skuPublicoFrp),
      ].filter(Boolean),
      respuestaFallback: respuestaTexto,
      intencion: 'BUSQUEDA_CATALOGO',
      tieneNotaTecnica: reglasAplicadasGlobal.length > 0,
    });
  }

  if (sufijoCompraPausada) {
    respuestaTexto = `${respuestaTexto}${sufijoCompraPausada}`;
  }

  // Nunca usar tilde en facilrepuestos.cl para evitar error DNS (xn--fcilrepuestos-edb.cl) al hacer clic
  respuestaTexto = String(respuestaTexto || '').replace(/f[áa]cilrepuestos\.cl/gi, 'facilrepuestos.cl');

  const escalamientosAbiertos = [...(sesion.escalamientosAbiertos || [])];
  if (escalamientoCreado && !escalamientosAbiertos.some((e) => e.id === escalamientoCreado.id)) {
    escalamientosAbiertos.push(escalamientoCreado);
  }

  const solicitudesWspAbiertas = [...(sesion.solicitudesWspAbiertas || [])];
  if (solicitudWspCreada && !solicitudesWspAbiertas.some((w) => w.id === solicitudWspCreada.id)) {
    solicitudesWspAbiertas.push(solicitudWspCreada);
  }

  return {
    vehiculoDetectado: vehiculo,
    carritoCotizado: carritoActual,
    totalCarritoConIva,
    variantesPendientesEleccion: esVariantesEmpatadasSinElegir
      ? candidatosEncontradosGlobal
      : null,
    variantesPendientesConservar1TurnoConsumido: false,
    comunaCliente: sesion.comunaCliente || null,
    modalidadEntrega: sesion.modalidadEntrega || null,
    pedidoActivo: sesion.pedidoActivo || null,
    flujoCompra: estadoFlujoCompra,
    repuestoPendienteContexto:
      esOpcionesPorModeloSinModeloEspecifico || esVehiculoIncompletoSinModelo
        ? {
            tokensRepuesto: principalSub.tokensRepuesto,
            resumenRepuesto: principalSub.resumenRepuesto,
            textoOriginal: textoBusquedaEfectivo,
          }
        : null,
    confirmacionMesaWspPendiente: confirmacionMesaWspPendienteNueva,
    escalamientosAbiertos,
    solicitudesWspAbiertas,
    respuestaTexto,
    trazaCascada: {
      accionTomada,
      intencionConversacional: 'BUSQUEDA_CATALOGO',
      vehiculoDetectado: vehiculo,
      nluGemini: nluGeminiCrudo,
      geminiDisponible: geminiDisponibleTurno,
      subConsultasDetectadas: subConsultas.map((s) => s.resumenRepuesto),
      conteoFilasTrasFiltroVehiculo: trazaBusquedaPorSub[0]?.conteoFilasTrasFiltroVehiculo ?? 0,
      conteoFilasTrasFiltroPalabras: trazaBusquedaPorSub[0]?.conteoFilasTrasFiltroPalabras ?? 0,
      top10Scoring: trazaBusquedaPorSub[0]?.top10Scoring || [],
      salidaSeleccionGemini: trazaBusquedaPorSub[0]?.salidaSeleccionGemini || null,
      salidaCerebroLuna: trazaBusquedaPorSub[0]?.salidaCerebroLuna || null,
      trazaBusquedaPorSub,
      reglasConocimientoAplicadas: reglasAplicadasGlobal,
      candidatosInventario: candidatosEncontradosGlobal,
      totalCarritoConIva,
      carroWooCommerce: linksCarroCotizacion,
      escalamientoCreado,
      solicitudWspCreada,
    },
  };
}

// Corte para limpiar todos los históricos y pruebas previas a esta actualización
const CORTE_LIMPIEZA_HISTORICOS_MS = Date.parse('2026-11-17T02:45:00.000Z');
const VENTANA_ACTIVA_24H_MS = 7 * 24 * 60 * 60 * 1000;

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/agente-omnicanal/sesiones
// Lista las conversaciones activas de WhatsApp (< 24 horas y no cerradas con ✕).
// Las conversaciones cerradas con ✕ o con más de 24 horas pasan solo a estadística,
// y cualquier sesión antigua de canal web se elimina.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/sesiones', async (req, res, next) => {
  try {
    await asegurarDatosInicialesAgente();
    const snap = await db.collection(COLECCION_SESIONES_AGENTE).get();
    const ahoraMs = Date.now();

    const sesionesActivas = [];
    let totalHistoricasWsp = 0;
    let cerradasOPasadas24h = 0;

    for (const d of snap.docs) {
      const data = d.data() || {};
      const id = d.id;

      // Eliminar por completo sesiones antiguas de prueba web (solo atendemos por Repuestín vía WSP)
      if (data.canal === 'web_cliente' || id === 'ses-omni-demo-porter' || id.startsWith('ses-omni-demo')) {
        db.collection(COLECCION_SESIONES_AGENTE).doc(id).delete().catch(() => null);
        continue;
      }

      totalHistoricasWsp += 1;
      const msgs = Array.isArray(data.mensajes) ? data.mensajes : [];
      const ultimoMsgCreadoEn = msgs.length > 0 ? msgs[msgs.length - 1]?.creadoEn : null;
      const ultimaActividadIso = ultimoMsgCreadoEn || data.updatedAt || data.createdAt || '';
      const updatedMs = Date.parse(ultimaActividadIso) || Date.parse(data.updatedAt || data.createdAt || '') || 0;

      // Si es anterior al corte de limpieza de históricos o tiene más de 24h o fue cerrada con ✕:
      // desaparece de la bandeja activa y queda únicamente como estadística
      const esHistoricoPrevio = updatedMs > 0 && updatedMs < CORTE_LIMPIEZA_HISTORICOS_MS;
      const supero24Horas = updatedMs > 0 && ahoraMs - updatedMs > VENTANA_ACTIVA_24H_MS;
      const fueCerradaConX = Boolean(data.archivadaEnBandeja) || data.estado === 'archivada';

      if (esHistoricoPrevio || supero24Horas || fueCerradaConX) {
        cerradasOPasadas24h += 1;
        if (esHistoricoPrevio && !data.archivadaEnBandeja) {
          db.collection(COLECCION_SESIONES_AGENTE)
            .doc(id)
            .set({ archivadaEnBandeja: true, estado: 'archivada' }, { merge: true })
            .catch(() => null);
        }
        continue;
      }

      sesionesActivas.push({
        id,
        ...data,
        ultimaActividadEn: ultimaActividadIso,
        _tsOrden: updatedMs,
        canal: data.canal || 'whatsapp_meta_cloud',
      });
    }

    sesionesActivas.sort((a, b) => (b._tsOrden || 0) - (a._tsOrden || 0));

    res.json({
      success: true,
      data: {
        sesiones: sesionesActivas,
        estadisticasHistoricas: {
          totalHistoricasWsp,
          cerradasOPasadas24h,
          activasEnBandeja: sesionesActivas.length,
        },
        padronDemoPatentes: Object.values(PADRON_PATENTES_DEMO),
      },
    });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/agente-omnicanal/sesiones/limpiar-historicos
// Limpia todas las conversaciones actuales de la bandeja (las pasa a estadística
// y elimina cualquier sesión de prueba web).
// ─────────────────────────────────────────────────────────────────────────────
router.post('/sesiones/limpiar-historicos', async (req, res, next) => {
  try {
    const snap = await db.collection(COLECCION_SESIONES_AGENTE).get();
    let archivadas = 0;
    let eliminadasWeb = 0;

    for (const d of snap.docs) {
      const data = d.data() || {};
      if (data.canal === 'web_cliente' || d.id.startsWith('ses-omni-demo')) {
        await db.collection(COLECCION_SESIONES_AGENTE).doc(d.id).delete();
        eliminadasWeb += 1;
      } else if (!data.archivadaEnBandeja) {
        await db
          .collection(COLECCION_SESIONES_AGENTE)
          .doc(d.id)
          .set({ archivadaEnBandeja: true, estado: 'archivada' }, { merge: true });
        archivadas += 1;
      }
    }

    res.json({
      success: true,
      data: { archivadas, eliminadasWeb },
    });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/agente-omnicanal/sesiones/:id/archivar
// Quita una conversación de la lista activa (botón ✕) dejándola solo para estadística
// ─────────────────────────────────────────────────────────────────────────────
router.post('/sesiones/:id/archivar', async (req, res, next) => {
  try {
    const { id } = req.params;
    const docRef = db.collection(COLECCION_SESIONES_AGENTE).doc(id);
    await docRef.set(
      {
        archivadaEnBandeja: true,
        estado: 'archivada',
        archivadaEn: new Date().toISOString(),
      },
      { merge: true }
    );
    res.json({
      success: true,
      data: { id, archivadaEnBandeja: true },
    });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/agente-omnicanal/sesiones
// Crea una nueva sesión de cliente (100% WhatsApp-First)
// ─────────────────────────────────────────────────────────────────────────────
router.post('/sesiones', async (req, res, next) => {
  try {
    if (process.env.ALLOW_TEST_OVERRIDES !== '1') {
      return res.status(403).json({
        success: false,
        error: 'Creación manual de sesiones de prueba deshabilitada en producción',
      });
    }
    const {
      canal = 'whatsapp_cliente',
      clienteNombre = 'Cliente WhatsApp FácilRepuestos',
      clienteTelefono = '+56987654321',
      patenteInicial = '',
    } = req.body;

    const vehiculoContexto = patenteInicial
      ? await resolverVehiculoOmnicanal({ patenteInput: patenteInicial })
      : null;

    const now = new Date().toISOString();
    const nuevaSesion = {
      canal,
      clienteNombre: String(clienteNombre).trim() || 'Cliente FácilRepuestos',
      clienteTelefono: String(clienteTelefono).trim(),
      estado: 'activa',
      vehiculoContexto,
      carritoCotizado: [],
      comunaCliente: null,
      modalidadEntrega: null,
      flujoCompra: null,
      repuestoPendienteContexto: null,
      escalamientosAbiertos: [],
      solicitudesWspAbiertas: [],
      pedidoActivo: null,
      mensajes: [
        {
          id: `msg-${Date.now()}`,
          autor: 'agente_ia',
          texto: vehiculoContexto
            ? `¡Hola! 👋 Ya identifiqué tu **${vehiculoContexto.marca} ${vehiculoContexto.modelo} ${vehiculoContexto.anio || ''}** (Patente \`${vehiculoContexto.patente}\`). ¿Qué repuesto necesitas cotizar hoy?`
            : `¡Hola! 👋 Soy Repuestín, especialista de **facilrepuestos.cl**. Cuéntame qué repuesto buscas y la **patente** de tu vehículo (o marca, modelo y año) para revisarlo al tiro.`,
          creadoEn: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };

    const docRef = await db.collection(COLECCION_SESIONES_AGENTE).add(nuevaSesion);
    res.status(201).json({
      success: true,
      data: { id: docRef.id, ...nuevaSesion },
    });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/agente-omnicanal/sesiones/:id/control-humano
// Permite a un ejecutivo tomar el control de la conversación (pausa respuestas
// automáticas de Repuestín IA ante nuevos mensajes del cliente) o devolverle
// el control a Repuestín IA.
// ─────────────────────────────────────────────────────────────────────────────
router.post('/sesiones/:id/control-humano', async (req, res, next) => {
  try {
    const { id } = req.params;
    const {
      activo = true,
      ejecutivoNombre = 'Ejecutivo FácilRepuestos',
      comunaCliente,
      filtrarSkuCarrito,
      vehiculoContexto,
      actualizarMensajesLectura,
      escalamientosAbiertos,
      carritoCotizado: carritoCotizadoInput,
      solicitudesWspAbiertas,
    } = req.body || {};

    const docRef = db.collection(COLECCION_SESIONES_AGENTE).doc(id);
    const snap = await docRef.get();
    if (!snap.exists) {
      return res.status(404).json({ success: false, error: 'Sesión no encontrada' });
    }

    const sesion = { id: snap.id, ...snap.data() };
    const now = new Date().toISOString();
    const controlHumanoActivo = Boolean(activo);

    // Si toma el control humano y había un timer de 5s pendiente de Repuestín IA, cancelarlo
    if (controlHumanoActivo) {
      const bufferPendiente = BUFFERS_MENSAJES_WSP.get(id);
      if (bufferPendiente) {
        if (bufferPendiente.timer) clearTimeout(bufferPendiente.timer);
        if (typeof bufferPendiente.resolverEsperaPrevia === 'function') {
          bufferPendiente.resolverEsperaPrevia({ canceladoPorControlHumano: true });
        }
        BUFFERS_MENSAJES_WSP.delete(id);
      }
    }

    // Si en el historial quedó un mensaje de ejecutivo guardado por error como `autor: 'cliente'` (ej. "te hablaremos por privado..."),
    // reclasificarlo como `autor: 'agente_ia', esEjecutivoHumano: true`, enviarlo por WhatsApp si no había salido y quitar la auto-respuesta posterior de Repuestín al operador
    let mensajesCorregidos = Array.isArray(sesion.mensajes) ? [...sesion.mensajes] : [];
    const idxMsgEjecutivoComoCliente = mensajesCorregidos.findIndex(
      (m) =>
        m.autor === 'cliente' &&
        /\b(te\s+hablaremos\s+por\s+privado|danos\s+unos\s+minutos)\b/i.test(String(m.texto || ''))
    );
    if (idxMsgEjecutivoComoCliente >= 0) {
      const msgOrig = mensajesCorregidos[idxMsgEjecutivoComoCliente];
      mensajesCorregidos[idxMsgEjecutivoComoCliente] = {
        ...msgOrig,
        autor: 'agente_ia',
        esEjecutivoHumano: true,
        autorNombre: String(ejecutivoNombre || 'Repuestín · Ejecutivo en vivo').trim(),
      };
      // Si inmediatamente después hay una auto-respuesta de saludo de retoma de Repuestín provocada por ese mensaje, eliminarla
      const sigMsg = mensajesCorregidos[idxMsgEjecutivoComoCliente + 1];
      if (
        sigMsg &&
        sigMsg.autor === 'agente_ia' &&
        (sigMsg.trazaCascada?.intencionConversacional === 'SALUDO_RETOMA_CON_COTIZACION_PREVIA' ||
          /qu[eé]\s+bueno\s+tenerte\s+de\s+vuelta/i.test(String(sigMsg.texto || '')))
      ) {
        mensajesCorregidos.splice(idxMsgEjecutivoComoCliente + 1, 1);
      }
    }

    let carritoCorregido = Array.isArray(sesion.carritoCotizado) ? sesion.carritoCotizado : [];
    if (filtrarSkuCarrito) {
      const filtrados = carritoCorregido.filter(
        (c) => String(c.skuPublicoFrp || '').toUpperCase() === String(filtrarSkuCarrito).toUpperCase()
      );
      if (filtrados.length > 0) {
        carritoCorregido = filtrados;
      }
    }

    if (Array.isArray(actualizarMensajesLectura) && actualizarMensajesLectura.length > 0) {
      mensajesCorregidos = mensajesCorregidos.map((m) => {
        const patch = actualizarMensajesLectura.find(
          (p) => (p.id && p.id === m.id) || (p.mediaIdMeta && p.mediaIdMeta === m.mediaIdMeta)
        );
        if (!patch) return m;
        return {
          ...m,
          ...(patch.lecturaImagenIa !== undefined ? { lecturaImagenIa: patch.lecturaImagenIa } : {}),
          ...(patch.texto !== undefined ? { texto: patch.texto } : {}),
        };
      });
    }

    const camposActualizados = {
      controlHumanoActivo,
      controlHumanoPor: controlHumanoActivo ? String(ejecutivoNombre).trim() : null,
      controlHumanoActualizadoEn: now,
      mensajes: mensajesCorregidos,
      carritoCotizado: Array.isArray(carritoCotizadoInput) ? carritoCotizadoInput : carritoCorregido,
      ...(comunaCliente !== undefined ? { comunaCliente } : {}),
      ...(vehiculoContexto && typeof vehiculoContexto === 'object' ? { vehiculoContexto } : {}),
      ...(Array.isArray(escalamientosAbiertos) ? { escalamientosAbiertos } : {}),
      ...(Array.isArray(solicitudesWspAbiertas) ? { solicitudesWspAbiertas } : {}),
      updatedAt: now,
    };

    await docRef.set(camposActualizados, { merge: true });

    return res.json({
      success: true,
      data: {
        sesion: {
          ...sesion,
          ...camposActualizados,
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/agente-omnicanal/sesiones/:id/mensaje
// Envía un mensaje desde el tablero:
//  - Por defecto en conversaciones de WhatsApp (`wsp_*` o `modoEnvio: 'como_repuestin'`),
//    escribe COMO REPUESTÍN / EJECUTIVO hacia el WhatsApp del cliente y activa el
//    control humano de la conversación (`controlHumanoActivo: true`).
//  - Si se indica `modoEnvio: 'simular_cliente'`, simula un mensaje del cliente
//    y ejecuta la cascada de Repuestín IA.
// ─────────────────────────────────────────────────────────────────────────────
router.post('/sesiones/:id/mensaje', async (req, res, next) => {
  try {
    const { id } = req.params;
    const {
      texto = '',
      transcripcionAudio = '',
      fotoUrl = '',
      patente = '',
      modoForzado = 'auto',
      modoEnvio = 'auto', // 'auto' | 'como_repuestin' | 'ejecutivo_whatsapp' | 'simular_cliente'
      pausarIa = true,
      ejecutivoNombre = 'Repuestín · Ejecutivo en vivo',
      actualizarEstadoSesion = null,
    } = req.body;

    if (!String(texto).trim() && !String(transcripcionAudio).trim() && !String(fotoUrl).trim()) {
      return res.status(400).json({
        success: false,
        error: 'Ingresa un mensaje de texto, transcripción de audio o fotografía',
      });
    }

    const docRef = db.collection(COLECCION_SESIONES_AGENTE).doc(id);
    const snap = await docRef.get();
    if (!snap.exists) {
      return res.status(404).json({ success: false, error: 'Sesión no encontrada' });
    }

    const sesion = { id: snap.id, ...snap.data() };
    const now = new Date().toISOString();
    const textoLimpio = String(texto || '').trim();

    // En sesiones reales de WhatsApp (`wsp_*`), escribir en la caja de texto envía SIEMPRE como Repuestín / Ejecutivo
    // hacia el WhatsApp del cliente (a menos que explícitamente se pida `modoEnvio: 'simular_cliente'`).
    const esSesionWspReal = id.startsWith('wsp_') || sesion.canal === 'whatsapp_meta_cloud';
    const enviarComoRepuestinEjecutivo =
      modoEnvio === 'como_repuestin' ||
      modoEnvio === 'ejecutivo_whatsapp' ||
      (esSesionWspReal && modoEnvio !== 'simular_cliente');

    if (enviarComoRepuestinEjecutivo) {
      // Cancelar cualquier buffer de auto-respuesta IA en curso para esta sesión
      const bufferPendiente = BUFFERS_MENSAJES_WSP.get(id);
      if (bufferPendiente) {
        if (bufferPendiente.timer) clearTimeout(bufferPendiente.timer);
        if (typeof bufferPendiente.resolverEsperaPrevia === 'function') {
          bufferPendiente.resolverEsperaPrevia({ canceladoPorControlHumano: true });
        }
        BUFFERS_MENSAJES_WSP.delete(id);
      }

      let resultadoMeta = null;
      if (sesion.clienteTelefono) {
        resultadoMeta = await enviarRespuestaClienteMetaWhatsapp({
          telefonoDestino: sesion.clienteTelefono,
          texto: textoLimpio,
          imagenUrl: String(fotoUrl || '').trim(),
          phoneNumberIdOverride: sesion.phoneNumberIdMeta || '',
        }).catch((e) => ({ enviado: false, error: e.message }));
      }

      const msgEjecutivo = {
        id: `msg-ejec-${Date.now()}`,
        autor: 'agente_ia',
        esEjecutivoHumano: true,
        autorNombre: String(ejecutivoNombre || 'Repuestín · Ejecutivo en vivo').trim(),
        texto: textoLimpio,
        fotoUrl: String(fotoUrl || '').trim() || '',
        creadoEn: now,
        trazaCascada: {
          accionTomada: 'respuesta_ejecutivo_humano',
          enviadoMetaWhatsapp: Boolean(resultadoMeta?.enviado),
        },
      };
      const mensajesBase = Array.isArray(actualizarEstadoSesion?.mensajes)
        ? actualizarEstadoSesion.mensajes
        : sesion.mensajes || [];
      if (actualizarEstadoSesion && typeof actualizarEstadoSesion === 'object') {
        const camposIgnorados = Object.keys(actualizarEstadoSesion).filter((k) => k !== 'mensajes');
        if (camposIgnorados.length > 0) {
          console.warn(
            JSON.stringify({
              evento: 'campos_no_permitidos_actualizar_estado_sesion',
              sesionId: id,
              camposIgnorados,
            })
          );
        }
      }
      const camposEjec = {
        estado: 'activa',
        archivadaEnBandeja: false,
        controlHumanoActivo: pausarIa !== false ? true : Boolean(sesion.controlHumanoActivo),
        controlHumanoPor:
          pausarIa !== false
            ? String(ejecutivoNombre || 'Ejecutivo FácilRepuestos').trim()
            : sesion.controlHumanoPor || null,
        controlHumanoActualizadoEn: now,
        mensajes: [...mensajesBase, msgEjecutivo],
        updatedAt: now,
      };
      await docRef.update(camposEjec);
      return res.json({
        success: true,
        data: {
          sesion: { ...sesion, ...camposEjec },
          mensajeAgente: msgEjecutivo,
          trazaCascada: msgEjecutivo.trazaCascada,
          resultadoMeta,
        },
      });
    }

    const msgCliente = {
      id: `msg-cli-${Date.now()}`,
      autor: 'cliente',
      texto: String(texto || '').trim(),
      transcripcionAudio: String(transcripcionAudio || '').trim(),
      fotoUrl: String(fotoUrl || '').trim(),
      creadoEn: now,
    };

    const resultadoCascada = await ejecutarCascadaAgenteOmnicanal({
      sesion,
      textoCliente: msgCliente.texto,
      transcripcionAudio: msgCliente.transcripcionAudio,
      fotoUrl: msgCliente.fotoUrl,
      patenteForzada: patente,
      modoForzado,
    });

    const msgAgente = {
      id: `msg-ia-${Date.now() + 1}`,
      autor: 'agente_ia',
      texto: resultadoCascada.respuestaTexto,
      creadoEn: new Date().toISOString(),
      trazaCascada: resultadoCascada.trazaCascada,
    };

    const mensajesActualizados = [...(sesion.mensajes || []), msgCliente, msgAgente];
    const vehiculoContexto = resultadoCascada.reiniciarVehiculo
      ? null
      : resultadoCascada.vehiculoDetectado || sesion.vehiculoContexto || null;
    const camposActualizados = {
      estado: 'activa',
      archivadaEnBandeja: false,
      vehiculoContexto,
      carritoCotizado: resultadoCascada.carritoCotizado ?? sesion.carritoCotizado ?? [],
      comunaCliente: resultadoCascada.comunaCliente ?? sesion.comunaCliente ?? null,
      modalidadEntrega: resultadoCascada.modalidadEntrega ?? sesion.modalidadEntrega ?? null,
      pedidoActivo: resultadoCascada.pedidoActivo ?? sesion.pedidoActivo ?? null,
      flujoCompra:
        resultadoCascada.flujoCompra !== undefined
          ? resultadoCascada.flujoCompra
          : sesion.flujoCompra ?? null,
      repuestoPendienteContexto:
        resultadoCascada.repuestoPendienteContexto !== undefined
          ? resultadoCascada.repuestoPendienteContexto
          : sesion.repuestoPendienteContexto ?? null,
      confirmacionMesaWspPendiente:
        resultadoCascada.confirmacionMesaWspPendiente !== undefined
          ? resultadoCascada.confirmacionMesaWspPendiente
          : sesion.confirmacionMesaWspPendiente ?? null,
      variantesPendientesEleccion:
        resultadoCascada.variantesPendientesEleccion !== undefined
          ? resultadoCascada.variantesPendientesEleccion
          : sesion.variantesPendientesEleccion ?? null,
      variantesPendientesConservar1TurnoConsumido:
        resultadoCascada.variantesPendientesConservar1TurnoConsumido !== undefined
          ? resultadoCascada.variantesPendientesConservar1TurnoConsumido
          : Boolean(sesion.variantesPendientesConservar1TurnoConsumido),
      escalamientosAbiertos: resultadoCascada.escalamientosAbiertos ?? sesion.escalamientosAbiertos ?? [],
      solicitudesWspAbiertas: resultadoCascada.solicitudesWspAbiertas ?? sesion.solicitudesWspAbiertas ?? [],
      mensajes: mensajesActualizados,
      updatedAt: new Date().toISOString(),
    };

    await docRef.update(camposActualizados);

    const sesionActualizada = {
      ...sesion,
      ...camposActualizados,
    };

    res.json({
      success: true,
      data: {
        sesion: sesionActualizada,
        mensajeAgente: msgAgente,
        trazaCascada: resultadoCascada.trazaCascada,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/agente-omnicanal/sesiones/:id/checkout-simulado
// Genera o confirma el pago simulado de un pedido en la Vista Web Cliente
// (sin necesitar tarjeta de crédito real ni link de pago externo)
// ─────────────────────────────────────────────────────────────────────────────
router.post('/sesiones/:id/checkout-simulado', async (req, res, next) => {
  try {
    if (process.env.ALLOW_TEST_OVERRIDES !== '1') {
      return res.status(403).json({
        success: false,
        error: 'Checkout simulado deshabilitado en producción',
      });
    }
    const { id } = req.params;
    const {
      accion = 'crear_y_aprobar', // 'crear' | 'aprobar_pago' | 'crear_y_aprobar'
      modalidadEntrega = 'retiro_bodega',
      comunaEntrega = 'La Florida, Santiago (RM)',
      metodoPagoSimulado = 'sandbox_webpay_sin_tarjeta',
    } = req.body;

    const docRef = db.collection(COLECCION_SESIONES_AGENTE).doc(id);
    const snap = await docRef.get();
    if (!snap.exists) {
      return res.status(404).json({ success: false, error: 'Sesión no encontrada' });
    }

    const sesion = { id: snap.id, ...snap.data() };
    let pedido = sesion.pedidoActivo || null;

    if (!pedido || accion === 'crear' || accion === 'crear_y_aprobar') {
      pedido = await crearPedidoSimuladoAgente({
        sesion,
        modalidadEntrega: modalidadEntrega || sesion.modalidadEntrega || 'retiro_bodega',
        comunaEntrega: comunaEntrega || sesion.comunaCliente || 'La Florida, Santiago (RM)',
        metodoPagoSimulado,
      });
      if (!pedido) {
        return res.status(400).json({
          success: false,
          error: 'Primero cotiza al menos un repuesto disponible para generar el pedido simulado.',
        });
      }
    }

    const now = new Date().toISOString();
    if (accion === 'aprobar_pago' || accion === 'crear_y_aprobar') {
      pedido = {
        ...pedido,
        estadoPago: 'pagado_sandbox',
        estadoLogistico:
          pedido.modalidadEntrega === 'retiro_bodega'
            ? 'listo_para_retiro_en_mostrador'
            : 'preparando_despacho_courier',
        codigoAutorizacionSandbox: `AUTH-FRP-${Math.floor(100000 + Math.random() * 900000)}`,
        pagadoEn: now,
        updatedAt: now,
      };
      if (pedido.id) {
        await db.collection(COLECCION_PEDIDOS_AGENTE).doc(pedido.id).update({
          estadoPago: pedido.estadoPago,
          estadoLogistico: pedido.estadoLogistico,
          codigoAutorizacionSandbox: pedido.codigoAutorizacionSandbox,
          pagadoEn: now,
          updatedAt: now,
        });
      }
    }

    const msgConfirmacion = {
      id: `msg-ia-pay-${Date.now()}`,
      autor: 'agente_ia',
      texto:
        pedido.estadoPago === 'pagado_sandbox'
          ? `✅ **¡Pago Sandbox Confirmado (\`${pedido.codigoAutorizacionSandbox}\`)!**\n\n` +
            `🧾 **Orden de Pedido:** \`${pedido.codigoPedido}\`\n` +
            `• **Total Pagado (Simulación):** **$${Number(pedido.totalConIva).toLocaleString('es-CL')} IVA inc.**\n` +
            `• **Entrega:** ${pedido.sucursalRetiro} (${pedido.comunaEntrega})\n` +
            `• **Estado Logístico:** \`${pedido.estadoLogistico.toUpperCase()}\`\n\n` +
            `Presenta el código **\`${pedido.codigoPedido}\`** en mostrador o recibe tu tracking de despacho.`
          : `🛒 **Orden \`${pedido.codigoPedido}\` creada.** Presiona **"Simular Pago Aprobado"** para completar la prueba.`,
      creadoEn: now,
      trazaCascada: {
        accionTomada: 'checkout_simulado_pagado',
        vehiculoDetectado: sesion.vehiculoContexto || null,
        reglasConocimientoAplicadas: [],
        candidatosInventario: sesion.carritoCotizado || [],
        escalamientoCreado: null,
        solicitudWspCreada: null,
        pedidoSimulado: pedido,
      },
    };

    const mensajesActualizados = [...(sesion.mensajes || []), msgConfirmacion];
    await docRef.update({
      pedidoActivo: pedido,
      comunaCliente: pedido.comunaEntrega,
      modalidadEntrega: pedido.modalidadEntrega,
      mensajes: mensajesActualizados,
      updatedAt: now,
    });

    res.json({
      success: true,
      data: {
        pedido,
        sesion: {
          ...sesion,
          pedidoActivo: pedido,
          comunaCliente: pedido.comunaEntrega,
          modalidadEntrega: pedido.modalidadEntrega,
          mensajes: mensajesActualizados,
          updatedAt: now,
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/agente-omnicanal/sesiones/:id/simular-respuesta-proveedor
// Permite desde la Vista Web Cliente simular con 1 clic que el proveedor de
// Mesa WhatsApp (Etapa 3) o el Especialista (Etapa 1) acaba de responder,
// inyectando la respuesta directamente en el chat del cliente final
// ─────────────────────────────────────────────────────────────────────────────
router.post('/sesiones/:id/simular-respuesta-proveedor', async (req, res, next) => {
  try {
    if (process.env.ALLOW_TEST_OVERRIDES !== '1') {
      return res.status(403).json({
        success: false,
        error: 'Simulación de respuesta de proveedor deshabilitada en producción',
      });
    }
    const { id } = req.params;
    const docRef = db.collection(COLECCION_SESIONES_AGENTE).doc(id);
    const snap = await docRef.get();
    if (!snap.exists) {
      return res.status(404).json({ success: false, error: 'Sesión no encontrada' });
    }

    const sesion = { id: snap.id, ...snap.data() };
    const now = new Date().toISOString();
    const wspAbiertas = Array.isArray(sesion.solicitudesWspAbiertas) ? sesion.solicitudesWspAbiertas : [];
    const escAbiertos = Array.isArray(sesion.escalamientosAbiertos) ? sesion.escalamientosAbiertos : [];

    // Si hay una solicitud de Mesa WhatsApp abierta, simular que el primer proveedor respondió y adjudicarla
    if (wspAbiertas.length > 0) {
      const wspInfo = wspAbiertas[wspAbiertas.length - 1];
      const solRef = db.collection(COLECCION_SOLICITUDES_WSP).doc(wspInfo.id);
      const solSnap = await solRef.get();
      if (solSnap.exists) {
        const sol = solSnap.data();
        const prov = (sol.proveedoresContactados || [])[0] || {
          proveedorId: 'prov-wsp-001',
          proveedorNombre: 'Importadora San Diego Repuestos Ltda.',
        };
        const costoNeto = 32000;
        const ventaNeto = Math.round(costoNeto * 1.28);
        const ventaIva = Math.round(ventaNeto * 1.19);
        const skuGen = `FRP-WSP-${sol.codigoSolicitud}`;
        const ofertaSimulada = {
          id: `of-sim-${Date.now()}`,
          proveedorId: prov.proveedorId,
          proveedorNombre: prov.proveedorNombre,
          precioCostoNeto: costoNeto,
          precioVentaNetoFrp: ventaNeto,
          precioVentaConIvaFrp: ventaIva,
          marcaRepuesto: 'OEM IMPORTADO',
          condicion: 'Nuevo en caja',
          disponibilidad: 'Inmediata en mesón',
          mensajeOriginal: `Sí estimado, tenemos ${sol.repuestoBuscado} nuevo en mesón a $${costoNeto.toLocaleString('es-CL')} neto entrega inmediata.`,
          recibidoEn: now,
        };
        await solRef.update({
          estado: 'adjudicada',
          ofertasRecibidas: [ofertaSimulada],
          ofertaGanadoraId: ofertaSimulada.id,
          skuPublicoGenerado: skuGen,
          updatedAt: now,
        });
      }
    }

    // Si hay un escalamiento experto abierto, simular respuesta técnica del especialista
    if (escAbiertos.length > 0) {
      const escInfo = escAbiertos[escAbiertos.length - 1];
      const escRef = db.collection(COLECCION_ESCALAMIENTOS).doc(escInfo.id);
      const escSnap = await escRef.get();
      if (escSnap.exists) {
        const esc = escSnap.data();
        await escRef.update({
          estado: 'respondido',
          respuestaExperto: `Confirmado por VIN/Chasis en mostrador técnico: corresponde exactamente a ${esc.candidatoNombre || 'versión OEM verificada'} sin modificaciones.`,
          skuPublicoFrp: escInfo.candidatoSku || `FRP-EXP-${esc.ticketRef}`,
          precioVentaFrp: 48500,
          actualizadoEn: now,
        });
      }
    }

    // Ahora ejecutar verificación en vivo e inyectar el mensaje del agente al cliente
    const { actualizaciones, nuevosItemsCotizados } = await verificarRespuestasEnVivoDeProveedores(sesion);
    const carritoActual = [...(sesion.carritoCotizado || [])];
    for (const item of nuevosItemsCotizados) {
      if (!carritoActual.some((c) => c.skuPublicoFrp === item.skuPublicoFrp)) {
        carritoActual.push({ ...item, cantidad: 1 });
      }
    }

    const textoDetalle =
      actualizaciones.length > 0
        ? actualizaciones
            .map(
              (r) =>
                `• **${r.repuesto}** (\`${r.skuPublicoFrp}\`) — **$${r.precioVentaNeto.toLocaleString(
                  'es-CL'
                )} neto** (**$${r.precioVentaConIva.toLocaleString('es-CL')} IVA inc.**)\n  _${r.explicacion}_`
            )
            .join('\n\n')
        : '• Repuesto confirmado por nuestra Mesa Técnica FácilRepuestos y agregado a tu cotización.';

    const msgAgente = {
      id: `msg-ia-live-${Date.now()}`,
      autor: 'agente_ia',
      texto:
        `🔔 **¡Acabamos de confirmar disponibilidad en vivo en FácilRepuestos!**\n\n` +
        `${textoDetalle}\n\n` +
        `🛒 Ya lo agregué a tu carrito activo con **Despacho a domicilio en Santiago y todo Chile** o **Retiro en nuestra sucursal en Enrique Olivares 224, La Florida, Santiago de Chile**. ¿De qué **comuna** nos escribes o prefieres escribir **COMPRAR** para confirmar el pedido completo?`,
      creadoEn: now,
      trazaCascada: {
        accionTomada: 'respuesta_proveedor_en_vivo',
        vehiculoDetectado: sesion.vehiculoContexto || null,
        reglasConocimientoAplicadas: [],
        candidatosInventario: carritoActual,
        escalamientoCreado: null,
        solicitudWspCreada: null,
      },
    };

    const mensajesActualizados = [...(sesion.mensajes || []), msgAgente];
    await docRef.update({
      carritoCotizado: carritoActual,
      escalamientosAbiertos: [],
      solicitudesWspAbiertas: [],
      mensajes: mensajesActualizados,
      updatedAt: now,
    });

    res.json({
      success: true,
      data: {
        sesion: {
          ...sesion,
          carritoCotizado: carritoActual,
          escalamientosAbiertos: [],
          solicitudesWspAbiertas: [],
          mensajes: mensajesActualizados,
          updatedAt: now,
        },
        mensajeAgente: msgAgente,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/agente-omnicanal/patente
// Resuelve rápidamente una patente chilena para previsualización en la consola
// ─────────────────────────────────────────────────────────────────────────────
router.post('/patente', async (req, res, next) => {
  try {
    const { patente = '' } = req.body;
    const vehiculo = await resolverVehiculoOmnicanal({ patenteInput: patente });
    if (!vehiculo) {
      return res.status(404).json({
        success: false,
        error: 'No se encontró información para la patente indicada',
      });
    }
    res.json({ success: true, data: vehiculo });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/agente-omnicanal/crm-clientes
// Devuelve la base de Leads CRM de WhatsApp (Teléfono + Patente + Vehículos + Repuestos + Pedidos)
// para campañas promocionales segmentadas por marca, modelo o categoría.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/crm-clientes', async (req, res, next) => {
  try {
    const { marca = '', modelo = '', patente = '' } = req.query;
    const snap = await db.collection(COLECCION_CRM_WSP).get();
    let clientes = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => String(b.ultimaInteraccionAt || '').localeCompare(String(a.ultimaInteraccionAt || '')));

    if (marca) {
      const mUpper = String(marca).toUpperCase();
      clientes = clientes.filter((c) =>
        (c.vehiculos || []).some((v) => String(v.marca || '').toUpperCase().includes(mUpper))
      );
    }
    if (modelo) {
      const modUpper = String(modelo).toUpperCase();
      clientes = clientes.filter((c) =>
        (c.vehiculos || []).some((v) => String(v.modelo || '').toUpperCase().includes(modUpper))
      );
    }
    if (patente) {
      const patUpper = String(patente).toUpperCase().replace(/[^A-Z0-9]/g, '');
      clientes = clientes.filter((c) =>
        (c.patentes || []).some((p) => String(p).toUpperCase().includes(patUpper))
      );
    }

    res.json({
      success: true,
      total: clientes.length,
      data: clientes,
    });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// CONECTOR OFICIAL META WHATSAPP CLOUD API PARA REPUESTÍN (CLIENTES + MESA WSP)
// ─────────────────────────────────────────────────────────────────────────────
const COLECCION_CONFIG_SISTEMA = 'configuracion_sistema';
const DOC_CONFIG_META_WSP = 'whatsapp_meta';
const CACHE_WAMIDS_PROCESADOS = new Set();
let cacheConfigMeta = { data: null, loadedAt: 0 };

/**
 * Obtiene la configuración activa de Meta WhatsApp Cloud API para Repuestín,
 * combinando variables de entorno (Secret Manager / Cloud Run) y configuración
 * en caliente desde Firestore (`configuracion_sistema/whatsapp_meta`).
 */
export async function obtenerConfigMetaWhatsapp({ forceRefresh = false } = {}) {
  const ahora = Date.now();
  if (!forceRefresh && cacheConfigMeta.data && ahora - cacheConfigMeta.loadedAt < 20000) {
    return cacheConfigMeta.data;
  }

  let docData = {};
  try {
    const snap = await db.collection(COLECCION_CONFIG_SISTEMA).doc(DOC_CONFIG_META_WSP).get();
    if (snap.exists) {
      docData = snap.data() || {};
    }
  } catch (err) {
    console.warn('[Meta-WSP] No se pudo leer configuracion_sistema/whatsapp_meta:', err.message);
  }

  const config = {
    accessToken: String(docData.accessToken || process.env.META_WA_TOKEN || '').trim(),
    phoneNumberId: String(
      docData.phoneNumberId || process.env.META_WA_PHONE_ID || '1492165227305531'
    ).trim(),
    phoneNumberIdMesaB2b: String(
      docData.phoneNumberIdMesaB2b || process.env.META_WA_MESA_PHONE_ID || '1438078979396084'
    ).trim(),
    wabaId: String(docData.wabaId || process.env.META_WA_WABA_ID || '1663353912115909').trim(),
    wabaIdMesaB2b: String(
      docData.wabaIdMesaB2b || process.env.META_WA_MESA_WABA_ID || '1089207750835848'
    ).trim(),
    verifyToken: String(
      docData.verifyToken || process.env.META_WA_VERIFY_TOKEN || 'facilrepuestos_wsp_verify'
    ).trim(),
    numeroPublico: String(
      docData.numeroPublico || process.env.WHATSAPP_PUBLIC_NUMBER || '56921109851'
    ).replace(/\D/g, ''),
    numeroMesaB2b: String(
      docData.numeroMesaB2b || process.env.WHATSAPP_MESA_B2B_NUMBER || '56950960294'
    ).replace(/\D/g, ''),
    nombreAgente: String(docData.nombreAgente || 'Repuestin Facil Repuesto').trim(),
    nombreMesaB2b: String(docData.nombreMesaB2b || 'Compras Repuesto').trim(),
    graphVersion: String(docData.graphVersion || 'v21.0').trim(),
    activo: docData.activo !== undefined ? Boolean(docData.activo) : true,
    updatedAt: docData.updatedAt || null,
  };

  // Auto-descubrir el Phone Number ID del nuevo número de Mesa de Abastecimiento (+56950960294) en WABA
  if (config.accessToken && config.wabaId && !config.phoneNumberIdMesaB2b) {
    try {
      const rNums = await fetch(
        `https://graph.facebook.com/${config.graphVersion}/${config.wabaId}/phone_numbers?fields=id,display_phone_number,verified_name`,
        { headers: { Authorization: `Bearer ${config.accessToken}` } }
      );
      if (rNums.ok) {
        const dNums = await rNums.json();
        const lista = Array.isArray(dNums?.data) ? dNums.data : [];
        const matchMesa = lista.find((n) =>
          String(n.display_phone_number || '').replace(/\D/g, '').endsWith('50960294')
        );
        if (matchMesa?.id) {
          config.phoneNumberIdMesaB2b = String(matchMesa.id);
          await db
            .collection(COLECCION_CONFIG_SISTEMA)
            .doc(DOC_CONFIG_META_WSP)
            .set(
              {
                phoneNumberIdMesaB2b: config.phoneNumberIdMesaB2b,
                numeroMesaB2b: '56950960294',
                updatedAt: new Date().toISOString(),
              },
              { merge: true }
            )
            .catch(() => null);
        }
      }
    } catch {
      // Ignorar si aún no está asociado al mismo WABA
    }
  }

  cacheConfigMeta = { data: config, loadedAt: ahora };
  return config;
}

/**
 * Envía un mensaje saliente a un proveedor desde el número exclusivo de la Mesa de Abastecimiento (+56950960294).
 */
export async function enviarMensajeMesaAbastecimientoWhatsapp({
  telefonoDestino,
  texto,
}) {
  const cfg = await obtenerConfigMetaWhatsapp();
  const phoneIdMesa = cfg.phoneNumberIdMesaB2b || process.env.META_WA_MESA_PHONE_ID || cfg.phoneNumberId;
  return enviarRespuestaClienteMetaWhatsapp({
    telefonoDestino,
    texto,
    phoneNumberIdOverride: phoneIdMesa,
  });
}

/**
 * Convierte el formato Markdown de Repuestín (`**negrita**`) al formato nativo de WhatsApp (`*negrita*`).
 */
function formatearTextoParaWhatsapp(texto = '') {
  return String(texto || '')
    .replace(/f[áa]cilrepuestos\.cl/gi, 'facilrepuestos.cl')
    .replace(/\*\*([^*]+)\*\*/g, '*$1*')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

/**
 * Envía un mensaje saliente (texto e imagen opcional de repuesto) al cliente por Meta WhatsApp Cloud API.
 */
export async function enviarRespuestaClienteMetaWhatsapp({
  telefonoDestino,
  texto,
  imagenUrl = '',
  captionImagen = '',
  phoneNumberIdOverride = '',
  replyToMessageId = '',
}) {
  const cfg = await obtenerConfigMetaWhatsapp();
  const token = cfg.accessToken;
  const phoneId = String(phoneNumberIdOverride || cfg.phoneNumberId || '').trim();
  const to = String(telefonoDestino || '').replace(/\D/g, '');

  if (!token || !phoneId || to.length < 8) {
    return {
      enviado: false,
      modo: 'simulacion_sin_credenciales_meta',
      motivo: !token ? 'Falta META_WA_TOKEN' : !phoneId ? 'Falta META_WA_PHONE_ID' : 'Teléfono inválido',
    };
  }

  const textoWsp = formatearTextoParaWhatsapp(texto);
  const urlEndpoint = `https://graph.facebook.com/${cfg.graphVersion}/${phoneId}/messages`;

  // Marcar mensaje entrante como leído (doble check azul en WhatsApp)
  if (replyToMessageId) {
    fetch(urlEndpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        status: 'read',
        message_id: replyToMessageId,
      }),
    }).catch(() => {});
  }

  // 1. Enviar mensaje principal de texto de Repuestín
  const payloadTexto = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'text',
    text: {
      preview_url: false,
      body: textoWsp.slice(0, 4090),
    },
  };

  const resp = await fetch(urlEndpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payloadTexto),
  });
  const data = await resp.json();

  // 2. Si hay una foto real de estudio del repuesto cotizado, enviarla como apoyo visual
  if (resp.ok && imagenUrl && /^https:\/\//i.test(imagenUrl)) {
    fetch(urlEndpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'image',
        image: {
          link: imagenUrl,
          ...(captionImagen ? { caption: formatearTextoParaWhatsapp(captionImagen).slice(0, 1000) } : {}),
        },
      }),
    }).catch(() => {});
  }

  return {
    enviado: resp.ok,
    statusHttp: resp.status,
    metaMessageId: data?.messages?.[0]?.id || null,
    errorMeta: resp.ok ? null : data?.error?.message || JSON.stringify(data),
  };
}

/**
 * Handler GET unificado para la verificación del Webhook en Meta Developers (`hub.challenge`).
 */
export async function manejarWebhookGetMeta(req, res) {
  const mode = req.query['hub.mode'];
  const token = String(req.query['hub.verify_token'] || '').trim();
  const challenge = req.query['hub.challenge'];

  const cfg = await obtenerConfigMetaWhatsapp();
  const tokensValidos = new Set([
    cfg.verifyToken,
    process.env.META_WA_VERIFY_TOKEN || '',
    'facilrepuestos_wsp_verify',
    'repuestin_verify',
  ]);

  if (mode === 'subscribe' && token && tokensValidos.has(token)) {
    console.log('[Meta-WSP] Webhook verificado exitosamente.');
    return res.status(200).send(challenge);
  }
  return res.status(403).json({
    success: false,
    error: 'Token de verificación Meta inválido',
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// BUFFER DE AGRUPACIÓN DE MENSAJES CONSECUTIVOS (DEBOUNCE 5 SEGUNDOS)
// Cuando un cliente envía su consulta en varios mensajes seguidos (ej: "Hola",
// luego "Patente RHYC28", luego "necesito parachoque y neblinero"), Repuestín
// espera 5 segundos desde el último mensaje recibido y procesa todos como una
// sola solicitud unificada.
// ─────────────────────────────────────────────────────────────────────────────
const DEBOUNCE_MENSAJES_WSP_MS = 5000;
const BUFFERS_MENSAJES_WSP = new Map();

/**
 * Handler POST unificado para mensajes entrantes desde Meta WhatsApp Cloud API.
 * Soporta tanto clientes finales conversando con Repuestín como proveedores respondiendo a Mesa WSP.
 */
export async function manejarWebhookPostMeta(req, res) {
  try {
    const metaAppSecret = String(process.env.META_APP_SECRET || '').trim();
    if (metaAppSecret) {
      const sigHeader = String(req.headers['x-hub-signature-256'] || '').trim();
      const rawBuf = Buffer.isBuffer(req.rawBody)
        ? req.rawBody
        : Buffer.from(JSON.stringify(req.body || {}), 'utf8');
      if (!sigHeader.startsWith('sha256=')) {
        console.warn(
          JSON.stringify({
            evento: 'webhook_meta_firma_invalida',
            motivo: 'header_ausente_o_formato_invalido',
            path: req.originalUrl || '/webhook',
          })
        );
        return res.status(401).json({
          success: false,
          error: 'Firma X-Hub-Signature-256 ausente o inválida',
        });
      }
      const expectedSig =
        'sha256=' + crypto.createHmac('sha256', metaAppSecret).update(rawBuf).digest('hex');
      const bufRecibida = Buffer.from(sigHeader, 'utf8');
      const bufEsperada = Buffer.from(expectedSig, 'utf8');
      const firmaValida =
        bufRecibida.length === bufEsperada.length &&
        crypto.timingSafeEqual(bufRecibida, bufEsperada);
      if (!firmaValida) {
        console.warn(
          JSON.stringify({
            evento: 'webhook_meta_firma_invalida',
            motivo: 'hmac_mismatch',
            path: req.originalUrl || '/webhook',
          })
        );
        return res.status(401).json({
          success: false,
          error: 'Firma X-Hub-Signature-256 inválida',
        });
      }
    } else if (process.env.NODE_ENV === 'production') {
      console.warn(
        JSON.stringify({
          evento: 'webhook_meta_sin_app_secret',
          severidad: 'WARNING',
          path: req.originalUrl || '/webhook',
          mensaje:
            'POST /webhook recibido sin META_APP_SECRET configurado; validación X-Hub-Signature-256 pendiente',
        })
      );
    }

    const entries = Array.isArray(req.body?.entry) ? req.body.entry : [];
    if (entries.length === 0) {
      return res.status(200).json({ received: true, ignored: true });
    }

    const change = entries[0]?.changes?.[0]?.value;
    const msg = change?.messages?.[0];
    if (!msg) {
      // Eventos de estado (delivered, read, sent) -> responder 200 OK de inmediato
      return res.status(200).json({ received: true, statusEvent: true });
    }

    const wamid = String(msg.id || '').trim();
    if (wamid) {
      if (CACHE_WAMIDS_PROCESADOS.has(wamid)) {
        return res.status(200).json({ received: true, duplicate: true, wamid });
      }
      CACHE_WAMIDS_PROCESADOS.add(wamid);
      if (CACHE_WAMIDS_PROCESADOS.size > 2000) {
        const first = CACHE_WAMIDS_PROCESADOS.values().next().value;
        CACHE_WAMIDS_PROCESADOS.delete(first);
      }
    }

    const phoneNumberIdReceptor = String(change?.metadata?.phone_number_id || '').trim();
    const displayReceptor = String(change?.metadata?.display_phone_number || '').replace(/\D/g, '');
    const remitenteTel = String(msg.from || '').replace(/\D/g, '');
    const perfilNombre =
      change?.contacts?.[0]?.profile?.name || `Cliente WhatsApp (+${remitenteTel})`;

    // ─── DESCARGA TEMPRANA DE FOTOS/AUDIOS EN PARALELO ANTES DEL BUFFER ───────
    // Si un cliente envía 3 fotos seguidas a la misma hora (como Cristian a las 03:18 p.m.),
    // guardamos su `mediaId` al instante y las descargamos en paralelo desde Meta Cloud API
    // para que todas las fotos queden visibles en miniatura dentro de sus burbujas del chat.
    const mediaIdEntrante = String(
      msg.image?.id || msg.audio?.id || msg.voice?.id || msg.document?.id || ''
    ).trim();
    const tipoMediaEntrante =
      msg.type === 'image' ||
      (msg.type === 'document' && /^image\//i.test(String(msg.document?.mime_type || '')))
        ? 'imagen'
        : msg.type === 'audio' ||
          msg.type === 'voice' ||
          (msg.type === 'document' && /^audio\//i.test(String(msg.document?.mime_type || '')))
        ? 'audio'
        : '';

    // Identificar con 100% de exactitud a cuál de los 2 números de WhatsApp entró el mensaje:
    //  • +56 9 5096 0294 (Phone ID 1438078979396084) -> Línea Exclusiva Mesa de Abastecimiento (Proveedores B2B)
    //  • +56 9 2110 9851 (Phone ID 1492165227305531) -> Línea Exclusiva Repuestín Clientes (Ventas B2C)
    const esLineaMesaB2b =
      displayReceptor.endsWith('50960294') ||
      phoneNumberIdReceptor === '1438078979396084';

    if (esLineaMesaB2b && phoneNumberIdReceptor) {
      await db
        .collection(COLECCION_CONFIG_SISTEMA)
        .doc(DOC_CONFIG_META_WSP)
        .set(
          {
            phoneNumberIdMesaB2b: phoneNumberIdReceptor,
            numeroMesaB2b: '56950960294',
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        )
        .catch(() => null);
      cacheConfigMeta = { data: null, loadedAt: 0 };
    }

    // Extraer texto desde texto normal, botones interactivos, listas o pie de foto
    const textoEntrante = String(
      msg.text?.body ||
        msg.interactive?.button_reply?.title ||
        msg.interactive?.list_reply?.title ||
        msg.image?.caption ||
        msg.document?.caption ||
        msg.button?.text ||
        ''
    ).trim();

    if (!textoEntrante && !tipoMediaEntrante && msg.type !== 'image' && msg.type !== 'audio') {
      return res.status(200).json({ received: true, unsupportedType: msg.type });
    }

    // ─── INTERCEPTOR AGENTE 4: EXCLUSIVO CUANDO EL MENSAJE ENTRA AL NÚMERO DE LA MESA DE ABASTECIMIENTO (+56950960294) ───
    // Así, aunque uses tu mismo celular (+56951387986) para probar ambos chats:
    // - Si escribes a FácilRepuestos Clientes (+56 9 2110 9851) -> te atiende Repuestín como Cliente.
    // - Si escribes a Mesa de Abastecimiento (+56 9 5096 0294) -> te atiende el Agente 4 como Proveedor.
    if (esLineaMesaB2b) {
      const solSnap = await db.collection(COLECCION_SOLICITUDES_WSP).get().catch(() => null);
      const todasSolicitudes = (solSnap?.docs || [])
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));

      // 0) Revisar primero si el proveedor está respondiendo a una reconfirmación de stock post-venta (> 1 hora)
      //    o si nos está pidiendo los datos de facturación de nuestra empresa (EMCY GROUP SPA, RUT 78298093-9)
      const solicitudPostventaMatch =
        todasSolicitudes.find(
          (s) =>
            (s.estadoCompraProveedor === 'esperando_reconfirmacion_stock_1h' ||
              s.estadoCompraProveedor === 'esperando_factura_para_deposito' ||
              s.estado === 'adjudicada') &&
            (String(s.telefonoProveedorGanador || '').replace(/\D/g, '').endsWith(remitenteTel.slice(-8)) ||
              (s.proveedoresContactados || []).some((p) =>
                String(p.telefono || '').replace(/\D/g, '').endsWith(remitenteTel.slice(-8))
              ))
        ) || null;

      if (
        textoEntrante &&
        (solicitudPostventaMatch?.estadoCompraProveedor === 'esperando_reconfirmacion_stock_1h' ||
          esPreguntaDatosFacturacionProveedor(textoEntrante))
      ) {
        const resPostventa = await procesarMensajePostventaProveedorMesaWsp({
          solicitud: solicitudPostventaMatch,
          textoEntrante,
          remitenteTel,
          enviarMensajeMesaFn: enviarMensajeMesaAbastecimientoWhatsapp,
          esSinStock: detectarProveedorSinStock(textoEntrante),
        });
        if (resPostventa.procesado) {
          return res.status(200).json({
            received: true,
            handledBy: resPostventa.accion,
            solicitudId: solicitudPostventaMatch?.id || null,
            estadoCompraProveedor: resPostventa.estadoCompraProveedor,
          });
        }
      }

      const abiertas = todasSolicitudes.filter(
        (s) => s.estado !== 'adjudicada' && s.estado !== 'cerrada'
      );

      const solicitudMatch = abiertas.find((s) =>
        (s.proveedoresContactados || []).some((p) =>
          String(p.telefono || '').replace(/\D/g, '').endsWith(remitenteTel.slice(-8))
        )
      ) || (esLineaMesaB2b ? abiertas[0] : null);

      if (solicitudMatch && (textoEntrante || msg.type === 'audio' || msg.type === 'image' || msg.type === 'document')) {
        const provMatch =
          (solicitudMatch.proveedoresContactados || []).find((p) =>
            String(p.telefono || '').replace(/\D/g, '').endsWith(remitenteTel.slice(-8))
          ) || solicitudMatch.proveedoresContactados?.[0];

        // Si el proveedor solo envió "Hola" / "Buenas" para abrir la ventana de 24h en WhatsApp,
        // NO marcarlo como sin stock: enviarle de inmediato el detalle natural del repuesto que estamos cotizando!
        if (msg.type === 'text' && esSaludoInicialProveedor(textoEntrante)) {
          const msgConsultaRecordatorio =
            provMatch?.mensajeEnviado ||
            construirMensajeSalidaWsp({
              marcaVehiculo: solicitudMatch.marcaVehiculo,
              modeloVehiculo: solicitudMatch.modeloVehiculo,
              anioVehiculo: solicitudMatch.anioVehiculo,
              motorVehiculo: solicitudMatch.motorVehiculo,
              patente: solicitudMatch.patente,
              vin: solicitudMatch.vin,
              repuestoBuscado: solicitudMatch.repuestoBuscado,
              codigoReferencia: solicitudMatch.codigoReferencia,
            });

          await enviarMensajeMesaAbastecimientoWhatsapp({
            telefonoDestino: remitenteTel,
            texto: msgConsultaRecordatorio,
          }).catch(() => null);

          return res.status(200).json({
            received: true,
            handledBy: 'agente4_saludo_apertura_ventana_proveedor',
            solicitudId: solicitudMatch.id,
          });
        }

        // Si el proveedor envió un audio de voz o una fotografía por WhatsApp, descargarlo desde Meta Cloud API
        const cfgMetaMedia = await obtenerConfigMetaWhatsapp();
        let mediaAudioDescargado = null;
        let mediaImagenDescargada = null;

        if (msg.type === 'audio' && msg.audio?.id) {
          mediaAudioDescargado = await descargarMediaMetaWhatsapp({
            mediaId: msg.audio.id,
            accessToken: cfgMetaMedia.accessToken,
            graphVersion: cfgMetaMedia.graphVersion,
          });
        } else if (msg.type === 'image' && msg.image?.id) {
          mediaImagenDescargada = await descargarMediaMetaWhatsapp({
            mediaId: msg.image.id,
            accessToken: cfgMetaMedia.accessToken,
            graphVersion: cfgMetaMedia.graphVersion,
          });
        }

        // Acumular mensajes previos de este mismo proveedor en esta solicitud para completar datos en conversación multi-turno
        const prevOfertaProv = [...(solicitudMatch.ofertasRecibidas || [])]
          .reverse()
          .find((o) => String(o.telefonoProveedor || '').replace(/\D/g, '').endsWith(remitenteTel.slice(-8)));

        const esNegativaDirectaWsp = detectarProveedorSinStock(textoEntrante);
        const textoAcumuladoProv =
          !esNegativaDirectaWsp && prevOfertaProv?.mensajeOriginalWsp && textoEntrante
            ? `${prevOfertaProv.mensajeOriginalWsp} . ${textoEntrante}`
            : textoEntrante || prevOfertaProv?.mensajeOriginalWsp || '';
        const turnosReconsultaPrevios = Number(prevOfertaProv?.turnosReconsulta || 0);

        const vehiculoStr = [
          solicitudMatch.marcaVehiculo,
          solicitudMatch.modeloVehiculo,
          solicitudMatch.anioVehiculo,
          solicitudMatch.motorVehiculo,
        ]
          .filter(Boolean)
          .join(' ');

        const nombreProvEfectivo = provMatch?.proveedorNombre || perfilNombre;

        // Ejecutar análisis multimodal con Gemini (escucha de audio + lectura de foto de caja/repuesto + detección sin stock + resumen formal)
        const datosMultimodalesIa = await analizarRespuestaMultimodalProveedorAgente4({
          mensajeTexto: textoAcumuladoProv,
          transcripcionAudioManual: prevOfertaProv?.transcripcionAudio || '',
          audioBase64: mediaAudioDescargado?.base64 || '',
          audioMimeType: mediaAudioDescargado?.mimeType || 'audio/ogg',
          imagenBase64: mediaImagenDescargada?.base64 || '',
          imagenMimeType: mediaImagenDescargada?.mimeType || 'image/jpeg',
          imagenUrl: prevOfertaProv?.fotoUrl || '',
          repuestoBuscado: solicitudMatch.repuestoBuscado,
          vehiculoStr,
          proveedorNombre: nombreProvEfectivo,
        });

        const margenPct = Number(solicitudMatch.margenPct) || 30;
        const extraido = extraerOfertaDesdeMensajeWsp({
          mensajeTexto: textoAcumuladoProv,
          mensajeUltimoTurno: textoEntrante || datosMultimodalesIa?.transcripcionAudio || '',
          transcripcionAudio:
            datosMultimodalesIa?.transcripcionAudio || prevOfertaProv?.transcripcionAudio || '',
          lecturaImagenIa:
            datosMultimodalesIa?.lecturaImagenIa || prevOfertaProv?.lecturaImagenIa || '',
          codigoOemDetectado:
            datosMultimodalesIa?.codigoOemDetectado || prevOfertaProv?.codigoOemDetectado || '',
          datosMultimodalesIa,
          proveedorNombre: nombreProvEfectivo,
          repuestoBuscado: solicitudMatch.repuestoBuscado,
          vehiculoStr,
          margenPct,
        });

        const fotoUrlGuardar =
          mediaImagenDescargada?.dataUri || prevOfertaProv?.fotoUrl || '';

        // Si el proveedor tiene el repuesto pero le falta aclarar si es más IVA, la marca/origen o cuándo está listo para retiro,
        // el Agente Cotizador le repregunta de forma natural antes de dar por cerrada la oferta (máximo 2 repreguntas).
        if (
          extraido.tieneStock &&
          !extraido.ofertaCompleta &&
          extraido.preguntaSeguimientoProveedor &&
          turnosReconsultaPrevios < 2
        ) {
          const nowParc = new Date().toISOString();
          const ofertaParcial = {
            id: prevOfertaProv?.id || `of-wsp-meta-${Date.now()}`,
            proveedorId: provMatch?.proveedorId || 'prov-wsp-meta',
            proveedorNombre: nombreProvEfectivo,
            telefonoProveedor: `+${remitenteTel}`,
            mensajeOriginalWsp:
              textoAcumuladoProv ||
              extraido.transcripcionAudio ||
              '[Imagen / Audio enviado por proveedor]',
            transcripcionAudio: extraido.transcripcionAudio || '',
            lecturaImagenIa: extraido.lecturaImagenIa || '',
            codigoOemDetectado: extraido.codigoOemDetectado || '',
            resumenFormalIa: extraido.resumenFormalIa || '',
            fotoUrl: fotoUrlGuardar,
            tieneStock: true,
            fabricante: extraido.fabricante,
            origen: extraido.origen,
            disponibilidad: extraido.disponibilidad,
            garantia: '6 meses',
            precioCostoNeto: extraido.precioCostoNeto,
            margenAplicadoPct: margenPct,
            precioVentaFrpNeto: 0,
            precioVentaFrpConIva: 0,
            confianzaIa: extraido.confianzaIa,
            ofertaCompleta: false,
            faltantesCotizacion: extraido.faltantesCotizacion,
            preguntaSeguimientoProveedor: extraido.preguntaSeguimientoProveedor,
            turnosReconsulta: turnosReconsultaPrevios + 1,
            ganadora: false,
            recibidoEn: nowParc,
          };

          const otrasOfertas = (solicitudMatch.ofertasRecibidas || []).filter(
            (o) => o.id !== ofertaParcial.id
          );
          const ofertasParcialesList = [...otrasOfertas, ofertaParcial];
          const resumenFormalMesaIa = construirResumenEjecutivoSolicitudIa({
            codigoSolicitud: solicitudMatch.codigoSolicitud,
            repuestoBuscado: solicitudMatch.repuestoBuscado,
            vehiculoStr,
            proveedoresContactados: solicitudMatch.proveedoresContactados,
            ofertasRecibidas: ofertasParcialesList,
          });

          await db
            .collection(COLECCION_SOLICITUDES_WSP)
            .doc(solicitudMatch.id)
            .update({
              ofertasRecibidas: ofertasParcialesList,
              resumenFormalMesaIa,
              updatedAt: nowParc,
            });

          await enviarMensajeMesaAbastecimientoWhatsapp({
            telefonoDestino: remitenteTel,
            texto: extraido.preguntaSeguimientoProveedor,
          }).catch(() => null);

          return res.status(200).json({
            received: true,
            handledBy: 'agente4_reconsulta_datos_faltantes_proveedor',
            faltantes: extraido.faltantesCotizacion,
            preguntaEnviada: extraido.preguntaSeguimientoProveedor,
            resumenFormalIa: extraido.resumenFormalIa,
          });
        }

        const precioVentaFrpNeto =
          extraido.tieneStock && extraido.precioCostoNeto > 0
            ? Math.round(extraido.precioCostoNeto * (1 + margenPct / 100))
            : 0;
        const precioVentaFrpConIva =
          precioVentaFrpNeto > 0 ? Math.round(precioVentaFrpNeto * 1.19) : 0;

        const nowIso = new Date().toISOString();
        const nuevaOferta = {
          id: prevOfertaProv?.id || `of-wsp-meta-${Date.now()}`,
          proveedorId: provMatch?.proveedorId || 'prov-wsp-meta',
          proveedorNombre: nombreProvEfectivo,
          telefonoProveedor: `+${remitenteTel}`,
          mensajeOriginalWsp:
            textoAcumuladoProv ||
            extraido.transcripcionAudio ||
            (extraido.tieneStock ? '[Adjunto multimedia recibido]' : 'Sin stock disponible'),
          transcripcionAudio: extraido.transcripcionAudio || '',
          lecturaImagenIa: extraido.lecturaImagenIa || '',
          codigoOemDetectado: extraido.codigoOemDetectado || '',
          resumenFormalIa: extraido.resumenFormalIa || '',
          fotoUrl: fotoUrlGuardar,
          tieneStock: extraido.tieneStock,
          fabricante: extraido.fabricante,
          origen: extraido.origen,
          disponibilidad: extraido.disponibilidad,
          garantia: '6 meses',
          precioCostoNeto: extraido.precioCostoNeto,
          margenAplicadoPct: margenPct,
          precioVentaFrpNeto,
          precioVentaFrpConIva,
          confianzaIa: extraido.confianzaIa,
          ofertaCompleta: extraido.ofertaCompleta,
          faltantesCotizacion: extraido.faltantesCotizacion || [],
          ganadora: false,
          recibidoEn: nowIso,
        };

        const ofertasSinPrev = (solicitudMatch.ofertasRecibidas || []).filter(
          (o) => o.id !== nuevaOferta.id
        );
        const ofertasActualizadas = [...ofertasSinPrev, nuevaOferta];

        const contactosActualizados = (solicitudMatch.proveedoresContactados || []).map((c) =>
          String(c.telefono || '').replace(/\D/g, '').endsWith(remitenteTel.slice(-8)) ||
          (provMatch && c.proveedorId === provMatch.proveedorId)
            ? {
                ...c,
                estadoContacto: extraido.tieneStock ? 'respondido' : 'sin_stock',
                respondidoEn: nowIso,
              }
            : c
        );

        const resumenFormalMesaIa = construirResumenEjecutivoSolicitudIa({
          codigoSolicitud: solicitudMatch.codigoSolicitud,
          repuestoBuscado: solicitudMatch.repuestoBuscado,
          vehiculoStr,
          proveedoresContactados: contactosActualizados,
          ofertasRecibidas: ofertasActualizadas,
        });

        // Si el proveedor informó que NO tiene el repuesto, agradecerle cordialmente y cerrar con él sin repreguntar
        if (!extraido.tieneStock && extraido.mensajeCierreSinStockProveedor) {
          await enviarMensajeMesaAbastecimientoWhatsapp({
            telefonoDestino: remitenteTel,
            texto: extraido.mensajeCierreSinStockProveedor,
          }).catch(() => null);
        }

        const mejorOfertaAuto = elegirMejorOfertaMesaWsp(ofertasActualizadas);
        const nuevoEstadoMesa =
          solicitudMatch.estado === 'adjudicada'
            ? 'adjudicada'
            : ofertasActualizadas.some((o) => o.tieneStock && o.precioCostoNeto > 0)
            ? 'con_ofertas'
            : 'esperando_respuestas';

        const updateSol = {
          ofertasRecibidas: ofertasActualizadas,
          proveedoresContactados: contactosActualizados,
          resumenFormalMesaIa,
          estado: nuevoEstadoMesa,
          updatedAt: nowIso,
        };

        const todosSinStockWsp =
          contactosActualizados.length > 0 &&
          contactosActualizados.every((c) => c.estadoContacto === 'sin_stock');

        if (todosSinStockWsp && !mejorOfertaAuto && solicitudMatch.estado !== 'adjudicada') {
          const msgClienteSinStock = `Hola 👋 Te comentamos que consultamos con nuestros proveedores locales por el **${solicitudMatch.repuestoBuscado}** para tu **${vehiculoStr}** y en este momento ninguno cuenta con stock disponible. Si necesitas cotizar otro repuesto para tu vehículo me avisas por aquí.`;
          updateSol.mensajeCotizacionCliente = msgClienteSinStock;
          let telCliente = String(solicitudMatch.clienteTelefonoReal || solicitudMatch.clienteTelefono || '').trim();
          if (solicitudMatch.sesionAgenteId) {
            const sesRef = db.collection(COLECCION_SESIONES_AGENTE).doc(solicitudMatch.sesionAgenteId);
            const sesSnap = await sesRef.get().catch(() => null);
            if (sesSnap?.exists) {
              const sesData = sesSnap.data() || {};
              if ((!telCliente || telCliente === 'CONFIDENCIAL-FRP') && sesData.clienteTelefono) {
                telCliente = String(sesData.clienteTelefono).trim();
              }
              const mensajes = Array.isArray(sesData.mensajes) ? [...sesData.mensajes] : [];
              mensajes.push({
                id: `msg-wsp-sinstock-${Date.now()}`,
                rol: 'agente',
                autor: 'Repuestín · facilrepuestos.cl',
                texto: msgClienteSinStock,
                creadoEn: nowIso,
                origen: 'mesa_wsp_sin_stock_confirmado',
              });
              await sesRef.update({ mensajes, updatedAt: nowIso });
            }
          }
          if (telCliente && /\d{8,15}/.test(telCliente.replace(/\D/g, ''))) {
            await enviarRespuestaClienteMetaWhatsapp({
              telefonoDestino: telCliente,
              texto: msgClienteSinStock,
            }).catch(() => null);
          }
        } else if (mejorOfertaAuto) {
          const pubTemp = await crearYPublicarProductoTemporalMesaWsp({
            solicitud: solicitudMatch,
            ofertaGanadora: mejorOfertaAuto,
            ttlHoras: 4,
          });
          Object.assign(updateSol, {
            ofertasRecibidas: ofertasActualizadas.map((o) => ({
              ...o,
              ganadora: o.id === mejorOfertaAuto.id,
            })),
            estado: 'adjudicada',
            ofertaGanadoraId: mejorOfertaAuto.id,
            skuPublicoGenerado: pubTemp.skuPublicoFrp,
            inventarioCreadoId: pubTemp.inventarioId,
            wooProductIdTemporal: pubTemp.wooProductId,
            urlProductoTienda: pubTemp.urlProductoTienda,
            expiraEn: pubTemp.expiraEn,
            mensajeCotizacionCliente: pubTemp.mensajeClienteWsp,
            adjudicadaEn: nowIso,
          });

          let telCliente = String(solicitudMatch.clienteTelefonoReal || solicitudMatch.clienteTelefono || '').trim();
          if (solicitudMatch.sesionAgenteId) {
            const sesRef = db.collection(COLECCION_SESIONES_AGENTE).doc(solicitudMatch.sesionAgenteId);
            const sesSnap = await sesRef.get().catch(() => null);
            if (sesSnap?.exists) {
              const sesData = sesSnap.data() || {};
              if ((!telCliente || telCliente === 'CONFIDENCIAL-FRP') && sesData.clienteTelefono) {
                telCliente = String(sesData.clienteTelefono).trim();
              }
              const mensajes = Array.isArray(sesData.mensajes) ? [...sesData.mensajes] : [];
              mensajes.push({
                id: `msg-wsp-temp-${Date.now()}`,
                rol: 'agente',
                autor: 'Repuestín · facilrepuestos.cl',
                texto: pubTemp.mensajeClienteWsp,
                creadoEn: nowIso,
                origen: 'producto_temporal_mesa_wsp',
              });
              await sesRef.update({ mensajes, updatedAt: nowIso });
            }
          }
          if (telCliente && /\d{8,15}/.test(telCliente.replace(/\D/g, ''))) {
            await enviarRespuestaClienteMetaWhatsapp({
              telefonoDestino: telCliente,
              texto: pubTemp.mensajeClienteWsp,
            }).catch(() => null);
          }
        }

        await db.collection(COLECCION_SOLICITUDES_WSP).doc(solicitudMatch.id).update(updateSol);
        return res.status(200).json({
          received: true,
          handledBy: 'agente4_mesa_abastecimiento_b2b',
          solicitudId: solicitudMatch.id,
        });
      }
      if (esLineaMesaB2b) {
        return res.status(200).json({ received: true, handledBy: 'linea_mesa_b2b_sin_solicitud_abierta' });
      }
    }

    // Crear o reanudar la sesión determinística de WhatsApp del cliente (`wsp_<telefono>`)
    const sesionDocId = `wsp_${remitenteTel}`;
    const docRef = db.collection(COLECCION_SESIONES_AGENTE).doc(sesionDocId);
    const snap = await docRef.get();
    const now = new Date().toISOString();

    let sesion;
    if (snap.exists) {
      sesion = { id: snap.id, ...snap.data() };
    } else {
      sesion = {
        id: sesionDocId,
        canal: 'whatsapp_meta_cloud',
        clienteNombre: perfilNombre,
        clienteTelefono: `+${remitenteTel}`,
        phoneNumberIdMeta: phoneNumberIdReceptor || null,
        estado: 'activa',
        vehiculoContexto: null,
        carritoCotizado: [],
        comunaCliente: null,
        modalidadEntrega: null,
        flujoCompra: null,
        repuestoPendienteContexto: null,
        escalamientosAbiertos: [],
        solicitudesWspAbiertas: [],
        pedidoActivo: null,
        mensajes: [],
        createdAt: now,
        updatedAt: now,
      };
      await docRef.set(sesion);
    }

    let fotoUrlCliente = '';
    let transcripcionAudioCliente = '';
    let lecturaImagenIaCliente = '';
    let textoSintetizadoIaCliente = '';
    let patenteExtraidaIaCliente = '';
    let vehiculoExtraidoIaCliente = null;
    let tipoAdjuntoCliente = tipoMediaEntrante;

    if (mediaIdEntrante && tipoMediaEntrante) {
      const cfgMetaCli = await obtenerConfigMetaWhatsapp();
      if (tipoMediaEntrante === 'imagen') {
        const imgDesc = await descargarMediaMetaWhatsapp({
          mediaId: mediaIdEntrante,
          accessToken: cfgMetaCli.accessToken,
          graphVersion: cfgMetaCli.graphVersion,
        });
        if (imgDesc?.dataUri) {
          fotoUrlCliente = imgDesc.dataUri;
          const ultMsgConTraza = [...(sesion?.mensajes || [])]
            .reverse()
            .find((m) => m.trazaCascada?.candidatosInventario?.length > 0 || m.trazaCascada?.vehiculoDetectado);
          const ultCandHistorial =
            ultMsgConTraza?.trazaCascada?.candidatosInventario?.[0]?.nombre ||
            ultMsgConTraza?.trazaCascada?.subConsultasDetectadas?.[0] ||
            '';
          const ultMsgClienteTexto = [...(sesion?.mensajes || [])]
            .reverse()
            .find((m) => m.autor === 'cliente' && m.texto && !String(m.texto).startsWith('📷'))?.texto || '';
          const repuestoInferidoMsgPrevio = ultMsgClienteTexto
            ? extraerRepuestoYCategoria(ultMsgClienteTexto, sesion?.vehiculoContexto || null).resumenRepuesto
            : '';
          const repuestoCtxWsp =
            sesion?.carritoCotizado?.[sesion.carritoCotizado.length - 1]?.nombre ||
            sesion?.repuestoPendienteContexto?.resumenRepuesto ||
            ultCandHistorial ||
            repuestoInferidoMsgPrevio ||
            '';
          const vehiculoCtxWsp =
            sesion?.vehiculoContexto ||
            ultMsgConTraza?.trazaCascada?.vehiculoDetectado ||
            null;
          const analisisImgCli = await analizarMultimediaClienteAgente1({
            mensajeTexto: textoEntrante || '',
            imagenBase64: imgDesc.base64,
            imagenMimeType: imgDesc.mimeType || 'image/jpeg',
            vehiculoContexto: vehiculoCtxWsp,
            repuestoContexto: repuestoCtxWsp,
          }).catch(() => null);
          if (analisisImgCli) {
            lecturaImagenIaCliente =
              analisisImgCli.descripcionVisual || analisisImgCli.repuestoDetectado || '';
            textoSintetizadoIaCliente = analisisImgCli.textoSintetizadoBusqueda || '';
            patenteExtraidaIaCliente = analisisImgCli.patenteDetectada || '';
            vehiculoExtraidoIaCliente = analisisImgCli.vehiculoExtraidoFoto || null;
          }
        }
      } else if (tipoMediaEntrante === 'audio') {
        const audDesc = await descargarMediaMetaWhatsapp({
          mediaId: mediaIdEntrante,
          accessToken: cfgMetaCli.accessToken,
          graphVersion: cfgMetaCli.graphVersion,
        });
        if (audDesc?.base64) {
          const analisisAudCli = await analizarMultimediaClienteAgente1({
            mensajeTexto: textoEntrante || '',
            audioBase64: audDesc.base64,
            audioMimeType: audDesc.mimeType || 'audio/ogg',
            vehiculoContexto: sesion?.vehiculoContexto || null,
          }).catch(() => null);
          if (analisisAudCli?.transcripcionAudio) {
            transcripcionAudioCliente = analisisAudCli.transcripcionAudio;
            textoSintetizadoIaCliente =
              analisisAudCli.textoSintetizadoBusqueda || analisisAudCli.transcripcionAudio;
            patenteExtraidaIaCliente = analisisAudCli.patenteDetectada || '';
          }
        }
      }
    }

    const textoEtiquetaAdjunto =
      textoEntrante ||
      (fotoUrlCliente
        ? lecturaImagenIaCliente
          ? `📷 ${lecturaImagenIaCliente}`
          : ''
        : transcripcionAudioCliente
        ? `🎙️ "${transcripcionAudioCliente}"`
        : '[Adjunto enviado por WhatsApp]');

    const msgCliente = {
      id: wamid || `msg-cli-${Date.now()}`,
      autor: 'cliente',
      texto: textoEtiquetaAdjunto,
      transcripcionAudio: transcripcionAudioCliente,
      lecturaImagenIa: lecturaImagenIaCliente,
      textoSintetizadoIa: textoSintetizadoIaCliente,
      patenteExtraidaIa: patenteExtraidaIaCliente,
      vehiculoExtraidoIa: vehiculoExtraidoIaCliente,
      fotoUrl: fotoUrlCliente,
      tipoAdjunto: tipoAdjuntoCliente || (msg.type !== 'text' ? msg.type : ''),
      mediaIdMeta: mediaIdEntrante,
      creadoEn: now,
    };

    // Re-leer mensajes actuales desde Firestore justo antes de insertar para NO sobrescribir
    // cuando llegan 3 fotos en la misma fracción de segundo
    const snapActual = await docRef.get();
    const mensajesExistentes = snapActual.exists
      ? Array.isArray(snapActual.data()?.mensajes)
        ? snapActual.data().mensajes
        : []
      : sesion.mensajes || [];
    const idxPrev = mensajesExistentes.findIndex((m) => m.id === msgCliente.id);
    if (idxPrev >= 0) {
      return res.status(200).json({
        received: true,
        duplicateInFirestore: true,
        wamid: msgCliente.id,
        sesionId: sesionDocId,
      });
    }
    const mensajesConEntrante = [...mensajesExistentes, msgCliente];
    await docRef.set(
      {
        estado: 'activa',
        archivadaEnBandeja: false,
        clienteNombre: perfilNombre || sesion.clienteNombre,
        clienteTelefono: `+${remitenteTel}`,
        phoneNumberIdMeta: phoneNumberIdReceptor || sesion.phoneNumberIdMeta || null,
        mensajes: mensajesConEntrante,
        updatedAt: now,
      },
      { merge: true }
    );

    // Si un ejecutivo humano tomó el control de esta conversación (`controlHumanoActivo: true`),
    // el mensaje del cliente ya quedó registrado en el chat pero Repuestín IA NO responde automáticamente.
    if (snapActual.data()?.controlHumanoActivo === true || sesion.controlHumanoActivo === true) {
      return res.status(200).json({
        received: true,
        handledBy: 'control_humano_activo_ia_pausada',
        sesionId: sesionDocId,
      });
    }

    // ─── VENTANA DE ESPERA DE 5 SEGUNDOS DESDE EL ÚLTIMO MENSAJE DEL CLIENTE ──
    let buffer = BUFFERS_MENSAJES_WSP.get(sesionDocId);
    if (buffer) {
      // Si había un mensaje previo esperando los 5s, cancelar su timer y cerrar el HTTP request anterior con 200 OK
      if (buffer.timer) clearTimeout(buffer.timer);
      if (typeof buffer.resolverEsperaPrevia === 'function') {
        buffer.resolverEsperaPrevia({ agrupadoEnSiguienteMensaje: true });
      }
      buffer.mensajesAcumulados.push(msgCliente);
      buffer.ultimoWamid = wamid || buffer.ultimoWamid;
      buffer.phoneNumberIdReceptor = phoneNumberIdReceptor || buffer.phoneNumberIdReceptor;
      buffer.perfilNombre = perfilNombre || buffer.perfilNombre;
    } else {
      buffer = {
        sesionDocId,
        remitenteTel,
        perfilNombre,
        phoneNumberIdReceptor,
        ultimoWamid: wamid,
        mensajesAcumulados: [msgCliente],
        timer: null,
        resolverEsperaPrevia: null,
      };
      BUFFERS_MENSAJES_WSP.set(sesionDocId, buffer);
    }

    const resultadoEspera = await new Promise((resolve) => {
      buffer.resolverEsperaPrevia = resolve;
      buffer.timer = setTimeout(() => {
        resolve({ ejecutarAhora: true });
      }, DEBOUNCE_MENSAJES_WSP_MS);
    });

    // Si llegó otro mensaje del mismo cliente antes de cumplirse los 5 segundos, este webhook termina en 200 OK y el nuevo mensaje toma el relevo
    if (resultadoEspera?.agrupadoEnSiguienteMensaje || resultadoEspera?.canceladoPorControlHumano) {
      return res.status(200).json({
        received: true,
        buffered: Boolean(resultadoEspera?.agrupadoEnSiguienteMensaje),
        canceladoPorControlHumano: Boolean(resultadoEspera?.canceladoPorControlHumano),
        debounceMs: DEBOUNCE_MENSAJES_WSP_MS,
        sesionId: sesionDocId,
      });
    }

    // Se cumplieron los 5 segundos sin nuevos mensajes -> consumir el buffer y responder todo como una sola solicitud
    BUFFERS_MENSAJES_WSP.delete(sesionDocId);
    const mensajesRafaga = buffer.mensajesAcumulados || [msgCliente];
    const textoUnificado = mensajesRafaga
      .map((m) => {
        const txt = String(m.texto || '')
          .replace(/^(?:📷\s*)?Muestra\s+f[ií]sica\s+instalada\s+en\s+el\s+veh[ií]culo\s+correspondiente\s+a\s+/i, '')
      .replace(/^(?:📷\s*)?Muestra\s+f[ií]sica\s+de\s+/i, '')
          .replace(/^📷\s*/i, '')
          .replace(/^🎙️\s*"|"\s*$/g, '')
          .trim();
        if (txt === '[Adjunto enviado por WhatsApp]' || txt === '[Fotografía enviada por WhatsApp]') {
          return '';
        }
        return txt;
      })
      .filter(Boolean)
      .join('\n');

    const fotosRafaga = mensajesRafaga.map((m) => m.fotoUrl).filter(Boolean);
    const audiosRafaga = mensajesRafaga.map((m) => m.transcripcionAudio).filter(Boolean);
    const sintetizadosIaRafaga = mensajesRafaga.map((m) => m.textoSintetizadoIa).filter(Boolean);
    const patentesIaRafaga = mensajesRafaga.map((m) => m.patenteExtraidaIa).filter(Boolean);
    const lecturasIaRafaga = mensajesRafaga.map((m) => m.lecturaImagenIa).filter(Boolean);
    const vehiculosIaRafaga = mensajesRafaga.map((m) => m.vehiculoExtraidoIa).filter(Boolean);
    const ultimaFotoRafaga = fotosRafaga[fotosRafaga.length - 1] || '';
    const transcripcionUnificada = audiosRafaga.join(' · ');
    const textoIaCombinado = sintetizadosIaRafaga.join(' ');
    const patenteDetectadaEnFotoOAudio = patentesIaRafaga[patentesIaRafaga.length - 1] || '';
    const ultimaLecturaImagenIa = lecturasIaRafaga[lecturasIaRafaga.length - 1] || '';
    const ultimoVehiculoExtraidoFoto = vehiculosIaRafaga[vehiculosIaRafaga.length - 1] || null;

    // Re-leer la sesión fresca de Firestore para incluir todas las burbujas guardadas durante la ráfaga
    const snapFresco = await docRef.get();
    const sesionFresca = snapFresco.exists
      ? { id: snapFresco.id, ...snapFresco.data() }
      : { ...sesion, mensajes: mensajesConEntrante };

    if (sesionFresca.controlHumanoActivo === true) {
      return res.status(200).json({
        received: true,
        handledBy: 'control_humano_activo_ia_pausada',
        sesionId: sesionDocId,
      });
    }

    const textoClienteFinalCascada = [textoUnificado, textoIaCombinado]
      .filter(Boolean)
      .join(' ')
      .trim();

    const soloEnvioAudioSinTranscripcion =
      !textoClienteFinalCascada &&
      !transcripcionUnificada &&
      !ultimaFotoRafaga &&
      mensajesRafaga.some((m) => m.tipoAdjunto === 'audio');

    const resultadoCascada = soloEnvioAudioSinTranscripcion
      ? {
          vehiculoDetectado: sesionFresca.vehiculoContexto || null,
          carritoCotizado: sesionFresca.carritoCotizado || [],
          comunaCliente: sesionFresca.comunaCliente || null,
          modalidadEntrega: sesionFresca.modalidadEntrega || null,
          pedidoActivo: sesionFresca.pedidoActivo || null,
          flujoCompra: sesionFresca.flujoCompra || null,
          repuestoPendienteContexto: sesionFresca.repuestoPendienteContexto || null,
          confirmacionMesaWspPendiente: sesionFresca.confirmacionMesaWspPendiente || null,
          escalamientosAbiertos: sesionFresca.escalamientosAbiertos || [],
          solicitudesWspAbiertas: sesionFresca.solicitudesWspAbiertas || [],
          respuestaTexto:
            '🎙️ Recibí tu audio, pero no se alcanzó a escuchar con claridad. ¿Me puedes escribir en un mensajito qué repuesto buscas y para qué vehículo (o enviarme el audio nuevamente)?',
          trazaCascada: {
            accionTomada: 'audio_no_audible_solicitar_texto',
            intencionConversacional: 'AUDIO_SIN_TRANSCRIPCION',
            vehiculoDetectado: sesionFresca.vehiculoContexto || null,
            reglasConocimientoAplicadas: [],
            candidatosInventario: [],
            escalamientoCreado: null,
            solicitudWspCreada: null,
          },
        }
      : await ejecutarCascadaAgenteOmnicanal({
          sesion: sesionFresca,
          textoCliente: textoClienteFinalCascada || transcripcionUnificada,
          transcripcionAudio: transcripcionUnificada,
          fotoUrl: ultimaFotoRafaga,
          patenteForzada: patenteDetectadaEnFotoOAudio,
          vehiculoExtraidoFoto: ultimoVehiculoExtraidoFoto,
          lecturaImagenIa: ultimaLecturaImagenIa,
        });

    // Re-leer mensajes actuales desde Firestore justo después de ejecutar la cascada para no pisar burbujas concurrentes
    const snapPostCascada = await docRef.get().catch(() => null);
    const mensajesBasePost = snapPostCascada?.exists
      ? Array.isArray(snapPostCascada.data()?.mensajes)
        ? snapPostCascada.data().mensajes
        : sesionFresca.mensajes || []
      : sesionFresca.mensajes || [];

    const ultMsgEnSesion = mensajesBasePost[mensajesBasePost.length - 1] || null;
    const msDesdeUltAgente =
      ultMsgEnSesion?.autor === 'agente_ia' && ultMsgEnSesion?.creadoEn
        ? Date.now() - (Date.parse(ultMsgEnSesion.creadoEn) || 0)
        : Infinity;

    // Evitar enviar un segundo mensaje redundante "Tengo en pantalla tu cotización de..." pocos segundos después de haber enviado la cotización
    if (
      msDesdeUltAgente < 15000 &&
      /^Tengo en pantalla tu cotizaci[oó]n de/i.test(String(resultadoCascada.respuestaTexto || ''))
    ) {
      return res.status(200).json({
        received: true,
        suppressedRedundantFollowup: true,
        sesionId: sesionDocId,
      });
    }

    const msgAgente = {
      id: `msg-ia-${Date.now() + 1}`,
      autor: 'agente_ia',
      texto: resultadoCascada.respuestaTexto,
      creadoEn: new Date().toISOString(),
      trazaCascada: resultadoCascada.trazaCascada,
      mensajesAgrupadosCount: mensajesRafaga.length,
    };

    const mensajesActualizados = [...mensajesBasePost, msgAgente];
    const dataPostCascada = snapPostCascada?.exists ? snapPostCascada.data() || {} : {};
    const ultTrazaConVehiculo = [...mensajesBasePost]
      .reverse()
      .find((m) => m.trazaCascada?.vehiculoDetectado)?.trazaCascada?.vehiculoDetectado || null;
    const ultTrazaConCarrito = [...mensajesBasePost]
      .reverse()
      .find((m) => Array.isArray(m.trazaCascada?.candidatosInventario) && m.trazaCascada.candidatosInventario.length > 0)
      ?.trazaCascada?.candidatosInventario || [];

    const vehiculoContexto = resultadoCascada.reiniciarVehiculo
      ? null
      : resultadoCascada.vehiculoDetectado ||
        dataPostCascada.vehiculoContexto ||
        sesionFresca.vehiculoContexto ||
        ultTrazaConVehiculo ||
        null;
    const carritoEfectivoGuardar =
      resultadoCascada.reiniciarVehiculo
        ? []
        : Array.isArray(resultadoCascada.carritoCotizado)
        ? resultadoCascada.carritoCotizado
        : Array.isArray(dataPostCascada.carritoCotizado) && dataPostCascada.carritoCotizado.length > 0
        ? dataPostCascada.carritoCotizado
        : Array.isArray(sesionFresca.carritoCotizado) && sesionFresca.carritoCotizado.length > 0
        ? sesionFresca.carritoCotizado
        : ultTrazaConCarrito;

    const camposActualizados = {
      estado: 'activa',
      archivadaEnBandeja: false,
      clienteNombre: buffer.perfilNombre || sesionFresca.clienteNombre,
      clienteTelefono: `+${remitenteTel}`,
      phoneNumberIdMeta:
        buffer.phoneNumberIdReceptor || sesionFresca.phoneNumberIdMeta || null,
      vehiculoContexto,
      carritoCotizado: carritoEfectivoGuardar,
      comunaCliente: resultadoCascada.comunaCliente ?? sesionFresca.comunaCliente ?? null,
      modalidadEntrega: resultadoCascada.modalidadEntrega ?? sesionFresca.modalidadEntrega ?? null,
      pedidoActivo: resultadoCascada.pedidoActivo ?? sesionFresca.pedidoActivo ?? null,
      flujoCompra:
        resultadoCascada.flujoCompra !== undefined
          ? resultadoCascada.flujoCompra
          : sesionFresca.flujoCompra ?? null,
      repuestoPendienteContexto:
        resultadoCascada.repuestoPendienteContexto !== undefined
          ? resultadoCascada.repuestoPendienteContexto
          : sesionFresca.repuestoPendienteContexto ?? null,
      confirmacionMesaWspPendiente:
        resultadoCascada.confirmacionMesaWspPendiente !== undefined
          ? resultadoCascada.confirmacionMesaWspPendiente
          : sesionFresca.confirmacionMesaWspPendiente ?? null,
      variantesPendientesEleccion:
        resultadoCascada.variantesPendientesEleccion !== undefined
          ? resultadoCascada.variantesPendientesEleccion
          : sesionFresca.variantesPendientesEleccion ?? null,
      escalamientosAbiertos:
        resultadoCascada.escalamientosAbiertos ?? sesionFresca.escalamientosAbiertos ?? [],
      solicitudesWspAbiertas:
        resultadoCascada.solicitudesWspAbiertas ?? sesionFresca.solicitudesWspAbiertas ?? [],
      mensajes: mensajesActualizados,
      updatedAt: new Date().toISOString(),
    };

    await docRef.set(camposActualizados, { merge: true });

    // Solo adjuntar foto de estudio por WhatsApp cuando:
    //  1) Es una cotización nueva en este turno (`cotizacion_directa` o `cotizacion_parcial_con_mesa_wsp`) o el cliente pidió foto explícitamente, Y
    //  2) Esa misma foto/SKU no fue enviada ya en mensajes previos de la sesión (salvo que el cliente pida ver la foto de nuevo).
    const accionActual = resultadoCascada.trazaCascada?.accionTomada || '';
    const pidioFotoExplicita = /\b(FOTO|FOTOS|IMAGEN|IMAGENES|VERLO|MOSTRAR)\b/i.test(textoUnificado);
    const permiteAdjuntarFotoProducto =
      accionActual === 'cotizacion_directa' ||
      accionActual === 'cotizacion_parcial_con_mesa_wsp' ||
      pidioFotoExplicita;

    const skusConFotoYaEnviada = new Set();
    if (!pidioFotoExplicita) {
      for (const mPrev of sesionFresca.mensajes || []) {
        if (mPrev.autor !== 'agente_ia' && mPrev.rol !== 'agente') continue;
        if (mPrev.imagenEnviadaSku) {
          skusConFotoYaEnviada.add(mPrev.imagenEnviadaSku);
        }
        const candsPrev = mPrev.trazaCascada?.candidatosInventario || [];
        if (
          mPrev.trazaCascada?.accionTomada === 'cotizacion_directa' ||
          mPrev.trazaCascada?.accionTomada === 'cotizacion_parcial_con_mesa_wsp'
        ) {
          for (const cp of candsPrev) {
            if (cp?.skuPublicoFrp && cp?.imagenUrl) {
              skusConFotoYaEnviada.add(cp.skuPublicoFrp);
            }
          }
        }
      }
    }

    const candidatoConFoto = permiteAdjuntarFotoProducto
      ? (resultadoCascada.trazaCascada?.candidatosInventario || []).find(
          (c) =>
            c.imagenUrl &&
            /^https:\/\//i.test(c.imagenUrl) &&
            (!c.skuPublicoFrp || !skusConFotoYaEnviada.has(c.skuPublicoFrp))
        )
      : null;

    if (candidatoConFoto?.skuPublicoFrp) {
      msgAgente.imagenEnviadaSku = candidatoConFoto.skuPublicoFrp;
      await docRef.set({ mensajes: mensajesActualizados }, { merge: true });
    }

    const envioMeta = await enviarRespuestaClienteMetaWhatsapp({
      telefonoDestino: remitenteTel,
      texto: resultadoCascada.respuestaTexto,
      imagenUrl: candidatoConFoto?.imagenUrl || '',
      captionImagen: candidatoConFoto
        ? `${candidatoConFoto.nombre} (${candidatoConFoto.skuPublicoFrp}) — $${Number(
            candidatoConFoto.precioVentaConIva || 0
          ).toLocaleString('es-CL')} IVA inc.`
        : '',
      phoneNumberIdOverride: buffer.phoneNumberIdReceptor,
      replyToMessageId: buffer.ultimoWamid || wamid,
    });

    return res.status(200).json({
      received: true,
      handledBy: 'repuestin_agente_omnicanal',
      sesionId: sesionDocId,
      mensajesAgrupados: mensajesRafaga.length,
      textoUnificado,
      envioMeta,
    });
  } catch (err) {
    console.error('[Meta-WSP Webhook Error]:', err);
    return res.status(200).json({ received: true, error: err.message });
  }
}

router.get('/webhook', manejarWebhookGetMeta);
router.post('/webhook', manejarWebhookPostMeta);

// ─────────────────────────────────────────────────────────────────────────────
// GET y POST /api/agente-omnicanal/config-meta
// Permite consultar y actualizar en caliente las credenciales de Meta Cloud API
// (Phone Number ID, WABA ID, Access Token y Verify Token) para Repuestín
// ─────────────────────────────────────────────────────────────────────────────
router.get('/config-meta', async (req, res, next) => {
  try {
    const cfg = await obtenerConfigMetaWhatsapp({ forceRefresh: true });
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const maskToken = (tok = '') => {
      const s = String(tok || '').trim();
      if (!s) return '';
      if (s.length <= 8) return '***';
      return `${s.slice(0, 4)}***${s.slice(-3)}`;
    };
    res.json({
      success: true,
      data: {
        phoneNumberId: cfg.phoneNumberId || '',
        wabaId: cfg.wabaId || '',
        tieneVerifyToken: Boolean(cfg.verifyToken),
        verifyTokenPreview: maskToken(cfg.verifyToken),
        numeroPublico: cfg.numeroPublico,
        nombreAgente: cfg.nombreAgente,
        graphVersion: cfg.graphVersion,
        activo: cfg.activo,
        tieneAccessToken: Boolean(cfg.accessToken),
        accessTokenPreview: maskToken(cfg.accessToken),
        webhookUrls: {
          principal: 'https://facilrepuestos-api-pr2w3ogrsq-tl.a.run.app/api/agente-omnicanal/webhook',
          alternativaAgenteWeb:
            'https://facilrepuestos-agente-web-pr2w3ogrsq-tl.a.run.app/api/agente-omnicanal/webhook',
          actualHost: `${baseUrl}/api/agente-omnicanal/webhook`,
        },
        updatedAt: cfg.updatedAt,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/config-meta', async (req, res, next) => {
  try {
    const prev = await obtenerConfigMetaWhatsapp({ forceRefresh: true });
    const {
      accessToken,
      phoneNumberId,
      wabaId,
      verifyToken,
      numeroPublico,
      nombreAgente,
      activo,
    } = req.body || {};

    const nuevoDoc = {
      accessToken:
        accessToken !== undefined ? String(accessToken).trim() : prev.accessToken,
      phoneNumberId:
        phoneNumberId !== undefined ? String(phoneNumberId).trim() : prev.phoneNumberId,
      wabaId: wabaId !== undefined ? String(wabaId).trim() : prev.wabaId,
      verifyToken:
        verifyToken !== undefined && String(verifyToken).trim()
          ? String(verifyToken).trim()
          : prev.verifyToken || 'facilrepuestos_wsp_verify',
      numeroPublico:
        numeroPublico !== undefined
          ? String(numeroPublico).replace(/\D/g, '')
          : prev.numeroPublico || '56921109851',
      nombreAgente:
        nombreAgente !== undefined
          ? String(nombreAgente).trim()
          : prev.nombreAgente || 'Repuestín · FácilRepuestos.cl',
      graphVersion: 'v21.0',
      activo: activo !== undefined ? Boolean(activo) : true,
      updatedAt: new Date().toISOString(),
    };

    await db.collection(COLECCION_CONFIG_SISTEMA).doc(DOC_CONFIG_META_WSP).set(nuevoDoc, { merge: true });
    cacheConfigMeta = { data: null, loadedAt: 0 };

    // Si hay token y phoneNumberId, verificar conectividad real contra Meta Graph API
    let verificacionGraph = null;
    if (nuevoDoc.accessToken && nuevoDoc.phoneNumberId) {
      try {
        const rGraph = await fetch(
          `https://graph.facebook.com/v21.0/${nuevoDoc.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,code_verification_status`,
          {
            headers: { Authorization: `Bearer ${nuevoDoc.accessToken}` },
          }
        );
        verificacionGraph = {
          ok: rGraph.ok,
          status: rGraph.status,
          detalle: await rGraph.json(),
        };
      } catch (e) {
        verificacionGraph = { ok: false, error: e.message };
      }
    }

    const maskTokenPost = (tok = '') => {
      const s = String(tok || '').trim();
      if (!s) return '';
      if (s.length <= 8) return '***';
      return `${s.slice(0, 4)}***${s.slice(-3)}`;
    };
    res.json({
      success: true,
      data: {
        phoneNumberId: nuevoDoc.phoneNumberId,
        wabaId: nuevoDoc.wabaId,
        tieneVerifyToken: Boolean(nuevoDoc.verifyToken),
        verifyTokenPreview: maskTokenPost(nuevoDoc.verifyToken),
        numeroPublico: nuevoDoc.numeroPublico,
        nombreAgente: nuevoDoc.nombreAgente,
        tieneAccessToken: Boolean(nuevoDoc.accessToken),
        accessTokenPreview: maskTokenPost(nuevoDoc.accessToken),
        verificacionGraph,
        updatedAt: nuevoDoc.updatedAt,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET y POST /api/agente-omnicanal/nodos-despacho
// Administración de Talleres / Nodos de Despacho (Multi-Hub: Enrique Olivares 224 + futuros talleres)
// ─────────────────────────────────────────────────────────────────────────────
router.get('/nodos-despacho', async (_req, res, next) => {
  try {
    const nodos = await obtenerNodosDespachoActivos(db);
    res.json({
      success: true,
      data: {
        nodos,
        tallasLogisticas: TALLAS_LOGISTICAS,
        tarifasRmAnillos: TARIFAS_RM_ANILLOS,
        macrozonasRegiones: MACROZONAS_REGIONES,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/nodos-despacho', async (req, res, next) => {
  try {
    const {
      id,
      nombre,
      direccion,
      comuna,
      region = 'Región Metropolitana',
      vehiculoFlota = 'Peugeot Partner / Furgón Utilitario',
      activo = true,
      esPrincipal = false,
      coberturaAnillos = null,
    } = req.body || {};

    if (!nombre || !direccion || !comuna) {
      return res.status(400).json({
        success: false,
        error: 'Se requieren nombre, direccion y comuna del taller/nodo de despacho.',
      });
    }

    const docId =
      id ||
      `hub-${String(comuna)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString().slice(-4)}`;

    const payload = {
      id: docId,
      nombre: String(nombre).trim(),
      direccion: String(direccion).trim(),
      comuna: String(comuna).trim(),
      region: String(region).trim(),
      vehiculoFlota: String(vehiculoFlota).trim(),
      activo: Boolean(activo),
      esPrincipal: Boolean(esPrincipal),
      permiteRetiroTienda: true,
      permiteDeliveryExpress: true,
      coberturaAnillos: coberturaAnillos || NODOS_DESPACHO_DEFAULT[0].coberturaAnillos,
      actualizadoEn: new Date().toISOString(),
    };

    await db.collection('nodos_despacho').doc(docId).set(payload, { merge: true });
    const nodos = await obtenerNodosDespachoActivos(db);

    res.json({
      success: true,
      data: {
        nodoGuardado: payload,
        nodosActivos: nodos,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/agente-omnicanal/cotizar-despacho
// Cotiza en tiempo real el valor de despacho pre-pagado según dirección/comuna y carrito
// ─────────────────────────────────────────────────────────────────────────────
router.post('/cotizar-despacho', async (req, res, next) => {
  try {
    const {
      direccionOComuna = '',
      items = [],
      modalidad = 'Despacho a domicilio',
    } = req.body || {};
    const nodosActivos = await obtenerNodosDespachoActivos(db);
    const cotizacion = cotizarDespachoAnticipado({
      direccionOComuna,
      itemsCarrito: Array.isArray(items) && items.length > 0 ? items : [{ nombre: 'Repuesto Estándar' }],
      nodosActivos,
      modalidad,
    });
    res.json({
      success: true,
      data: cotizacion,
    });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/agente-omnicanal/sincronizar-zonas-woo
// Configura las Zonas de Despacho en WooCommerce (RM Furgón desde Enrique Olivares 224 + Regiones Prepagado)
// ─────────────────────────────────────────────────────────────────────────────
router.post('/sincronizar-zonas-woo', async (_req, res, next) => {
  try {
    const resultado = await sincronizarZonasDespachoWooCommerce();
    res.json({
      success: true,
      data: resultado,
    });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GOOGLE CLOUD CX · QUALITY AI & CONVERSATIONAL INSIGHTS
// Evalúa automáticamente las conversaciones de WhatsApp, detecta fricción y permite
// inyectar mejoras en 1 clic al cerebro de cualquiera de los 6 agentes.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/cx-insights', async (_req, res, next) => {
  try {
    const snap = await db.collection(COLECCION_SESIONES_AGENTE).get();
    const ahoraMs = Date.now();
    const sesionesActivas = [];

    for (const d of snap.docs) {
      const data = d.data() || {};
      if (data.canal === 'web_cliente' || d.id.startsWith('ses-omni-demo')) continue;
      if (data.archivadaEnBandeja === true || data.estado === 'cerrada') continue;
      const tsRef = Date.parse(data.updatedAt || data.createdAt || '') || 0;
      if (tsRef < CORTE_LIMPIEZA_HISTORICOS_MS || ahoraMs - tsRef > VENTANA_ACTIVA_24H_MS) continue;
      sesionesActivas.push({ id: d.id, ...data });
    }

    const dashboardCx = construirDashboardCxBandeja(sesionesActivas);
    res.json({
      success: true,
      data: dashboardCx,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/cx-insights/auditar-ia/:sesionId', async (req, res, next) => {
  try {
    const docRef = db.collection(COLECCION_SESIONES_AGENTE).doc(req.params.sesionId);
    const snap = await docRef.get();
    if (!snap.exists) {
      return res.status(404).json({ success: false, error: 'Sesión no encontrada para auditar' });
    }
    const sesion = { id: snap.id, ...snap.data() };
    const auditoriaIa = await auditarSesionProfundaConGeminiCx(sesion);
    res.json({
      success: true,
      data: auditoriaIa,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/cx-insights/aplicar-mejora', async (req, res, next) => {
  try {
    const {
      sesionId = '',
      agenteDestinoId = 'agente1_recepcion',
      reglaNuevaParaInyectar = '',
      tituloMejora = '',
    } = req.body || {};

    const resultado = await aplicarMejoraCxAAgente({
      sesionId,
      agenteDestinoId,
      reglaNuevaParaInyectar,
      tituloMejora,
    });

    res.json({
      success: true,
      data: resultado,
    });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// ACTUALIZACIÓN DE FOTOS DE PERFIL Y NOMBRES SEPARADOS EN META WHATSAPP CLOUD API:
//  1) +56 9 2110 9851 (ID 1492165227305531) -> "Repuestin Facil Repuesto" + `repuestin-avatar.jpg`
//  2) +56 9 5096 0294 (ID 1438078979396084) -> "Compras Repuesto" + `compras-repuesto-avatar.jpg`
// ─────────────────────────────────────────────────────────────────────────────
async function subirImagenPerfilAMetaResumable({ archivoRelativo, appId, accessToken, graphVersion }) {
  const posiblesRutas = [
    path.resolve(process.cwd(), `public/${archivoRelativo}`),
    path.resolve(process.cwd(), `assets/${archivoRelativo}`),
    path.resolve(process.cwd(), `server/assets/${archivoRelativo}`),
    path.resolve(process.cwd(), `client/public/${archivoRelativo}`),
    path.resolve(process.cwd(), `client/dist/${archivoRelativo}`),
    path.resolve(process.cwd(), `dist/${archivoRelativo}`),
  ];
  const rutaArchivo = posiblesRutas.find((p) => fs.existsSync(p));
  if (!rutaArchivo) {
    return { handle: null, error: `Archivo ${archivoRelativo} no encontrado` };
  }

  try {
    const fileBuffer = fs.readFileSync(rutaArchivo);
    const startUrl = `https://graph.facebook.com/${graphVersion}/${appId}/uploads?file_length=${fileBuffer.length}&file_type=image/jpeg&access_token=${encodeURIComponent(accessToken)}`;
    const rStart = await fetch(startUrl, { method: 'POST' });
    const dataStart = await rStart.json();
    const uploadId = dataStart?.id;

    if (!uploadId) {
      return {
        handle: null,
        error: dataStart?.error?.message || JSON.stringify(dataStart),
      };
    }

    const uploadUrl = `https://graph.facebook.com/${graphVersion}/${uploadId}`;
    const rUpload = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        Authorization: `OAuth ${accessToken}`,
        file_offset: '0',
        'Content-Type': 'image/jpeg',
      },
      body: fileBuffer,
    });
    const dataUpload = await rUpload.json();
    if (dataUpload?.h) {
      return { handle: dataUpload.h, error: null };
    }
    return {
      handle: null,
      error: dataUpload?.error?.message || JSON.stringify(dataUpload),
    };
  } catch (err) {
    return { handle: null, error: err.message };
  }
}

async function sincronizarPerfilYFotoMetaWhatsapp() {
  const cfg = await obtenerConfigMetaWhatsapp({ forceRefresh: true });
  if (!cfg.accessToken) {
    return { ok: false, error: 'No hay accessToken de Meta configurado' };
  }

  const appId = process.env.META_APP_ID || '1639558204581901';

  const [uploadRepuestin, uploadCompras] = await Promise.all([
    subirImagenPerfilAMetaResumable({
      archivoRelativo: 'repuestin-avatar.jpg',
      appId,
      accessToken: cfg.accessToken,
      graphVersion: cfg.graphVersion,
    }),
    subirImagenPerfilAMetaResumable({
      archivoRelativo: 'compras-repuesto-avatar.jpg',
      appId,
      accessToken: cfg.accessToken,
      graphVersion: cfg.graphVersion,
    }),
  ]);

  const perfilesConfigurar = [
    {
      phoneId: cfg.phoneNumberId || '1492165227305531',
      nombre: 'Repuestin Facil Repuesto',
      etiqueta: 'Repuestin Facil Repuesto (+56921109851 · Clientes)',
      handleFoto: uploadRepuestin.handle,
      errorFoto: uploadRepuestin.error,
      about: 'Repuestin Facil Repuesto · facilrepuestos.cl',
      description:
        'Repuestin Facil Repuesto — Cotización inmediata de repuestos automotrices con retiro en Enrique Olivares 224, La Florida y despacho a todo Chile.',
      websites: ['https://facilrepuestos.cl'],
    },
    {
      phoneId: cfg.phoneNumberIdMesaB2b || '1438078979396084',
      nombre: 'Compras Repuesto',
      etiqueta: 'Compras Repuesto (+56950960294 · Mesa Abastecimiento)',
      handleFoto: uploadCompras.handle,
      errorFoto: uploadCompras.error,
      about: 'Compras Repuesto · Adquisiciones Automotrices',
      description:
        'Compras Repuesto — Mesa de Adquisiciones y Cotización Mayorista de Repuestos Automotrices en Santiago.',
      websites: ['https://facilrepuestos.cl'],
    },
  ].filter((x) => Boolean(x.phoneId));

  const resultadosPorNumero = [];
  for (const item of perfilesConfigurar) {
    try {
      const payloadPerfil = {
        messaging_product: 'whatsapp',
        about: item.about,
        address: 'Enrique Olivares 224, La Florida, Santiago de Chile',
        description: item.description,
        vertical: 'AUTO',
        websites: item.websites,
        ...(item.handleFoto ? { profile_picture_handle: item.handleFoto } : {}),
      };

      const rPerf = await fetch(
        `https://graph.facebook.com/${cfg.graphVersion}/${item.phoneId}/whatsapp_business_profile`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfg.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payloadPerfil),
        }
      );
      const dataPerf = await rPerf.json();
      resultadosPorNumero.push({
        phoneId: item.phoneId,
        nombre: item.nombre,
        etiqueta: item.etiqueta,
        ok: rPerf.ok,
        fotoActualizada: Boolean(item.handleFoto && rPerf.ok),
        errorFoto: item.errorFoto,
        respuestaMeta: dataPerf,
      });
    } catch (err) {
      resultadosPorNumero.push({
        phoneId: item.phoneId,
        nombre: item.nombre,
        etiqueta: item.etiqueta,
        ok: false,
        error: err.message,
      });
    }
  }

  await db
    .collection(COLECCION_CONFIG_SISTEMA)
    .doc(DOC_CONFIG_META_WSP)
    .set(
      {
        nombreAgente: 'Repuestin Facil Repuesto',
        avatarUrl: '/repuestin-avatar.jpg',
        nombreMesaB2b: 'Compras Repuesto',
        avatarMesaB2bUrl: '/compras-repuesto-avatar.jpg',
        perfilMetaSincronizadoEn: new Date().toISOString(),
      },
      { merge: true }
    )
    .catch(() => null);
  cacheConfigMeta = { data: null, loadedAt: 0 };

  return {
    ok: resultadosPorNumero.some((r) => r.ok),
    nombreAgenteClientes: 'Repuestin Facil Repuesto',
    nombreAgenteAbastecimiento: 'Compras Repuesto',
    fotoRepuestinSubida: Boolean(uploadRepuestin.handle),
    fotoComprasSubida: Boolean(uploadCompras.handle),
    resultadosPorNumero,
  };
}

router.post('/meta-perfil/actualizar', async (_req, res, next) => {
  try {
    const resultado = await sincronizarPerfilYFotoMetaWhatsapp();
    res.json({
      success: true,
      data: resultado,
    });
  } catch (err) {
    next(err);
  }
});

// Sincronizar la foto de perfil de Repuestín y descripción en Meta solo bajo demanda o con SYNC_META_PROFILE_ON_BOOT=1
const _timerMetaPerfil = setTimeout(() => {
  if (process.env.SYNC_META_PROFILE_ON_BOOT === '1') {
    sincronizarPerfilYFotoMetaWhatsapp().catch(() => null);
  }
}, 15000);
if (typeof _timerMetaPerfil.unref === 'function') _timerMetaPerfil.unref();

export {
  resolverVehiculoOmnicanal,
  extraerRepuestoYCategoria,
  extraerMultiplesRepuestos,
  detectarComunaOModalidadEntrega,
  esIntencionComprar,
  normalizarTextoAutomotriz,
};

export default router;


