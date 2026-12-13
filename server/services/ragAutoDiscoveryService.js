/**
 * server/services/ragAutoDiscoveryService.js
 *
 * TAREA AUTOMÁTICA DE AUTODESCUBRIMIENTO DE NUEVOS AUTOS, MODELOS Y MANUALES OFICIALES (RAG)
 * ──────────────────────────────────────────────────────────────────────────────────────────
 * Cumple la regla de Cero Invención y continúa el flujo de `control_manuales_v5.json`:
 *   1. Escanea en modo solo-lectura `vehiculos`, `inventario`, `ordenes`, `cotizaciones` y el Top Chile
 *      para detectar nuevos autos/modelos sin ficha RAG o sin manual oficial validado.
 *   2. Incorpora fichas base verificadas desde datos reales observados en Padrón/ERP (sin inventar motores).
 *   3. Busca manuales oficiales exclusivamente en dominios de fabricantes (bloqueando mirrors de terceros
 *      y verificando unicidad de URL para impedir contaminación cruzada como el caso Hilux/Yaris de v5).
 *   4. Incluye un Scheduler automático configurable en segundo plano (`timer.unref()`) + disparo manual.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleAuth } from 'google-auth-library';
import { db } from '../config/firebase.js';
import {
  COL_RAG_MODELOS,
  cargarCorpusRagEnMemoria,
  invalidarCacheRag,
  normalizarTextoRag,
} from './ragDiagnosticoService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RUTA_CONTROL_MANUALES = path.resolve(
  __dirname,
  '../data/rag/manuales_oficiales/control_manuales.json'
);

export const COL_COLA_AUTODESCUBRIMIENTO = 'rag_cola_autodescubrimiento';
const COL_CONFIG_SISTEMA = 'configuracion_sistema';
const DOC_CONFIG_SCHEDULER = 'rag_autodiscovery_config';

const GCP_PROJECT = process.env.GCP_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || 'facilrepuestos-prod';

const googleAuth = new GoogleAuth({
  scopes: ['https://www.googleapis.com/auth/cloud-platform'],
});

export const DOMINIOS_OFICIALES_PERMITIDOS = [
  'toyota.cl', 'toyota.com.ar', 'media.toyota.com.ar', 'toyota.com.co', 'toyota.com.pe', 'toyota.mx',
  'chevrolet.cl', 'chevrolet.com.ar', 'chevrolet.com.co',
  'chery.cl', 'omoda.cl', 'omodajaecco.cl',
  'kia.cl', 'kia.com',
  'hyundai.cl', 'hyundai.com.mx', 'hyundai.com',
  'nissan.cl', 'nissan-cdn.net', 'nissan.com.ar', 'nissan.com.mx',
  'mazda.cl', 'mazda.com.co', 'mazda.mx',
  'volkswagen.cl', 'volkswagen.com.ar', 'vw.com.mx',
  'renault.cl', 'renault.com.ar', 'cdn.group.renault.com',
  'byd.com', 'bydauto.cl',
  'geely.cl',
  'honda.cl', 'autos.honda.com.co', 'honda.mx',
  'peugeot.cl', 'peugeot.com.ar', 'citroen.cl', 'citroen.com.ar', 'servicios.fiat.com.ar', 'fiat.cl', 'ram.cl',
  'mitsubishi-motors.cl', 'mitsubishi-motors.com.ar', 'mitsubishi-motors.com.mx',
  'suzuki.cl', 'suzuki.com.mx', 'suzuki.com.co',
  'subaru.cl',
  'ford.cl', 'ford.com.ar', 'ford.mx',
  'mgmotor.cl', 'mgmotor.com.mx',
  'gwm.cl', 'haval.cl', 'greatwallmotors.cl',
  'changan.cl', 'jacautos.cl', 'maxus.cl',
];

export const DOMINIOS_TERCEROS_BLOQUEADOS = [
  'scribd.com', 'manualpdf.cl', 'manual.pe', 'manualslib.com', 'manualesdetodo.net',
  'academia.edu', 'slideshare.net', 'clubdel', 'forocoches', 'opinautos.com', 'pdfcoffee.com',
];

let _schedulerTimer = null;
let _schedulerConfigCache = null;

/**
 * Valida que una URL provenga estrictamente de un dominio oficial del fabricante y no de un mirror de terceros.
 */
export function esUrlDominioOficialFabricante(urlStr = '') {
  try {
    const u = new URL(String(urlStr).trim());
    if (!['https:', 'http:'].includes(u.protocol)) return false;
    const host = u.hostname.toLowerCase();

    if (DOMINIOS_TERCEROS_BLOQUEADOS.some((b) => host.includes(b))) {
      return false;
    }
    return DOMINIOS_OFICIALES_PERMITIDOS.some(
      (dom) => host === dom || host.endsWith(`.${dom}`)
    );
  } catch {
    return false;
  }
}

function construirIdCola(marca, modelo) {
  return normalizarTextoRag(`${marca}_${modelo}`)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * Sincroniza la cola en Firestore con el archivo semilla `control_manuales.json` (v5)
 * sin sobreescribir jamás estados `validado` ni `rechazado`.
 */
export async function sincronizarColaSemillaManuales() {
  let semilla = { lote_diario_sugerido: 15, manuales: [] };
  try {
    if (fs.existsSync(RUTA_CONTROL_MANUALES)) {
      semilla = JSON.parse(fs.readFileSync(RUTA_CONTROL_MANUALES, 'utf8'));
    }
  } catch {
    // continuar
  }

  const snapExistentes = await db.collection(COL_COLA_AUTODESCUBRIMIENTO).get();
  const existentesMap = new Map(snapExistentes.docs.map((d) => [d.id, d.data()]));

  for (const item of semilla.manuales || []) {
    const id = construirIdCola(item.marca, item.modelo);
    if (!id || existentesMap.has(id)) continue;

    const docData = {
      id,
      marca: normalizarTextoRag(item.marca),
      modelo: normalizarTextoRag(item.modelo),
      estado: item.estado || 'pendiente',
      urlFuente: item.url_fuente || '',
      driveFileId: item.drive_file_id || '',
      fechaVerificado: item.fecha_verificado || null,
      notas: item.notas || '',
      origenCola: 'control_manuales_v5',
      demandaDetectada: 1,
      updatedAt: new Date().toISOString(),
    };
    await db.collection(COL_COLA_AUTODESCUBRIMIENTO).doc(id).set(docData, { merge: true });
    existentesMap.set(id, docData);
  }

  return Array.from(existentesMap.values());
}

/**
 * Escanea de forma automática el ecosistema FácilRepuestos (`vehiculos`, `inventario`, `cotizaciones`, `ordenes`)
 * + el ranking Top Chile para descubrir nuevos autos/modelos y encolar los que aún no tienen ficha RAG o manual validado.
 */
export async function detectarBrechasYNuevosAutosEnEcosistema() {
  await sincronizarColaSemillaManuales();
  const corpus = await cargarCorpusRagEnMemoria({ forzar: true });

  const snapCola = await db.collection(COL_COLA_AUTODESCUBRIMIENTO).get();
  const colaMap = new Map(snapCola.docs.map((d) => [d.id, { id: d.id, ...d.data() }]));

  const modelosEnRagSet = new Set(
    corpus.modelos.map((m) => `${normalizarTextoRag(m.marca)}::${normalizarTextoRag(m.modelo)}`)
  );
  const manualesValidadosSet = new Set(
    corpus.manualesIndexados.map((m) => `${normalizarTextoRag(m.marca)}::${normalizarTextoRag(m.modelo)}`)
  );

  // Mapa acumulador de autos observados en operación real
  const candidatosDescubiertos = new Map();

  const registrarObservacion = ({ marca, modelo, anio = null, motor = '', fuente = 'erp' }) => {
    const mUp = normalizarTextoRag(marca);
    const modUp = normalizarTextoRag(modelo);
    if (!mUp || !modUp || mUp === 'MULTIMARCA' || modUp.length < 2) return;
    if (/^(TODOS|GENERAL|UNIVERSAL|VARIOS)$/.test(modUp)) return;

    const key = `${mUp}::${modUp}`;
    const actual = candidatosDescubiertos.get(key) || {
      marca: mUp,
      modelo: modUp,
      demanda: 0,
      anios: new Set(),
      motores: new Set(),
      fuentes: new Set(),
    };
    actual.demanda += 1;
    if (anio && anio >= 1995 && anio <= 2028) actual.anios.add(Number(anio));
    if (motor && motor.length >= 2) actual.motores.add(normalizarTextoRag(motor));
    actual.fuentes.add(fuente);
    candidatosDescubiertos.set(key, actual);
  };

  // 1. Todos los modelos del Top 45+ Chile que aún no tienen manual oficial validado
  for (const mod of corpus.modelos) {
    registrarObservacion({
      marca: mod.marca,
      modelo: mod.modelo,
      fuente: 'top_chile_anac',
    });
  }

  // 2. Vehículos reales registrados en padrón del taller (`vehiculos`)
  try {
    const snapVeh = await db.collection('vehiculos').limit(500).get();
    for (const d of snapVeh.docs) {
      const v = d.data() || {};
      registrarObservacion({
        marca: v.marca || v.make || '',
        modelo: v.modelo || v.model || '',
        anio: Number(v.anio || v.year || 0) || null,
        motor: v.motor || v.engine || '',
        fuente: 'padron_vehiculos',
      });
    }
  } catch {
    // continuar
  }

  // 3. Modelos declarados en `inventario` ERP (catálogo completo sin truncar)
  try {
    const snapInv = await db.collection('inventario').get();
    for (const d of snapInv.docs) {
      const it = d.data() || {};
      if (it.modelosCompatibles && typeof it.modelosCompatibles === 'object' && !Array.isArray(it.modelosCompatibles)) {
        for (const [marcaK, listaMods] of Object.entries(it.modelosCompatibles)) {
          if (Array.isArray(listaMods)) {
            for (const modNombre of listaMods) {
              registrarObservacion({ marca: marcaK, modelo: modNombre, fuente: 'inventario_erp' });
            }
          }
        }
      }
    }
  } catch {
    // continuar
  }

  let nuevosEncolados = 0;
  let fichasModeloCreadas = 0;

  for (const [key, obs] of candidatosDescubiertos.entries()) {
    const idCola = construirIdCola(obs.marca, obs.modelo);
    const tieneFichaModelo = modelosEnRagSet.has(key);
    const tieneManualValidado = manualesValidadosSet.has(key);

    // Si es un auto real del padrón/ERP que aún NO tenía ficha en `rag_modelos_chile`, crear ficha base verificada (sin inventar quiebres)
    if (!tieneFichaModelo && (obs.fuentes.has('padron_vehiculos') || obs.fuentes.has('inventario_erp'))) {
      const aniosArr = Array.from(obs.anios).sort((a, b) => a - b);
      const motoresArr = Array.from(obs.motores).slice(0, 5);
      const idMod = `mod_auto_${idCola}`;
      await db
        .collection(COL_RAG_MODELOS)
        .doc(idMod)
        .set(
          {
            id: idMod,
            marca: obs.marca,
            modelo: obs.modelo,
            rankingAnac: 99,
            segmento: 'Detectado en Padrón / ERP FácilRepuestos',
            aliases: [`${obs.marca} ${obs.modelo}`],
            marcasEquivalentes: [obs.marca],
            modelosFamiliaEquivalente: [obs.modelo],
            generaciones: [
              {
                nombre: 'Parque Circulante Registrado',
                anioDesde: aniosArr[0] || 2010,
                anioHasta: aniosArr[aniosArr.length - 1] || 2026,
                motores: motoresArr.length > 0 ? motoresArr : ['Por confirmar según patente/VIN'],
                combustibles: [],
              },
            ],
            quiebresCalcePorSistema: {},
            origenDato: 'autodescubrimiento_erp_padron',
            createdAt: new Date().toISOString(),
          },
          { merge: true }
        );
      modelosEnRagSet.add(key);
      fichasModeloCreadas += 1;
    }

    if (colaMap.has(idCola)) {
      const existente = colaMap.get(idCola);
      // Respetar regla estricta de control_manuales_v5: jamás pisar `validado` ni `rechazado`
      if (existente.estado !== 'validado' && existente.estado !== 'rechazado') {
        await db
          .collection(COL_COLA_AUTODESCUBRIMIENTO)
          .doc(idCola)
          .set(
            {
              demandaDetectada: Math.max(Number(existente.demandaDetectada || 1), obs.demanda),
              tieneFichaModeloRag: modelosEnRagSet.has(key),
              tieneManualValidado,
              updatedAt: new Date().toISOString(),
            },
            { merge: true }
          );
      }
      continue;
    }

    const nuevoItem = {
      id: idCola,
      marca: obs.marca,
      modelo: obs.modelo,
      estado: tieneManualValidado ? 'validado' : 'pendiente',
      urlFuente: '',
      fechaVerificado: tieneManualValidado ? new Date().toISOString().slice(0, 10) : null,
      notas: `Detectado automáticamente desde: ${Array.from(obs.fuentes).join(', ')}`,
      origenCola: Array.from(obs.fuentes).includes('top_chile_anac')
        ? 'brecha_top45_chile'
        : 'autodescubrimiento_erp_padron',
      demandaDetectada: obs.demanda,
      tieneFichaModeloRag: modelosEnRagSet.has(key),
      tieneManualValidado,
      aniosObservados: Array.from(obs.anios),
      motoresObservados: Array.from(obs.motores),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await db.collection(COL_COLA_AUTODESCUBRIMIENTO).doc(idCola).set(nuevoItem);
    colaMap.set(idCola, nuevoItem);
    nuevosEncolados += 1;
  }

  if (fichasModeloCreadas > 0) {
    invalidarCacheRag();
  }

  return {
    totalEvaluados: candidatosDescubiertos.size,
    nuevosEncolados,
    fichasModeloCreadas,
    totalEnCola: colaMap.size,
  };
}

/**
 * Busca una URL oficial de manual del propietario usando Gemini con Google Search Grounding (si hay credenciales)
 * y verifica por HTTP real que:
 *   1) El dominio pertenezca a `DOMINIOS_OFICIALES_PERMITIDOS`.
 *   2) La URL no esté asignada a otro modelo distinto (candado anti-contaminación cruzada).
 *   3) Responda HTTP 200 con PDF o página oficial válida.
 */
async function buscarYVerificarUrlManualOficial({ marca, modelo, urlsYaUsadasPorOtrosModelos = new Set() }) {
  let urlCandidata = '';
  let notasBusqueda = '';

  // Intentar Grounded Search con Vertex AI o Gemini API si existen credenciales
  try {
    let rawText = '';
    const promptBusqueda =
      `Busca el enlace directo al PDF oficial en español del Manual del Propietario o Pauta de Mantenimiento para el vehículo "${marca} ${modelo}" (mercado Chile, Argentina, Colombia o México, exclusivamente en sitios web oficiales del fabricante como .cl, .com.ar, .com.co, .com.mx). ` +
      `PROHIBIDO usar Scribd, ManualPDF, ManualsLib o sitios de terceros. ` +
      `Devuelve únicamente JSON: {"urlPdfOficial": "", "notas": ""}`;

    if (process.env.GEMINI_API_KEY) {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: promptBusqueda }] }],
            tools: [{ google_search: {} }],
            generationConfig: { temperature: 0.0 },
          }),
        }
      );
      if (r.ok) {
        const j = await r.json();
        rawText = (j?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
      }
    } else {
      const client = await googleAuth.getClient().catch(() => null);
      const tokenRes = client ? await client.getAccessToken().catch(() => null) : null;
      if (tokenRes?.token) {
        const r = await fetch(
          `https://aiplatform.googleapis.com/v1/projects/${GCP_PROJECT}/locations/global/publishers/google/models/gemini-2.5-flash:generateContent`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${tokenRes.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: promptBusqueda }] }],
              tools: [{ googleSearch: {} }],
              generationConfig: { temperature: 0.0 },
            }),
          }
        );
        if (r.ok) {
          const j = await r.json();
          rawText = (j?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
        }
      }
    }

    if (rawText) {
      const matchJson = rawText.match(/\{[\s\S]*\}/);
      if (matchJson) {
        const parsed = JSON.parse(matchJson[0]);
        urlCandidata = String(parsed.urlPdfOficial || '').trim();
        notasBusqueda = String(parsed.notas || '').trim();
      }
    }
  } catch {
    // Si no hay red/credenciales de búsqueda en vivo, no inventa URLs
  }

  if (!urlCandidata) {
    return {
      nuevoEstado: 'pendiente',
      urlVerificada: '',
      notas:
        notasBusqueda ||
        'En cola para búsqueda oficial o carga directa de archivo .docx en el Laboratorio RAG.',
    };
  }

  if (!esUrlDominioOficialFabricante(urlCandidata)) {
    return {
      nuevoEstado: 'pendiente',
      urlVerificada: '',
      notas: `URL descartada automáticamente por seguridad (dominio fuera de fabricantes oficiales): ${urlCandidata}`,
    };
  }

  if (urlsYaUsadasPorOtrosModelos.has(urlCandidata)) {
    return {
      nuevoEstado: 'rechazado',
      urlVerificada: '',
      notas: `CANDADO ANTI-CONTAMINACIÓN: La URL ${urlCandidata} ya pertenece a otro vehículo validado. Descartada automáticamente.`,
    };
  }

  // Verificar por HTTP HEAD/GET que el recurso exista realmente
  try {
    const controller = new AbortController();
    const tId = setTimeout(() => controller.abort(), 5000);
    const headResp = await fetch(urlCandidata, { method: 'HEAD', signal: controller.signal });
    clearTimeout(tId);

    if (headResp.ok) {
      const cType = String(headResp.headers.get('content-type') || '').toLowerCase();
      if (cType.includes('pdf')) {
        return {
          nuevoEstado: 'encontrado',
          urlVerificada: urlCandidata,
          notas: `PDF oficial verificado por HTTP 200 (${cType}). Listo para extracción de capítulo Mantenimiento. ${notasBusqueda}`.trim(),
        };
      }
    }
  } catch {
    // fallo de red al verificar URL
  }

  return {
    nuevoEstado: 'pendiente',
    urlVerificada: '',
    notas: `URL candidata (${urlCandidata}) no pudo confirmarse como PDF directo descargable en este intento.`,
  };
}

/**
 * Ejecuta un lote de la tarea automática de búsqueda e incorporación de autos y manuales.
 */
export async function ejecutarLoteAutodescubrimientoRag({
  maxLote = 5,
  usarBusquedaWebOficial = true,
  origenDisparo = 'manual_ui',
} = {}) {
  const escaneo = await detectarBrechasYNuevosAutosEnEcosistema();
  const snapCola = await db.collection(COL_COLA_AUTODESCUBRIMIENTO).get();
  const todos = snapCola.docs.map((d) => ({ id: d.id, ...d.data() }));

  // Construir set de URLs ya validadas por otros modelos para bloqueo de contaminación cruzada
  const urlsPorModelo = new Map();
  for (const it of todos) {
    if (it.urlFuente && (it.estado === 'validado' || it.estado === 'encontrado')) {
      urlsPorModelo.set(it.urlFuente.trim(), `${it.marca} ${it.modelo}`);
    }
  }

  // Seleccionar pendientes ordenados por mayor demanda real en taller/ERP
  const pendientes = todos
    .filter((it) => it.estado === 'pendiente')
    .sort((a, b) => Number(b.demandaDetectada || 0) - Number(a.demandaDetectada || 0))
    .slice(0, Math.max(1, Math.min(20, Number(maxLote) || 5)));

  const procesados = [];
  for (const item of pendientes) {
    const otrasUrls = new Set(
      Array.from(urlsPorModelo.entries())
        .filter(([, owner]) => owner !== `${item.marca} ${item.modelo}`)
        .map(([u]) => u)
    );

    let resultadoBusqueda = {
      nuevoEstado: 'pendiente',
      urlVerificada: '',
      notas: item.notas || 'Pendiente de extracción oficial.',
    };

    if (usarBusquedaWebOficial) {
      resultadoBusqueda = await buscarYVerificarUrlManualOficial({
        marca: item.marca,
        modelo: item.modelo,
        urlsYaUsadasPorOtrosModelos: otrasUrls,
      });
    }

    const ahoraIso = new Date().toISOString();
    const actualizado = {
      ...item,
      estado: resultadoBusqueda.nuevoEstado,
      urlFuente: resultadoBusqueda.urlVerificada || item.urlFuente || '',
      notas: resultadoBusqueda.notas,
      ultimoIntentoBusqueda: ahoraIso,
      updatedAt: ahoraIso,
    };

    await db.collection(COL_COLA_AUTODESCUBRIMIENTO).doc(item.id).set(actualizado, { merge: true });
    procesados.push({
      id: item.id,
      marca: item.marca,
      modelo: item.modelo,
      estadoAnterior: item.estado,
      estadoNuevo: actualizado.estado,
      urlFuente: actualizado.urlFuente,
      notas: actualizado.notas,
    });
  }

  // Registrar corrida en configuración del scheduler
  const resumenCorrida = {
    ejecutadoEn: new Date().toISOString(),
    origenDisparo,
    nuevosAutosDetectados: escaneo.nuevosEncolados,
    fichasBaseCreadas: escaneo.fichasModeloCreadas,
    loteProcesado: procesados.length,
    encontradosEnLote: procesados.filter((p) => p.estadoNuevo === 'encontrado').length,
    detalleLote: procesados,
  };

  const cfgActual = await obtenerEstadoAutodescubrimientoRag();
  const historial = [resumenCorrida, ...(cfgActual.configScheduler.historialCorridas || [])].slice(0, 15);
  await db
    .collection(COL_CONFIG_SISTEMA)
    .doc(DOC_CONFIG_SCHEDULER)
    .set(
      {
        ultimaEjecucion: resumenCorrida.ejecutadoEn,
        historialCorridas: historial,
        updatedAt: resumenCorrida.ejecutadoEn,
      },
      { merge: true }
    );
  _schedulerConfigCache = null;

  return {
    escaneo,
    resumenCorrida,
  };
}

/**
 * Permite agregar manualmente un nuevo vehículo/modelo a la cola de autodescubrimiento.
 */
export async function agregarModeloAColaAutodescubrimiento({
  marca,
  modelo,
  notas = '',
  forzarReintento = false,
} = {}) {
  const mUp = normalizarTextoRag(marca);
  const modUp = normalizarTextoRag(modelo);
  if (!mUp || !modUp) {
    throw new Error('Debes indicar Marca y Modelo.');
  }

  const id = construirIdCola(mUp, modUp);
  const docSnap = await db.collection(COL_COLA_AUTODESCUBRIMIENTO).doc(id).get();
  if (docSnap.exists) {
    const data = docSnap.data() || {};
    if ((data.estado === 'validado' || data.estado === 'rechazado') && !forzarReintento) {
      return {
        id,
        ...data,
        aviso: `El modelo ${mUp} ${modUp} ya estaba en estado "${data.estado}". Activa forzarReintento si deseas reprocesarlo.`,
      };
    }
  }

  const nuevo = {
    id,
    marca: mUp,
    modelo: modUp,
    estado: 'pendiente',
    urlFuente: '',
    notas: notas || 'Agregado manualmente en el Laboratorio Agente RAG',
    origenCola: 'manual_usuario',
    demandaDetectada: 10,
    updatedAt: new Date().toISOString(),
  };
  await db.collection(COL_COLA_AUTODESCUBRIMIENTO).doc(id).set(nuevo, { merge: true });
  return nuevo;
}

/**
 * Obtiene el estado completo de la cola y del Scheduler automático.
 */
export async function obtenerEstadoAutodescubrimientoRag() {
  await sincronizarColaSemillaManuales();

  let cfg = _schedulerConfigCache;
  if (!cfg) {
    const snapCfg = await db.collection(COL_CONFIG_SISTEMA).doc(DOC_CONFIG_SCHEDULER).get();
    const raw = snapCfg.exists ? snapCfg.data() || {} : {};
    cfg = {
      activo: Boolean(raw.activo),
      intervaloHoras: Math.max(1, Number(raw.intervaloHoras) || 24),
      lotePorCorrida: Math.max(1, Math.min(20, Number(raw.lotePorCorrida) || 10)),
      ultimaEjecucion: raw.ultimaEjecucion || null,
      historialCorridas: Array.isArray(raw.historialCorridas) ? raw.historialCorridas : [],
    };
    _schedulerConfigCache = cfg;
  }

  const snapCola = await db.collection(COL_COLA_AUTODESCUBRIMIENTO).get();
  const cola = snapCola.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => {
      const ordenEstado = { validado: 1, encontrado: 2, requiere_ocr: 3, pendiente: 4, rechazado: 5 };
      return (
        (ordenEstado[a.estado] || 9) - (ordenEstado[b.estado] || 9) ||
        Number(b.demandaDetectada || 0) - Number(a.demandaDetectada || 0)
      );
    });

  const conteoEstados = {
    validado: cola.filter((x) => x.estado === 'validado').length,
    encontrado: cola.filter((x) => x.estado === 'encontrado').length,
    pendiente: cola.filter((x) => x.estado === 'pendiente').length,
    requiere_ocr: cola.filter((x) => x.estado === 'requiere_ocr').length,
    rechazado: cola.filter((x) => x.estado === 'rechazado').length,
  };

  return {
    configScheduler: {
      ...cfg,
      timerEnEjecucion: Boolean(_schedulerTimer),
    },
    conteoEstados,
    cola,
  };
}

/**
 * Activa, actualiza o detiene la Tarea Automática Programada en segundo plano.
 */
export async function configurarSchedulerAutodescubrimiento({
  activo,
  intervaloHoras = 24,
  lotePorCorrida = 10,
} = {}) {
  const horas = Math.max(1, Math.min(168, Number(intervaloHoras) || 24));
  const lote = Math.max(1, Math.min(20, Number(lotePorCorrida) || 10));
  const habilitar = Boolean(activo);

  if (_schedulerTimer) {
    clearInterval(_schedulerTimer);
    _schedulerTimer = null;
  }

  if (habilitar) {
    const ms = horas * 60 * 60 * 1000;
    _schedulerTimer = setInterval(() => {
      ejecutarLoteAutodescubrimientoRag({
        maxLote: lote,
        usarBusquedaWebOficial: true,
        origenDisparo: 'cron_automatico',
      }).catch((err) => {
        console.warn('[RAG AutoDiscovery Cron] Error en corrida programada:', err.message);
      });
    }, ms);
    // Impedir que el timer bloquee el cierre limpio en tests o CLI
    if (typeof _schedulerTimer.unref === 'function') {
      _schedulerTimer.unref();
    }
  }

  await db
    .collection(COL_CONFIG_SISTEMA)
    .doc(DOC_CONFIG_SCHEDULER)
    .set(
      {
        activo: habilitar,
        intervaloHoras: horas,
        lotePorCorrida: lote,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );

  _schedulerConfigCache = null;
  return obtenerEstadoAutodescubrimientoRag();
}
