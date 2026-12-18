import crypto from 'crypto';
import { google } from 'googleapis';
import { db } from '../config/firebase.js';
import { calcularPrecioPublicoFrp, generarSkuPublicoFrp } from './ailooBridge.js';
import { clasificarProductoEnTaxonomiaFrp } from './categoriasTaxonomia.js';

/**
 * Cuando no se encuentra activo `AILOO_BQ_LIVE=true` ni `AILOO_API_TOKEN`, retorna lista vacía
 * (evitando mezclar productos ficticios de semilla en el catálogo real de producción).
 */
const CATALOGO_SEMILLA_NODOS = {
  soluparts: [],
};

/**
 * Calcula un hash determinístico (SHA-1) sobre los atributos comerciales y técnicos
 * que impactan el catálogo en Firebase y WooCommerce. Si el hash no cambia, no se
 * reescribe el documento ni se encola en la sincronización incremental hacia WooCommerce.
 */
export function calcularHashCatalogoItem(item = {}) {
  const marcas = Array.isArray(item.marcasCompatibles)
    ? [...item.marcasCompatibles].map(m => String(m).trim().toUpperCase()).sort()
    : [];

  let modelosSerialized = '';
  if (Array.isArray(item.modelosCompatibles)) {
    modelosSerialized = [...item.modelosCompatibles].map(m => String(m).trim().toUpperCase()).sort().join('|');
  } else if (item.modelosCompatibles && typeof item.modelosCompatibles === 'object') {
    modelosSerialized = Object.keys(item.modelosCompatibles)
      .sort()
      .map(k => `${k}:${(item.modelosCompatibles[k] || []).slice().sort().join(',')}`)
      .join(';');
  }

  const compatSerialized = Array.isArray(item.compatibilidadesVehiculo)
    ? item.compatibilidadesVehiculo
        .map(c => `${c.marca || ''}:${c.modelo || ''}:${c.anioDesde || ''}-${c.anioHasta || ''}`)
        .sort()
        .join('|')
    : '';

  const payload = JSON.stringify({
    skuPublicoFrp: String(item.skuPublicoFrp || item.codigo || '').trim().toUpperCase(),
    nombre: String(item.nombre || '').trim(),
    categoria: String(item.categoria || '').trim().toUpperCase(),
    subcategoria: String(item.subcategoria || '').trim().toUpperCase(),
    subcategoriaDetalle: String(item.subcategoriaDetalle || item.categoriaHoja || '').trim().toUpperCase(),
    categoriaRuta: String(item.categoriaRuta || '').trim(),
    stock: Number(item.stock) || 0,
    precioCompra: Number(item.precioCompra) || 0,
    precioVenta: Number(item.precioVenta) || 0,
    ocultarEnTienda: Boolean(item.ocultarEnTienda),
    marcas,
    modelos: modelosSerialized,
    compat: compatSerialized,
    anioDesde: item.anioDesde ? Number(item.anioDesde) : null,
    anioHasta: item.anioHasta ? Number(item.anioHasta) : null,
  });

  return crypto.createHash('sha1').update(payload).digest('hex');
}

/**
 * Extrae y consolida el catálogo real directamente desde la API productiva de Ailoo
 * (`https://api.ailoo.cl/v1/facility/list` + `https://api.ailoo.cl/v1/inventory/all/list`),
 * aplicando las mismas reglas de negocio de Soluparts (`ingesta/inventario.py` y `60_stock.sql`):
 * 1. Solo suma stock de instalaciones vendibles (`type IN (0, 2)` -> TIENDA y BODEGA; excluye MERMA/Garantías `type = 5`).
 * 2. Deduplica por `inventoryItemId` (la API repite filas hasta 10 veces).
 * 3. `quantity` negativa se trata como `0` (`GREATEST(quantity, 0)`).
 */
async function obtenerCatalogoDesdeApiAilooDirecta(nodo, token) {
  const baseUrl = (process.env.AILOO_API_URL || nodo.ailooApiUrl || 'https://api.ailoo.cl/v1').replace(/\/+$/, '');
  const headers = { 'X-Ailoo-Access-Token': token, Accept: 'application/json' };

  const facRes = await fetch(`${baseUrl}/facility/list`, { headers });
  if (!facRes.ok) {
    throw new Error(`Ailoo /facility/list respondió HTTP ${facRes.status}`);
  }
  const facData = await facRes.json();
  const facilities = facData.facilities || [];
  // Solo TIENDA (0) y BODEGA (2) son vendibles; MERMA (5) son Garantías. Se excluye 100% Soluparts La Serena.
  const vendiblesSet = new Set(
    facilities
      .filter(f => (f.type === 0 || f.type === 2) && !/serena/i.test(String(f.name || f.facilityName || '')))
      .map(f => f.id)
  );

  const invRes = await fetch(`${baseUrl}/inventory/all/list`, { headers });
  if (!invRes.ok) {
    throw new Error(`Ailoo /inventory/all/list respondió HTTP ${invRes.status}`);
  }
  const invData = await invRes.json();
  const rawItems = invData.inventoryItems || [];

  // 1. Deduplicar por inventoryItemId
  const unicosPorInvId = new Map();
  for (const row of rawItems) {
    if (row.inventoryItemId != null && !unicosPorInvId.has(row.inventoryItemId)) {
      unicosPorInvId.set(row.inventoryItemId, row);
    }
  }

  // 2. Agrupar por productId consolidando stock vendible, precio y sucursales
  const porProducto = new Map();
  for (const item of unicosPorInvId.values()) {
    const prodId = item.productId || item.sku || item.code;
    if (!prodId) continue;

    const esSerena = /serena/i.test(String(item.facilityName || ''));
    const esVendible = !esSerena && (vendiblesSet.size === 0 || vendiblesSet.has(item.facilityId));
    const qty = esVendible ? Math.max(0, Number(item.quantity) || 0) : 0;
    const price = Math.max(0, Number(item.price) || 0);

    let prod = porProducto.get(prodId);
    if (!prod) {
      const rawName = String(item.productName || item.name || item.description || '').trim();
      const partesPara = rawName.toUpperCase().split(/\s+PARA\s+/);
      const tipoPieza = partesPara.length > 1 ? partesPara[0].trim() : '';
      const categoria = Array.isArray(item.categories) && item.categories.length > 0
        ? String(item.categories[0].name || item.categories[0] || 'REPUESTOS').trim().toUpperCase()
        : (tipoPieza.split(/\s+/)[0] || 'REPUESTOS');

      prod = {
        id_ailoo: String(prodId),
        codigo: String(item.sku || item.code || prodId).trim().toUpperCase(),
        oem: String(item.code || item.oem || '').trim().toUpperCase(),
        nombre: rawName || `REPUESTO ${prodId}`,
        categoria,
        tipo_pieza: tipoPieza,
        marca_repuesto: String(item.brandName || item.brand || '').trim().toUpperCase(),
        marcas_compatibles: [],
        anio_desde: null,
        anio_hasta: null,
        stock_disponible: 0,
        costo_neto: price,
        ubicacionesSet: new Set(),
      };
      porProducto.set(prodId, prod);
    }

    prod.stock_disponible += qty;
    if (price > 0 && (prod.costo_neto === 0 || price > prod.costo_neto)) {
      prod.costo_neto = price;
    }
    if (qty > 0 && item.facilityName) {
      prod.ubicacionesSet.add(`${item.facilityName} (${qty})`);
    }
  }

  const items = [];
  for (const p of porProducto.values()) {
    const { ubicacionesSet, ...rest } = p;
    rest.ubicacion_bodega = ubicacionesSet.size > 0
      ? Array.from(ubicacionesSet).slice(0, 4).join(' · ')
      : `Bodega ${nodo.nombre}`;
    items.push(rest);
  }

  return {
    modoOrigen: 'ailoo_api_v1_live',
    vistaOrigen: `${baseUrl}/inventory/all/list`,
    items,
  };
}

/**
 * Consulta la vista `{projectId}.{datasetId}.v_agente_catalogo` en BigQuery cuando
 * `AILOO_BQ_LIVE=true`, o la API directa de Ailoo cuando `AILOO_API_TOKEN` está definido,
 * o retorna el catálogo semilla del nodo Ailoo en desarrollo local.
 */
async function obtenerCatalogoDesdeOrigenAiloo(nodo) {
  const tokenApi =
    (nodo.id === 'soluparts' ? process.env.AILOO_API_TOKEN_SOLUPARTS : null) ||
    process.env.AILOO_API_TOKEN ||
    nodo.ailooApiToken ||
    '';

  if (tokenApi) {
    try {
      return await obtenerCatalogoDesdeApiAilooDirecta(nodo, tokenApi);
    } catch (err) {
      console.warn(`[AilooCatalogSync] Error en API directa Ailoo (${nodo.id}):`, err.message);
    }
  }

  const datasetId = nodo.datasetId === 'soluparts_ailoo' ? 'soluparts' : (nodo.datasetId || 'soluparts');
  const vistaCatalogo = nodo.tablaCatalogo || nodo.vistaCatalogo || 'v_agente_catalogo';
  const fullView = `${nodo.projectId}.${datasetId}.${vistaCatalogo}`;

  if (process.env.AILOO_BQ_LIVE === 'true') {
    try {
      const baseAuth = new google.auth.GoogleAuth({
        scopes: ['https://www.googleapis.com/auth/cloud-platform', 'https://www.googleapis.com/auth/bigquery'],
      });
      let bqAuth = baseAuth;

      // En desarrollo local (ADC de usuario), impersonamos automáticamente la cuenta
      // compute de facilrepuestos-prod que tiene rol BigQuery Data Viewer en soluparts-mostrador-prod.
      if (!process.env.K_SERVICE) {
        try {
          const iamcredentials = google.iamcredentials({ version: 'v1', auth: baseAuth });
          const saEmail = '271258776702-compute@developer.gserviceaccount.com';
          const tokenRes = await iamcredentials.projects.serviceAccounts.generateAccessToken({
            name: `projects/-/serviceAccounts/${saEmail}`,
            requestBody: {
              scope: ['https://www.googleapis.com/auth/bigquery', 'https://www.googleapis.com/auth/cloud-platform'],
            },
          });
          if (tokenRes.data?.accessToken) {
            const oauth2Client = new google.auth.OAuth2();
            oauth2Client.setCredentials({ access_token: tokenRes.data.accessToken });
            bqAuth = oauth2Client;
          }
        } catch {
          // Si falla la impersonación, intentamos con baseAuth directo
        }
      }

      const bigquery = google.bigquery({ version: 'v2', auth: bqAuth });
      const bqProjectId = process.env.FIREBASE_PROJECT_ID || 'facilrepuestos-prod';
      const bqLocation = 'southamerica-west1';

      // En v_agente_catalogo (70_sucursales.sql), un producto aparece en varias filas
      // (una por cada vehículo compatible). Agrupamos por producto_id para consolidar
      // todas sus marcas/modelos compatibles sin duplicar documentos en Firestore.
      const rawInvTable = `${nodo.projectId}.${datasetId}.raw_inventario`;
      const mapTrasladoTable = `${nodo.projectId}.${datasetId}.map_traslado`;
      const query = `
        SELECT
          CAST(producto_id AS STRING) AS id_ailoo,
          ANY_VALUE(CAST(product_item_id AS STRING)) AS product_item_id,
          ANY_VALUE(COALESCE(sku, codigo, CAST(producto_id AS STRING))) AS codigo,
          ANY_VALUE(codigo) AS oem,
          ANY_VALUE(producto) AS nombre,
          ANY_VALUE(COALESCE(SPLIT(tipo_pieza, ' ')[SAFE_OFFSET(0)], 'REPUESTOS')) AS categoria,
          ANY_VALUE(tipo_pieza) AS tipo_pieza,
          STRING_AGG(DISTINCT marca, ',') AS marcas_compatibles,
          STRING_AGG(
            DISTINCT IF(marca IS NOT NULL AND modelo IS NOT NULL, CONCAT(marca, '::', modelo), NULL),
            '||'
          ) AS pares_marca_modelo,
          STRING_AGG(
            DISTINCT IF(
              marca IS NOT NULL AND modelo IS NOT NULL,
              CONCAT(
                marca, '::', modelo, '::',
                IFNULL(CAST(anio_desde AS STRING), ''), '::',
                IFNULL(CAST(anio_hasta AS STRING), '')
              ),
              NULL
            ),
            '||'
          ) AS compatibilidades_marca_modelo_anios,
          STRING_AGG(DISTINCT cilindrada, ',') AS cilindradas_compatibles,
          MIN(anio_desde) AS anio_desde,
          MAX(anio_hasta) AS anio_hasta,
          MAX(IFNULL(stock_santiago, 0) + IFNULL(stock_rancagua, 0)) AS stock_disponible,
          MAX(IFNULL(stock_santiago, 0)) AS stock_santiago,
          MAX(IFNULL(stock_rancagua, 0)) AS stock_rancagua,
          0 AS stock_serena,
          MAX(IFNULL(sucursales_con_stock, 0)) AS sucursales_con_stock,
          MAX(IFNULL(precio, 0)) AS costo_neto,
          LOGICAL_OR(IFNULL(publicado_web, false)) AS publicado_web,
          ANY_VALUE(
            (SELECT STRING_AGG(CONCAT(s.sucursal, ' (', CAST(CAST(s.cantidad AS INT64) AS STRING), ')'), ' · ')
             FROM UNNEST(sucursales) s
             WHERE UPPER(IFNULL(s.sucursal, '')) NOT LIKE '%SERENA%')
          ) AS ubicacion_bodega,
          (
            SELECT FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%E3SZ', MAX(_ingestado_en))
            FROM \`${rawInvTable}\`
            WHERE _fecha_snapshot >= DATE_SUB(CURRENT_DATE(), INTERVAL 2 DAY)
          ) AS ultima_ingesta_origen_iso,
          (
            SELECT STRING_AGG(
              CONCAT(
                UPPER(TRIM(IFNULL(zona_origen, ''))),
                '->',
                UPPER(TRIM(IFNULL(zona_destino, ''))),
                ':',
                CAST(IFNULL(horas_habiles, 0) AS STRING)
              ),
              '||'
            )
            FROM \`${mapTrasladoTable}\`
          ) AS map_traslado_serializado
        FROM \`${fullView}\`
        WHERE (IFNULL(stock_santiago, 0) + IFNULL(stock_rancagua, 0)) > 0 AND IFNULL(precio, 0) > 0
        GROUP BY producto_id
      `;
      const ejecutarConsultaBigQuery = async () => {
        const res = await bigquery.jobs.query({
          projectId: bqProjectId,
          requestBody: {
            query,
            useLegacySql: false,
            location: bqLocation,
            maxResults: 10000,
            timeoutMs: 60000,
          },
        });
        const schemaFields = res.data.schema?.fields || [];
        const allRawRows = [...(res.data.rows || [])];
        let pageToken = res.data.pageToken;
        const jobId = res.data.jobReference?.jobId;

        while (pageToken && jobId) {
          const pageRes = await bigquery.jobs.getQueryResults({
            projectId: bqProjectId,
            jobId,
            location: bqLocation,
            pageToken,
            maxResults: 10000,
          });
          if (pageRes.data.rows?.length) {
            allRawRows.push(...pageRes.data.rows);
          }
          pageToken = pageRes.data.pageToken;
        }

        const rows = allRawRows.map(row => {
          const obj = {};
          row.f.forEach((cell, idx) => {
            const fieldName = schemaFields[idx]?.name || `col_${idx}`;
            obj[fieldName] = cell.v;
          });
          return obj;
        });
        allRawRows.length = 0;
        if (rows.length === 0) {
          throw new Error('BigQuery devolvió 0 ítems con stock.');
        }
        return rows;
      };

      const esperaReintentoMs = Math.max(0, Number(nodo.reintentoEsperaMs ?? 3000));
      let ultimoErrorBq = null;
      for (let intento = 1; intento <= 2; intento++) {
        try {
          const rows = await ejecutarConsultaBigQuery();
          const ultimaIngestaOrigenAiloo =
            rows[0]?.ultima_ingesta_origen_iso || null;
          const mapTrasladoRaw = String(rows[0]?.map_traslado_serializado || '').trim();
          const mapTraslado = mapTrasladoRaw
            ? mapTrasladoRaw
                .split('||')
                .map((entry) => {
                  const [zonas, horasStr] = String(entry || '').split(':');
                  const [zona_origen, zona_destino] = String(zonas || '').split('->');
                  const horas_habiles = Number(horasStr);
                  return zona_origen && zona_destino && Number.isFinite(horas_habiles)
                    ? { zona_origen, zona_destino, horas_habiles }
                    : null;
                })
                .filter(Boolean)
            : null;
          return {
            modoOrigen: 'bigquery_live',
            vistaOrigen: fullView,
            items: rows,
            ultimaIngestaOrigenAiloo,
            mapTraslado,
            intentos: intento,
          };
        } catch (errIntento) {
          ultimoErrorBq = errIntento;
          if (intento === 1) {
            await new Promise(resolve => setTimeout(resolve, esperaReintentoMs));
          }
        }
      }
      throw ultimoErrorBq || new Error('Fallo desconocido al consultar BigQuery.');
    } catch (err) {
      const msgSanitizado = String(err?.message || 'Error en consulta BigQuery')
        .replace(/Bearer\s+[^\s]+/gi, 'Bearer ***')
        .slice(0, 400);
      return {
        modoOrigen: 'bigquery_error',
        vistaOrigen: fullView,
        items: [],
        errorSync: msgSanitizado,
      };
    }
  }

  return {
    modoOrigen: 'local_federated_seed',
    vistaOrigen: fullView,
    items: CATALOGO_SEMILLA_NODOS[nodo.id] || [],
  };
}

/**
 * Normaliza un registro crudo de `v_agente_catalogo` al esquema unificado de `inventario`
 * de FácilRepuestos, preservando el conocimiento de compatibilidad aprendido previamente.
 */
function normalizarItemAilooAInventario(raw, nodo, docExistente = null) {
  const idAiloo = String(raw.id_ailoo || raw.codigo || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const codigoInternoProveedor = String(raw.codigo || `${nodo.id.toUpperCase()}-${idAiloo}`).trim().toUpperCase();
  const skuPublicoFrp = generarSkuPublicoFrp(nodo.prefijoSku || 'FRP-AIL', codigoInternoProveedor);

  const costoNeto = Math.round(Number(raw.costo_neto ?? raw.precioCompra ?? 0));
  // Regla de negocio Soluparts: el precio de venta de Soluparts es el mismo precio de venta en FácilRepuestos (margen 0%)
  const margenPct = nodo.id === 'soluparts' ? 0 : Number(nodo.margenPct ?? 0);
  const precioVenta = calcularPrecioPublicoFrp(costoNeto, margenPct);
  // Regla oficial FácilRepuestos: NO se trabaja con stock de Soluparts La Serena (stockSerena = 0).
  const stockStgo = Math.max(0, Number(raw.stock_santiago ?? docExistente?.stockSantiago ?? 0));
  const stockRanc = Math.max(0, Number(raw.stock_rancagua ?? docExistente?.stockRancagua ?? 0));
  const tieneDesgloseZonas = raw.stock_santiago !== undefined || raw.stock_rancagua !== undefined;
  const stock = tieneDesgloseZonas
    ? Math.max(0, stockStgo + stockRanc)
    : Math.max(0, Number(raw.stock_disponible ?? raw.stock ?? 0));

  // Unir marcas compatibles en MAYÚSCULAS para compatibilidad con filtros de Inventario y POS
  const marcasBase = Array.isArray(raw.marcas_compatibles)
    ? raw.marcas_compatibles.map(s => String(s).trim().toUpperCase())
    : typeof raw.marcas_compatibles === 'string'
      ? raw.marcas_compatibles.split(',').map(s => s.trim().toUpperCase()).filter(Boolean)
      : [];
  const marcasPrevias = Array.isArray(docExistente?.marcasCompatibles)
    ? docExistente.marcasCompatibles.map(s => String(s).trim().toUpperCase())
    : [];
  const marcasCompatibles = Array.from(new Set([...marcasPrevias, ...marcasBase]));

  // Unir modelos compatibles por marca ({ [marca]: string[] })
  const modelosPrevios =
    docExistente?.modelosCompatibles && typeof docExistente.modelosCompatibles === 'object' && !Array.isArray(docExistente.modelosCompatibles)
      ? { ...docExistente.modelosCompatibles }
      : {};
  const modelosBase = raw.modelos_por_marca && typeof raw.modelos_por_marca === 'object'
    ? { ...raw.modelos_por_marca }
    : {};

  if (typeof raw.pares_marca_modelo === 'string' && raw.pares_marca_modelo.trim()) {
    for (const par of raw.pares_marca_modelo.split('||')) {
      const [mRaw, modRaw] = par.split('::');
      const m = String(mRaw || '').trim().toUpperCase();
      const mod = String(modRaw || '').trim().toUpperCase();
      if (m && mod) {
        if (!Array.isArray(modelosBase[m])) modelosBase[m] = [];
        if (!modelosBase[m].includes(mod)) modelosBase[m].push(mod);
      }
    }
  }

  const modelosCompatibles = { ...modelosPrevios };
  for (const [marca, lista] of Object.entries(modelosBase)) {
    const cleanM = marca.toUpperCase();
    const prev = Array.isArray(modelosCompatibles[cleanM]) ? modelosCompatibles[cleanM] : [];
    modelosCompatibles[cleanM] = Array.from(new Set([...prev, ...(Array.isArray(lista) ? lista : [])]));
  }

  // Construir compatibilidades detalladas por (Marca, Modelo, AñoDesde, AñoHasta)
  const compatMap = new Map();
  const prevCompatList = Array.isArray(docExistente?.compatibilidadesVehiculo)
    ? docExistente.compatibilidadesVehiculo
    : [];
  for (const c of prevCompatList) {
    if (c && c.marca && c.modelo) {
      const k = `${String(c.marca).toUpperCase()}::${String(c.modelo).toUpperCase()}`;
      compatMap.set(k, {
        marca: String(c.marca).toUpperCase(),
        modelo: String(c.modelo).toUpperCase(),
        anioDesde: Number(c.anioDesde) || null,
        anioHasta: Number(c.anioHasta) || null,
      });
    }
  }

  if (typeof raw.compatibilidades_marca_modelo_anios === 'string' && raw.compatibilidades_marca_modelo_anios.trim()) {
    for (const entry of raw.compatibilidades_marca_modelo_anios.split('||')) {
      const [mRaw, modRaw, dRaw, hRaw] = entry.split('::');
      const m = String(mRaw || '').trim().toUpperCase();
      const mod = String(modRaw || '').trim().toUpperCase();
      if (!m || !mod) continue;
      const d = Number(dRaw) || null;
      const h = Number(hRaw) || null;
      const k = `${m}::${mod}`;
      const prev = compatMap.get(k);
      if (!prev) {
        compatMap.set(k, { marca: m, modelo: mod, anioDesde: d, anioHasta: h });
      } else {
        compatMap.set(k, {
          marca: m,
          modelo: mod,
          anioDesde: d && prev.anioDesde ? Math.min(d, prev.anioDesde) : (d || prev.anioDesde || null),
          anioHasta: h && prev.anioHasta ? Math.max(h, prev.anioHasta) : (h || prev.anioHasta || null),
        });
      }
    }
  }

  // Asegurar que todo modelo en modelosCompatibles tenga también entrada en compatibilidadesVehiculo
  const defaultDesde = Number(raw.anio_desde || docExistente?.anioDesde) || null;
  const defaultHasta = Number(raw.anio_hasta || docExistente?.anioHasta) || null;
  for (const [marca, listaMods] of Object.entries(modelosCompatibles)) {
    for (const mod of listaMods || []) {
      const k = `${marca}::${mod}`;
      if (!compatMap.has(k)) {
        compatMap.set(k, {
          marca,
          modelo: mod,
          anioDesde: defaultDesde,
          anioHasta: defaultHasta,
        });
      }
    }
  }
  const compatibilidadesVehiculo = Array.from(compatMap.values());

  const cilindradasCompatibles = typeof raw.cilindradas_compatibles === 'string' && raw.cilindradas_compatibles.trim()
    ? raw.cilindradas_compatibles.split(',').map(c => c.trim()).filter(Boolean)
    : Array.isArray(docExistente?.cilindradasCompatibles)
      ? docExistente.cilindradasCompatibles
      : [];

  // Equivalencias en formato [{ fabricante, codigo }]
  const eqPrevias = Array.isArray(docExistente?.equivalencias)
    ? docExistente.equivalencias.filter(e => e && typeof e === 'object' && e.codigo)
    : [];
  const oemCode = raw.oem ? String(raw.oem).trim().toUpperCase() : null;
  const equivalencias = [...eqPrevias];
  if (oemCode && !equivalencias.some(e => e.codigo === oemCode)) {
    equivalencias.push({ fabricante: 'OEM', codigo: oemCode });
  }

  const fabricante = String(raw.marca_repuesto || docExistente?.fabricante || docExistente?.marcaRepuesto || '').trim().toUpperCase();
  const datasetId = nodo.datasetId === 'soluparts_ailoo' ? 'soluparts' : (nodo.datasetId || 'soluparts');

  const nombreLimpio = String(raw.nombre || docExistente?.nombre || 'REPUESTO AILOO')
    .replace(/\(\s*(?:OFERTA|LIQUIDACI[OÓ]N|PROMO)[^)]*\)?/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  const upperText = `${nombreLimpio} ${raw.tipo_pieza || ''}`.toUpperCase();
  const posicionInferida = raw.posicion || docExistente?.posicion || (
    /\b(DELANTER[OA]|DEL\.?)\b/.test(upperText) ? 'DELANTERA' :
    /\b(TRASER[OA]|TRAS\.?)\b/.test(upperText) ? 'TRASERA' : 'NO APLICA'
  );
  const ladoInferido = raw.lado || docExistente?.lado || (
    /\b(IZQUIERD[OA]|LH)\b/.test(upperText) && /\b(DERECH[OA]|RH)\b/.test(upperText) ? 'AMBOS LADOS' :
    /\b(IZQUIERD[OA]|LH)\b/.test(upperText) ? 'IZQUIERDO (LH)' :
    /\b(DERECH[OA]|RH)\b/.test(upperText) ? 'DERECHO (RH)' : 'NO APLICA'
  );

  const tipoPiezaLimpio = String(raw.tipo_pieza || docExistente?.tipoPieza || '').trim().toUpperCase();
  const taxonomia = clasificarProductoEnTaxonomiaFrp({
    nombre: nombreLimpio,
    tipoPieza: tipoPiezaLimpio,
    categoria: raw.categoria || docExistente?.categoria || '',
    subcategoria: docExistente?.subcategoria || '',
    subcategoriaDetalle: docExistente?.subcategoriaDetalle || docExistente?.categoriaHoja || '',
  });

  const itemNormalizado = {
    codigo: codigoInternoProveedor,
    skuPublicoFrp,
    prefijoSku: nodo.prefijoSku || 'FRP-AIL',
    oem: oemCode || docExistente?.oem || '',
    nombre: nombreLimpio,
    categoria: taxonomia.categoria,
    subcategoria: taxonomia.subcategoria,
    subcategoriaDetalle: taxonomia.subcategoriaDetalle,
    categoriaHoja: taxonomia.categoriaHoja,
    categoriaFinal: taxonomia.categoriaFinal,
    categoriaRuta: taxonomia.categoriaRuta,
    tipoPieza: tipoPiezaLimpio,
    posicion: String(posicionInferida).trim().toUpperCase(),
    lado: String(ladoInferido).trim().toUpperCase(),
    fabricante,
    marcaRepuesto: fabricante,
    origen: String(raw.origen_pais || docExistente?.origen || '').trim().toUpperCase(),
    descripcion:
      docExistente?.descripcion &&
      !/\b(soluparts|ailoo|federado)\b/i.test(String(docExistente.descripcion))
        ? docExistente.descripcion
        : '',
    stock,
    stockSantiago: tieneDesgloseZonas ? stockStgo : stock,
    stockRancagua: tieneDesgloseZonas ? stockRanc : 0,
    stockSerena: 0,
    stockCentro: stock,
    stockNorte: 0,
    sucursalesConStock: stock > 0 ? Math.max(1, (stockStgo > 0 ? 1 : 0) + (stockRanc > 0 ? 1 : 0)) : 0,
    stockReservado: Number(docExistente?.stockReservado || 0),
    stockMinimo: docExistente?.stockMinimo ?? 2,
    unidad: docExistente?.unidad || 'unidad',
    precioImportacion: 0,
    precioLista: costoNeto,
    descuentoTaller: 0,
    precioCompra: costoNeto,
    precioVenta,
    margenAplicadoPct: margenPct,
    proveedor: `${nodo.nombre} (Ailoo)`,
    proveedorId: nodo.id,
    origenDatos: 'nodo_ailoo',
    nodoAilooId: nodo.id,
    idAiloo: raw.id_ailoo || idAiloo,
    productItemIdAiloo: raw.product_item_id || docExistente?.productItemIdAiloo || null,
    datasetOrigen: `${nodo.projectId}.${datasetId}.${nodo.tablaCatalogo || 'v_agente_catalogo'}`,
    ubicacion: String(raw.ubicacion_bodega || docExistente?.ubicacion || `Bodega ${nodo.nombre}`).trim(),
    marcasCompatibles,
    modelosCompatibles,
    compatibilidadesVehiculo,
    cilindradasCompatibles,
    anioDesde: Number(raw.anio_desde || docExistente?.anioDesde) || null,
    anioHasta: Number(raw.anio_hasta || docExistente?.anioHasta) || null,
    equivalencias,
    imagenUrl: docExistente?.imagenUrl || '',
    ...(Array.isArray(docExistente?.imagenesGaleria) ? { imagenesGaleria: docExistente.imagenesGaleria } : {}),
    ...(docExistente?.origenImagen ? { origenImagen: docExistente.origenImagen } : {}),
    ...(docExistente?.wooMediaId ? { wooMediaId: docExistente.wooMediaId } : {}),
    ...(docExistente?.codigoOemRaiz ? { codigoOemRaiz: docExistente.codigoOemRaiz } : {}),
    ocultarEnTienda: Boolean(docExistente?.ocultarEnTienda ?? false),
  };

  itemNormalizado.deltaHash = calcularHashCatalogoItem(itemNormalizado);
  return {
    docId: `ailoo_${nodo.id}_${idAiloo}`,
    itemNormalizado,
  };
}

export const SYNC_LOCK_TTL_MS =
  Math.max(60, Number(process.env.AILOO_SYNC_LOCK_TTL_SECONDS || 600)) * 1000;
export const UMBRAL_MIN_PROPORCION_LEIDOS_SYNC = Math.min(
  1,
  Math.max(0.1, Number(process.env.UMBRAL_MIN_PROPORCION_LEIDOS_SYNC || 0.8))
);
export const MAX_AGOTADOS_POR_CORRIDA_SYNC = Math.max(
  1,
  Number(process.env.MAX_AGOTADOS_POR_CORRIDA_SYNC || 800)
);
export const UMBRAL_ORIGEN_DESACTUALIZADO_MIN = Number(
  process.env.UMBRAL_ORIGEN_DESACTUALIZADO_MIN || 45
);
export const HORA_INICIO_ALERTA_ORIGEN_CHILE = Number(
  process.env.HORA_INICIO_ALERTA_ORIGEN_CHILE || 9
);
export const HORA_FIN_ALERTA_ORIGEN_CHILE = Number(
  process.env.HORA_FIN_ALERTA_ORIGEN_CHILE || 20
);

function obtenerHoraActualChile(ahoraMs = Date.now()) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Santiago',
      hour: 'numeric',
      hour12: false,
    }).formatToParts(new Date(ahoraMs));
    const h = Number(parts.find(p => p.type === 'hour')?.value);
    return Number.isFinite(h) ? h % 24 : new Date(ahoraMs).getUTCHours();
  } catch {
    return new Date(ahoraMs).getUTCHours();
  }
}

export async function liberarLocksNodosAiloo(nodoIds = []) {
  const ids = Array.isArray(nodoIds) ? nodoIds.filter(Boolean) : [nodoIds].filter(Boolean);
  for (const id of ids) {
    await db
      .collection('nodos_ailoo')
      .doc(String(id))
      .update({ syncLockUntil: null })
      .catch(() => null);
  }
}

/**
 * Sincroniza incrementalmente (Delta) el catálogo de un nodo Ailoo (`soluparts` o `global`)
 * hacia la colección `inventario` de Firebase.
 * - Solo escribe en Firestore los ítems nuevos o cuyo `deltaHash` haya cambiado (o si `forzar=true`).
 * - Marca `needsWooSync: true` únicamente en los documentos con cambios reales.
 * - Protege contra corridas superpuestas mediante un bloqueo en Firestore con TTL (`syncLockUntil` = 600 s),
 *   pudiendo mantenerse activo hasta finalizar el lote de WooCommerce (`mantenerLockAlSalir=true`) y liberándose siempre en `finally`.
 */
export async function sincronizarCatalogoNodoAiloo(
  nodoId,
  { forzar = false, mantenerLockAlSalir = false, obtenerOrigenOverride = null } = {}
) {
  const inicioMs = Date.now();
  const nodoRef = db.collection('nodos_ailoo').doc(nodoId);
  const nodoDoc = await nodoRef.get();
  if (!nodoDoc.exists) {
    throw new Error(`El nodo Ailoo "${nodoId}" no está registrado en nodos_ailoo.`);
  }

  const nodo = { id: nodoDoc.id, ...nodoDoc.data() };
  const tieneVistaConfigurada = Boolean(
    nodo.projectId &&
      (nodo.datasetId || nodo.id === 'soluparts') &&
      (nodo.tablaCatalogo || nodo.vistaCatalogo)
  );
  if (
    nodo.activo === false ||
    !tieneVistaConfigurada ||
    process.env.AILOO_BQ_LIVE !== 'true'
  ) {
    const motivoOmitido =
      nodo.activo === false
        ? 'activo=false'
        : !tieneVistaConfigurada
        ? 'sin_vista_configurada'
        : 'AILOO_BQ_LIVE_apagado';
    console.log(
      JSON.stringify({
        evento: 'sync_catalogo_omitido',
        nodoId: nodo.id,
        motivo: motivoOmitido,
        timestamp: new Date().toISOString(),
      })
    );
    return {
      nodoId: nodo.id,
      nombreNodo: nodo.nombre,
      prefijoSku: nodo.prefijoSku,
      margenPct: nodo.id === 'soluparts' ? 0 : nodo.margenPct,
      vistaOrigen: null,
      modoOrigen: 'omitido_sin_origen_activo',
      omitido: true,
      motivoOmitido,
      totalLeidos: 0,
      nuevos: 0,
      actualizados: 0,
      agotados: 0,
      sinCambiosOmitidos: 0,
      itemsConDelta: [],
    };
  }

  // Bloqueo en Firestore con TTL para evitar superposición de dos corridas simultáneas
  const lockExpiracionActualMs = nodo.syncLockUntil ? Date.parse(nodo.syncLockUntil) : NaN;
  if (Number.isFinite(lockExpiracionActualMs) && lockExpiracionActualMs > Date.now()) {
    const motivoLock = 'sync_en_curso_lock_activo';
    console.log(
      JSON.stringify({
        evento: 'sync_catalogo_omitido',
        nodoId: nodo.id,
        motivo: motivoLock,
        syncLockUntil: nodo.syncLockUntil,
        timestamp: new Date().toISOString(),
      })
    );
    return {
      nodoId: nodo.id,
      nombreNodo: nodo.nombre,
      prefijoSku: nodo.prefijoSku,
      margenPct: nodo.id === 'soluparts' ? 0 : nodo.margenPct,
      vistaOrigen: null,
      modoOrigen: 'omitido_lock_activo',
      omitido: true,
      motivoOmitido: motivoLock,
      totalLeidos: 0,
      nuevos: 0,
      actualizados: 0,
      agotados: 0,
      sinCambiosOmitidos: 0,
      itemsConDelta: [],
    };
  }

  const lockUntilIso = new Date(Date.now() + SYNC_LOCK_TTL_MS).toISOString();
  await nodoRef.update({ syncLockUntil: lockUntilIso }).catch(() => null);
  let mantenerLockActivoParaCaller = false;

  try {
    const origen =
      typeof obtenerOrigenOverride === 'function'
        ? await obtenerOrigenOverride(nodo)
        : await obtenerCatalogoDesdeOrigenAiloo(nodo);
    const ahora = new Date().toISOString();

    // Si BigQuery falla o devuelve 0 ítems, NO actualizar ultimaSincronizacionCatalogo ni ultimaIngestaOrigenAiloo ni tocar el inventario;
    // registrar ultimoError y ultimoIntentoFallido y emitir log estructurado "sync_catalogo_fallo".
    if (
      origen.errorSync ||
      origen.modoOrigen === 'bigquery_error' ||
      !Array.isArray(origen.items) ||
      origen.items.length === 0
    ) {
      const motivoError = String(
        origen.errorSync || 'BigQuery devolvió 0 ítems para sincronizar'
      ).slice(0, 400);
      console.error(
        JSON.stringify({
          evento: 'sync_catalogo_fallo',
          nodoId: nodo.id,
          vistaOrigen: origen.vistaOrigen,
          modoOrigen: origen.modoOrigen || 'desconocido',
          totalLeidos: Array.isArray(origen.items) ? origen.items.length : 0,
          error: motivoError,
          timestamp: ahora,
        })
      );
      await nodoRef.update({
        ultimoError: motivoError,
        ultimoIntentoFallido: ahora,
      });
      return {
        nodoId: nodo.id,
        nombreNodo: nodo.nombre,
        prefijoSku: nodo.prefijoSku,
        margenPct: nodo.id === 'soluparts' ? 0 : nodo.margenPct,
        vistaOrigen: origen.vistaOrigen,
        modoOrigen: origen.modoOrigen,
        totalLeidos: 0,
        nuevos: 0,
        actualizados: 0,
        agotados: 0,
        sinCambiosOmitidos: 0,
        itemsConDelta: [],
        errorSync: motivoError,
        ultimoIntentoFallido: ahora,
      };
    }

    // Cargar inventario existente para detectar cambios por deltaHash y evitar escrituras redundantes
    const invSnap = await db.collection('inventario').get();
    const existentesPorId = new Map();
    const existentesPorCodigo = new Map();

    invSnap.docs.forEach(doc => {
      const data = doc.data();
      existentesPorId.set(doc.id, { id: doc.id, ...data });
      if (data.codigo && (data.nodoAilooId === nodo.id || data.proveedorId === nodo.id)) {
        existentesPorCodigo.set(String(data.codigo).toUpperCase(), { id: doc.id, ...data });
      }
    });

    // Precalcular ids vistos con stock y candidatos a agotarse ANTES de tocar Firestore
    const idsVistosConStock = new Set();
    for (const rawItem of origen.items) {
      const idAiloo = String(rawItem.id_ailoo || rawItem.codigo || '').replace(/[^a-zA-Z0-9_-]/g, '');
      if (idAiloo) {
        idsVistosConStock.add(`ailoo_${nodo.id}_${idAiloo}`);
      }
    }

    const candidatosAgotados = [];
    for (const [docId, docData] of existentesPorId.entries()) {
      const esDeEsteNodo =
        docData.nodoAilooId === nodo.id ||
        docData.proveedorId === nodo.id ||
        docId.startsWith(`ailoo_${nodo.id}_`);
      if (!esDeEsteNodo) continue;
      if (idsVistosConStock.has(docId)) continue;
      if (Number(docData.stock || 0) > 0) {
        candidatosAgotados.push([docId, docData]);
      }
    }

    // Protección contra caída anómala o colisión de ingesta en origen:
    // Si no existe ultimoResumenCatalogo.totalLeidos previo (prevTotalLeidos === 0, primera corrida), NO bloquea.
    // Si existe prevTotalLeidos > 0 y totalLeidos cae por debajo del 80% o los agotados nuevos superan MAX_AGOTADOS_POR_CORRIDA_SYNC:
    // - Con forzar=false: aborta SIN escribir en inventario y SIN actualizar ultimaSincronizacionCatalogo ni ultimaIngestaOrigenAiloo.
    // - Con forzar=true: omite el bloqueo emitiendo un console.warn estructurado de advertencia.
    const prevTotalLeidos = Number(nodo.ultimoResumenCatalogo?.totalLeidos || 0);
    const minLeidosRequeridos =
      prevTotalLeidos > 0 ? Math.ceil(prevTotalLeidos * UMBRAL_MIN_PROPORCION_LEIDOS_SYNC) : 0;
    const detectaCaidaPorTotalLeidos =
      prevTotalLeidos > 0 && origen.items.length < minLeidosRequeridos;
    const detectaCaidaPorExcesoAgotados =
      prevTotalLeidos > 0 && candidatosAgotados.length > MAX_AGOTADOS_POR_CORRIDA_SYNC;

    if (detectaCaidaPorTotalLeidos || detectaCaidaPorExcesoAgotados) {
      const detalleCaida = detectaCaidaPorTotalLeidos
        ? `Caída anómala de lectura: totalLeidos=${origen.items.length} < 80% de prevTotalLeidos=${prevTotalLeidos} (mínimo requerido=${minLeidosRequeridos})`
        : `Caída anómala por exceso de agotados: agotadosNuevos=${candidatosAgotados.length} > umbral=${MAX_AGOTADOS_POR_CORRIDA_SYNC}`;

      if (!forzar) {
        console.error(
          JSON.stringify({
            evento: 'sync_catalogo_fallo',
            motivo: 'caida_anomala',
            nodoId: nodo.id,
            vistaOrigen: origen.vistaOrigen,
            modoOrigen: origen.modoOrigen || 'desconocido',
            totalLeidos: origen.items.length,
            prevTotalLeidos,
            minLeidosRequeridos,
            agotadosNuevos: candidatosAgotados.length,
            maxAgotadosPermitidos: MAX_AGOTADOS_POR_CORRIDA_SYNC,
            error: detalleCaida,
            timestamp: ahora,
          })
        );
        await nodoRef.update({
          ultimoError: detalleCaida,
          ultimoIntentoFallido: ahora,
        });
        return {
          nodoId: nodo.id,
          nombreNodo: nodo.nombre,
          prefijoSku: nodo.prefijoSku,
          margenPct: nodo.id === 'soluparts' ? 0 : nodo.margenPct,
          vistaOrigen: origen.vistaOrigen,
          modoOrigen: origen.modoOrigen,
          totalLeidos: origen.items.length,
          prevTotalLeidos,
          nuevos: 0,
          actualizados: 0,
          agotados: 0,
          sinCambiosOmitidos: 0,
          itemsConDelta: [],
          abortadoPorCaidaAnomala: true,
          motivo: 'caida_anomala',
          errorSync: detalleCaida,
          ultimoIntentoFallido: ahora,
        };
      }

      console.warn(
        JSON.stringify({
          evento: 'sync_catalogo_forzado_sobre_caida_anomala',
          motivo: 'forzar_true_omite_caida_anomala',
          nodoId: nodo.id,
          vistaOrigen: origen.vistaOrigen,
          modoOrigen: origen.modoOrigen || 'desconocido',
          totalLeidos: origen.items.length,
          prevTotalLeidos,
          minLeidosRequeridos,
          agotadosNuevos: candidatosAgotados.length,
          maxAgotadosPermitidos: MAX_AGOTADOS_POR_CORRIDA_SYNC,
          advertencia: detalleCaida,
          timestamp: ahora,
        })
      );
    }

    let nuevos = 0;
    let actualizados = 0;
    let sinCambiosOmitidos = 0;
    const itemsConDelta = [];

    // Escritura por lotes (WriteBatch de máximo 400 operaciones por commit)
    // para soportar 5.000 - 15.000 SKUs en segundos sin timeouts de Firestore.
    const BATCH_LIMIT = 400;
    let batch = db.batch();
    let opsInBatch = 0;

    async function flushBatch() {
      if (opsInBatch > 0) {
        await batch.commit();
        batch = db.batch();
        opsInBatch = 0;
      }
    }

    const skusEnUso = new Map(); // skuPublicoFrp -> docId
    for (const rawItem of origen.items) {
      const codigoLookup = String(rawItem.codigo || '').trim().toUpperCase();
      const idAiloo = String(rawItem.id_ailoo || rawItem.codigo || '').replace(/[^a-zA-Z0-9_-]/g, '');
      const compositeId = `ailoo_${nodo.id}_${idAiloo}`;

      const existente = existentesPorId.get(compositeId) || (!idAiloo ? existentesPorCodigo.get(codigoLookup) : null) || null;
      const targetDocId = existente ? existente.id : compositeId;

      const { itemNormalizado } = normalizarItemAilooAInventario(rawItem, nodo, existente);
      const ownerPrevio = skusEnUso.get(itemNormalizado.skuPublicoFrp);
      if (ownerPrevio && ownerPrevio !== targetDocId) {
        const suffix = String(idAiloo || targetDocId).replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(-6);
        itemNormalizado.skuPublicoFrp = `${itemNormalizado.skuPublicoFrp}-${suffix}`;
        itemNormalizado.deltaHash = calcularHashCatalogoItem(itemNormalizado);
      }
      skusEnUso.set(itemNormalizado.skuPublicoFrp, targetDocId);

      if (!existente) {
        const ref = db.collection('inventario').doc(targetDocId);
        batch.set(ref, {
          ...itemNormalizado,
          needsWooSync: true,
          wooSyncMotivo: 'nuevo_catalogo_ailoo',
          createdAt: ahora,
          updatedAt: ahora,
          creadoEn: ahora,
          actualizadoEn: ahora,
          ultimaIngestaAiloo: ahora,
        });
        opsInBatch++;
        nuevos++;
        if (itemsConDelta.length < 200) {
          itemsConDelta.push({
            id: targetDocId,
            skuPublicoFrp: itemNormalizado.skuPublicoFrp,
            nombre: itemNormalizado.nombre,
            accion: 'creado',
            stock: itemNormalizado.stock,
            precioVenta: itemNormalizado.precioVenta,
          });
        }
      } else if (forzar || !existente.createdAt || existente.deltaHash !== itemNormalizado.deltaHash) {
        const ref = db.collection('inventario').doc(targetDocId);
        batch.update(ref, {
          ...itemNormalizado,
          needsWooSync: true,
          wooSyncMotivo: 'delta_catalogo_ailoo',
          createdAt: existente.createdAt || existente.creadoEn || ahora,
          updatedAt: ahora,
          actualizadoEn: ahora,
          ultimaIngestaAiloo: ahora,
        });
        opsInBatch++;
        actualizados++;
        if (itemsConDelta.length < 200) {
          itemsConDelta.push({
            id: targetDocId,
            skuPublicoFrp: itemNormalizado.skuPublicoFrp,
            nombre: itemNormalizado.nombre,
            accion: 'actualizado',
            stock: itemNormalizado.stock,
            precioVenta: itemNormalizado.precioVenta,
          });
        }
      } else {
        sinCambiosOmitidos++;
      }

      if (opsInBatch >= BATCH_LIMIT) {
        await flushBatch();
      }
    }

    // 8. Marcar con stock = 0 cualquier ítem existente de este nodo Ailoo que haya dejado de venir con stock > 0 en la vista
    let agotados = 0;
    if (origen.items.length > 100) {
      for (const [docId, docData] of candidatosAgotados) {
        const actualizadoSinStock = {
          ...docData,
          stock: 0,
          stockSantiago: 0,
          stockRancagua: 0,
          stockSerena: 0,
          stockCentro: 0,
          stockNorte: 0,
          sucursalesConStock: 0,
        };
        const nuevoHash = calcularHashCatalogoItem(actualizadoSinStock);
        const ref = db.collection('inventario').doc(docId);
        batch.update(ref, {
          stock: 0,
          stockSantiago: 0,
          stockRancagua: 0,
          stockSerena: 0,
          stockCentro: 0,
          stockNorte: 0,
          sucursalesConStock: 0,
          deltaHash: nuevoHash,
          needsWooSync: true,
          wooSyncMotivo: 'agotado_en_ailoo',
          updatedAt: ahora,
          actualizadoEn: ahora,
          ultimaIngestaAiloo: ahora,
        });
        opsInBatch++;
        actualizados++;
        agotados++;
        if (itemsConDelta.length < 200) {
          itemsConDelta.push({
            id: docId,
            skuPublicoFrp: docData.skuPublicoFrp || docData.codigo || docId,
            nombre: docData.nombre || 'REPUESTO AILOO',
            accion: 'agotado_stock_0',
            stock: 0,
            precioVenta: Number(docData.precioVenta || 0),
          });
        }
        if (opsInBatch >= BATCH_LIMIT) {
          await flushBatch();
        }
      }
    }

    await flushBatch();

    const duracionMs = Math.max(0, Date.now() - inicioMs);
    const ultimaIngestaOrigenAiloo = origen.ultimaIngestaOrigenAiloo || null;
    const tsOrigenMs = ultimaIngestaOrigenAiloo ? Date.parse(ultimaIngestaOrigenAiloo) : NaN;
    const edadOrigenMin = Number.isFinite(tsOrigenMs)
      ? Math.max(0, Math.round((Date.now() - tsOrigenMs) / 60000))
      : null;

    await nodoRef.update({
      ultimaSincronizacionCatalogo: ahora,
      ...(ultimaIngestaOrigenAiloo ? { ultimaIngestaOrigenAiloo } : {}),
      ...(Array.isArray(origen.mapTraslado) && origen.mapTraslado.length > 0
        ? { mapTraslado: origen.mapTraslado }
        : {}),
      ultimoError: null,
      ultimoResumenCatalogo: {
        totalLeidos: origen.items.length,
        nuevos,
        actualizados,
        agotados,
        sinCambiosOmitidos,
        modoOrigen: origen.modoOrigen,
        duracionMs,
        ...(ultimaIngestaOrigenAiloo ? { ultimaIngestaOrigenAiloo, edadOrigenMin } : {}),
      },
    });

    console.log(
      JSON.stringify({
        evento: 'sync_catalogo_ok',
        nodoId: nodo.id,
        vistaOrigen: origen.vistaOrigen,
        totalLeidos: origen.items.length,
        nuevos,
        actualizados,
        agotados,
        sinCambiosOmitidos,
        duracion: duracionMs,
        ultimaIngestaOrigenAiloo,
        edadOrigenMin,
        timestamp: ahora,
      })
    );

    const horaChile = obtenerHoraActualChile();
    const enHorarioHabilAlerta =
      horaChile >= HORA_INICIO_ALERTA_ORIGEN_CHILE &&
      horaChile < HORA_FIN_ALERTA_ORIGEN_CHILE;
    if (
      enHorarioHabilAlerta &&
      edadOrigenMin !== null &&
      edadOrigenMin > UMBRAL_ORIGEN_DESACTUALIZADO_MIN
    ) {
      console.warn(
        JSON.stringify({
          evento: 'origen_desactualizado',
          nodoId: nodo.id,
          vistaOrigen: origen.vistaOrigen,
          ultimaIngestaOrigenAiloo,
          edadOrigenMin,
          umbralMin: UMBRAL_ORIGEN_DESACTUALIZADO_MIN,
          horaChile,
          timestamp: ahora,
        })
      );
    }

    mantenerLockActivoParaCaller = Boolean(mantenerLockAlSalir);

    return {
      nodoId: nodo.id,
      nombreNodo: nodo.nombre,
      prefijoSku: nodo.prefijoSku,
      margenPct: nodo.id === 'soluparts' ? 0 : nodo.margenPct,
      vistaOrigen: origen.vistaOrigen,
      modoOrigen: origen.modoOrigen,
      totalLeidos: origen.items.length,
      nuevos,
      actualizados,
      agotados,
      sinCambiosOmitidos,
      duracion: duracionMs,
      ultimaIngestaOrigenAiloo,
      edadOrigenMin,
      itemsConDelta,
      lockMantenido: mantenerLockActivoParaCaller,
      sincronizadoEn: ahora,
    };
  } finally {
    if (!mantenerLockActivoParaCaller) {
      await nodoRef.update({ syncLockUntil: null }).catch(() => null);
    }
  }
}

/**
 * Ejecuta la ingesta Delta de catálogo para los nodos Ailoo activos (`soluparts`).
 * Global Repuestos queda excluido como nodo Ailoo/ERP interno ya que opera por cotización WhatsApp en la Mesa de Abastecimiento.
 */
export async function sincronizarTodosLosNodosAiloo({
  forzar = false,
  mantenerLockAlSalir = false,
  obtenerOrigenOverride = null,
} = {}) {
  // Eliminar cualquier nodo 'global' residual en nodos_ailoo
  await db.collection('nodos_ailoo').doc('global').delete().catch(() => null);

  let snap = await db.collection('nodos_ailoo').get();
  if (snap.empty) {
    const ahora = new Date().toISOString();
    await db.collection('nodos_ailoo').doc('soluparts').set({
      nombre: 'Soluparts',
      projectId: 'soluparts-mostrador-prod',
      datasetId: 'soluparts',
      tablaEscalamientos: 'escalamientos',
      tablaConocimiento: 'conocimiento_aprendido',
      tablaCatalogo: 'v_agente_catalogo',
      prefijoSku: 'FRP-SOL',
      margenPct: 0,
      activo: true,
      updatedAt: ahora,
    });
    snap = await db.collection('nodos_ailoo').get();
  }

  // Si AILOO_BQ_LIVE no está activo, emitir sync_catalogo_omitido por cada nodo y salir sin sync_catalogo_fallo
  if (process.env.AILOO_BQ_LIVE !== 'true') {
    const ahoraIso = new Date().toISOString();
    const nodosOmitidos = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(n => n.id !== 'global');
    for (const n of nodosOmitidos) {
      console.log(
        JSON.stringify({
          evento: 'sync_catalogo_omitido',
          nodoId: n.id,
          motivo: 'AILOO_BQ_LIVE_apagado',
          timestamp: ahoraIso,
        })
      );
    }
    return {
      totalNodos: 0,
      totalLeidos: 0,
      totalNuevos: 0,
      totalActualizados: 0,
      totalAgotados: 0,
      totalSinCambiosOmitidos: 0,
      nodos: [],
      omitidoMotivo: 'AILOO_BQ_LIVE_apagado',
      sincronizadoEn: ahoraIso,
    };
  }

  const todosNodos = snap.docs
    .map(d => ({ id: d.id, ...d.data() }))
    .filter(n => n.id !== 'global');
  const nodos = [];
  for (const n of todosNodos) {
    const tieneVista = Boolean(
      n.projectId &&
        (n.datasetId || n.id === 'soluparts') &&
        (n.tablaCatalogo || n.vistaCatalogo)
    );
    if (n.activo === false || !tieneVista) {
      console.log(
        JSON.stringify({
          evento: 'sync_catalogo_omitido',
          nodoId: n.id,
          motivo: n.activo === false ? 'activo=false' : 'sin_vista_configurada',
          timestamp: new Date().toISOString(),
        })
      );
      continue;
    }
    nodos.push(n);
  }

  const resultados = [];
  for (const nodo of nodos) {
    const res = await sincronizarCatalogoNodoAiloo(nodo.id, {
      forzar,
      mantenerLockAlSalir,
      obtenerOrigenOverride,
    });
    resultados.push(res);
  }

  const nodosConLockMantenido = resultados.filter(r => r.lockMantenido).map(r => r.nodoId);
  const omitidoPorLock =
    resultados.length > 0 && resultados.every(r => r.motivoOmitido === 'sync_en_curso_lock_activo');

  return {
    totalNodos: resultados.length,
    totalLeidos: resultados.reduce((acc, r) => acc + r.totalLeidos, 0),
    totalNuevos: resultados.reduce((acc, r) => acc + r.nuevos, 0),
    totalActualizados: resultados.reduce((acc, r) => acc + r.actualizados, 0),
    totalAgotados: resultados.reduce((acc, r) => acc + (r.agotados || 0), 0),
    totalSinCambiosOmitidos: resultados.reduce((acc, r) => acc + r.sinCambiosOmitidos, 0),
    nodos: resultados,
    nodosConLockMantenido,
    omitidoPorLock,
    ...(omitidoPorLock ? { omitidoMotivo: 'sync_en_curso_lock_activo' } : {}),
    sincronizadoEn: new Date().toISOString(),
  };
}
