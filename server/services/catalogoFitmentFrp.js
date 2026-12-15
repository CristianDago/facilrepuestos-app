/**
 * server/services/catalogoFitmentFrp.js
 *
 * MOTOR DE FITMENT Y CATÁLOGO DESGLOSADO DE FÁCILREPUESTOS (`v_agente_catalogo_frp`)
 * ──────────────────────────────────────────────────────────────────────────────────
 * Implementa de forma 100% nativa en FácilRepuestos los 3 pilares que hacen que Luna
 * (`soluparts-agent`) funcione con precisión humana:
 *
 *  1. Lista Oficial de las 74 Marcas de WordPress + `map_marca_alias.csv` + Auto-Descubrimiento
 *     dinámico cuando se agregan nuevos proveedores o nuevos productos en `inventario`.
 *  2. Parser de Fitment Muchos-a-Muchos (portado de `transformacion/20_fitment.sql`):
 *     Convierte cada título `"PIEZA Para MARCA1 MOD1, MOD2 / MARCA2 MOD3"` en filas individuales
 *     limpias `(sku, tipo_pieza, marca, modelo, cilindrada, anio_desde, anio_hasta, stock_vendible)`.
 *  3. Selector Semántico con Gemini (`gemini-2.5-flash` sobre las piezas reales del vehículo):
 *     Lee la frase COMPLETA del cliente (sin parcelar ni recortar palabras) junto con todas las
 *     piezas que existen en `v_agente_catalogo_frp` para su vehículo, eligiendo el SKU exacto
 *     o indicando `sin_stock` cuando la pieza pedida no está entre los productos del auto.
 */

import { google } from 'googleapis';

const GCP_PROJECT_DEFAULT =
  process.env.GCP_PROJECT ||
  process.env.GOOGLE_CLOUD_PROJECT ||
  'gen-lang-client-0500452328';

const googleAuth = new google.auth.GoogleAuth({
  scopes: ['https://www.googleapis.com/auth/cloud-platform'],
});

// ─── 1. LAS 74 MARCAS OFICIALES DE WORDPRESS (FACILREPUESTOS.CL) ──────────────
export const MARCAS_OFICIALES_WORDPRESS_FRP = [
  'ALFA ROMEO',
  'AUDI',
  'BAIC',
  'BMW',
  'BRILLIANCE',
  'BYD',
  'CHANGAN',
  'CHERY',
  'CHEVROLET',
  'CHRYSLER',
  'CITROEN',
  'CUMMINS',
  'DACIA',
  'DAEWOO',
  'DAIHATSU',
  'DFM',
  'DFSK',
  'DODGE',
  'FAW',
  'FIAT',
  'FORD',
  'FOTON',
  'FUSO',
  'GAC',
  'GAC GONOW',
  'GEELY',
  'GMC',
  'GONOW',
  'GREAT WALL',
  'HAFEI',
  'HAIMA',
  'HAVAL',
  'HONDA',
  'HYUNDAI',
  'ISUZU',
  'IVECO',
  'JAC',
  'JAGUAR',
  'JEEP',
  'JETOUR',
  'JINBEI',
  'JMC',
  'KARRY',
  'KIA',
  'KYC',
  'LAND ROVER',
  'LEXUS',
  'LIFAN',
  'MAHINDRA',
  'MAXUS',
  'MAZDA',
  'MERCEDES-BENZ',
  'MG',
  'MINI',
  'MITSUBISHI',
  'NISSAN',
  'OMODA',
  'OPEL',
  'PEUGEOT',
  'PORSCHE',
  'RAM',
  'RENAULT',
  'SEAT',
  'SHINERAY',
  'SKODA',
  'SMART',
  'SSANGYONG',
  'SUBARU',
  'SUZUKI',
  'TOYOTA',
  'VOLKSWAGEN',
  'VOLVO',
  'ZNA',
  'ZOTYE',
  'ZX',
];

// ─── 2. TABLA DE ALIAS DE MARCAS (`map_marca_alias.csv` + Variantes WordPress) ─
export const MAP_MARCA_ALIAS_BASE = {
  // Las 75 marcas canónicas apuntando a sí mismas
  ...Object.fromEntries(MARCAS_OFICIALES_WORDPRESS_FRP.map((m) => [m, m])),
  // Alias PUROS de marca (cuando aparecen al inicio del bloque, se remueve el nombre de la marca y lo que sigue es el modelo)
  'CITROËN': 'CITROEN',
  'MERCEDES BENZ': 'MERCEDES-BENZ',
  MERCEDES: 'MERCEDES-BENZ',
  MB: 'MERCEDES-BENZ',
  'ALFA-ROMEO': 'ALFA ROMEO',
  ALFAROMEO: 'ALFA ROMEO',
  'LAND-ROVER': 'LAND ROVER',
  LANDROVER: 'LAND ROVER',
  'BAIC YINXIANG': 'BAIC',
  BRILLANCE: 'BRILLIANCE',
  BRILANCE: 'BRILLIANCE',
  BRILIANCE: 'BRILLIANCE',
  'BYD AUTO': 'BYD',
  CHANA: 'CHANGAN',
  CHANAGAN: 'CHANGAN',
  CHANGA: 'CHANGAN',
  SHANGAN: 'CHANGAN',
  CHANGHE: 'CHANGAN',
  CHETY: 'CHERY',
  CHERRY: 'CHERY',
  SHERY: 'CHERY',
  CHEBROLET: 'CHEVROLET',
  CHEVY: 'CHEVROLET',
  DFK: 'DFSK',
  DSFK: 'DFSK',
  DFKS: 'DFSK',
  'DFM MOTOR': 'DFM',
  DFLM: 'DFM',
  DONGFENG: 'DFM',
  'DONG FENG': 'DFM',
  DONFENG: 'DFM',
  DANFENG: 'DFM',
  DONFEN: 'DFM',
  FOTONO: 'FOTON',
  PHOTON: 'FOTON',
  'MITSUBISHI FUSO': 'FUSO',
  'GAC MOTOR': 'GAC',
  GEELI: 'GEELY',
  GEELLY: 'GEELY',
  GELY: 'GEELY',
  GELLY: 'GEELY',
  JILI: 'GEELY',
  'GREAT WALL HAVAL': 'HAVAL',
  GREATWALL: 'GREAT WALL',
  'GREAT-WALL': 'GREAT WALL',
  'GRET WALL': 'GREAT WALL',
  GW: 'GREAT WALL',
  GWM: 'GREAT WALL',
  HAFEY: 'HAFEI',
  HIUNDAY: 'HYUNDAI',
  HYUNDAY: 'HYUNDAI',
  HUNDAY: 'HYUNDAI',
  'JAC MOTORS': 'JAC',
  YAC: 'JAC',
  JA: 'JAC',
  JIMBEI: 'JINBEI',
  JINBEY: 'JINBEI',
  LDV: 'MAXUS',
  'MAXUS LDV': 'MAXUS',
  'MG MOTOR': 'MG',
  'MORRIS GARAGES': 'MG',
  NISAN: 'NISSAN',
  PEULLOT: 'PEUGEOT',
  PEYOT: 'PEUGEOT',
  SWM: 'SHINERAY',
  SANGYONG: 'SSANGYONG',
  'SSANG YONG': 'SSANGYONG',
  SUBARO: 'SUBARU',
  SUSUKI: 'SUZUKI',
  ZUZUKI: 'SUZUKI',
  VW: 'VOLKSWAGEN',
  WOLKSWAGEN: 'VOLKSWAGEN',
  'ZNA NISSAN': 'ZNA',
  ZOYTE: 'ZOTYE',
  'ZX AUTO': 'ZX',
  ZXAUTO: 'ZX',
};

// Modelos que cuando aparecen directo después de "PARA" (sin el nombre de la marca antes, ej. "para MG3, MG5" o "para MD201, MS201" o "para GRAND TIGGO")
// identifican la marca Y a la vez se conservan como nombre del modelo (no se recortan del texto de modelos).
export const MODELOS_INICIO_BLOQUE_A_MARCA = {
  MG3: 'MG',
  MG5: 'MG',
  MG6: 'MG',
  'MG ZS': 'MG',
  'MG ZX': 'MG',
  'MG GT': 'MG',
  'MG GS': 'MG',
  'MG RX5': 'MG',
  'MG 350': 'MG',
  'MG 360': 'MG',
  'MG 550': 'MG',
  'MG 750': 'MG',
  RX5: 'MG',
  'GRAND TIGGO': 'CHERY',
  TIGGO: 'CHERY',
  ARRIZO: 'CHERY',
  FULWIN: 'CHERY',
  FACE: 'CHERY',
  BEAT: 'CHERY',
  IQ: 'CHERY',
  S21: 'CHERY',
  DESTINY: 'CHERY',
  MD201: 'CHANGAN',
  MS201: 'CHANGAN',
  M201: 'CHANGAN',
  CM5: 'CHANGAN',
  CM10: 'CHANGAN',
  CS15: 'CHANGAN',
  CS35: 'CHANGAN',
  CS55: 'CHANGAN',
  CS75: 'CHANGAN',
  CX70: 'CHANGAN',
  A500: 'CHANGAN',
  EADO: 'CHANGAN',
  ALSVIN: 'CHANGAN',
  HUNTER: 'CHANGAN',
  BENNI: 'CHANGAN',
  HONOR: 'CHANGAN',
  COOLRAY: 'GEELY',
  EMGRAND: 'GEELY',
  AZKARRA: 'GEELY',
  OKAVANGO: 'GEELY',
  GX3: 'GEELY',
  LC: 'GEELY',
  EC7: 'GEELY',
  MK: 'GEELY',
  CK: 'GEELY',
  SL: 'GEELY',
  POER: 'GREAT WALL',
  WINGLE: 'GREAT WALL',
  HOVER: 'GREAT WALL',
  VOLEEX: 'GREAT WALL',
  FLORID: 'GREAT WALL',
  DEER: 'GREAT WALL',
  SAFE: 'GREAT WALL',
  SOCOOL: 'GREAT WALL',
  H3: 'GREAT WALL',
  H5: 'GREAT WALL',
  M4: 'GREAT WALL',
  C30: 'GREAT WALL',
  JOLION: 'HAVAL',
  DARGO: 'HAVAL',
  H2: 'HAVAL',
  H6: 'HAVAL',
  H7: 'HAVAL',
  'T5 EVO': 'DFM',
  'T5 L': 'DFM',
  T5L: 'DFM',
  JOYEAR: 'DFM',
  SX5: 'DFM',
  SX6: 'DFM',
  AX4: 'DFM',
  AX5: 'DFM',
  AX7: 'DFM',
  S30: 'DFM',
  H30: 'DFM',
  A30: 'DFM',
  S50: 'DFM',
  S500: 'DFM',
  S1: 'JAC',
  S2: 'JAC',
  S3: 'JAC',
  S5: 'JAC',
  JS2: 'JAC',
  JS3: 'JAC',
  JS4: 'JAC',
  JS6: 'JAC',
  JS8: 'JAC',
  J2: 'JAC',
  J3: 'JAC',
  J4: 'JAC',
  J5: 'JAC',
  J6: 'JAC',
  'GRAND S3': 'JAC',
  REFINE: 'JAC',
  SUNRAY: 'JAC',
  T6: 'JAC',
  T8: 'JAC',
  X200: 'JAC',
  URBAN: 'JAC',
  TOURING: 'JMC',
  VIGUS: 'JMC',
  CONQUER: 'JMC',
  CARRYING: 'JMC',
  'LIFAN FOISON': 'LIFAN',
  FOISON: 'LIFAN',
  X50: 'LIFAN',
  X60: 'LIFAN',
  X70: 'LIFAN',
  MYWAY: 'LIFAN',
  MIDI: 'FOTON',
  AUMARK: 'FOTON',
  TERRACOTA: 'FOTON',
  TUNLAND: 'FOTON',
  GRATOUR: 'FOTON',
  VIEW: 'FOTON',
  KAUSAY: 'FOTON',
  TM3: 'FOTON',
  GLORY: 'DFSK',
  KONECT: 'BRILLIANCE',
  EUPHORIA: 'BRILLIANCE',
  SPLENDOR: 'BRILLIANCE',
  FSV: 'BRILLIANCE',
  FRV: 'BRILLIANCE',
  HAISE: 'JINBEI',
  HAICE: 'JINBEI',
  KONKA: 'JINBEI',
  MINYI: 'HAFEI',
  RUIYI: 'HAFEI',
  ZHONGYI: 'HAFEI',
  LOBO: 'HAFEI',
  RICH: 'ZNA',
  ADMIRAL: 'ZX',
  'GRAND TIGER': 'ZX',
  GS3: 'GAC',
  GS4: 'GAC',
  GS8: 'GAC',
  EMKOO: 'GAC',
  EMZOOM: 'GAC',
};

// Stopwords de modelo (`map_modelo_stopword` de `20_fitment.sql` — OJO: OLD y NEW NO van acá porque distinguen generación)
const MODELO_STOPWORDS = new Set([
  'VAN',
  'CARGO',
  'TRUCK',
  'PASAJERO',
  'PASAJEROS',
  'MINIBUS',
  'FURGON',
  'CAMION',
  'CAMIONETA',
  'PICKUP',
  'SUV',
  'SEDAN',
  'HB',
  'HATCHBACK',
  'CABINA',
  'DOBLE',
  'SIMPLE',
  'DCAB',
  'SCAB',
  'CHASIS',
  'BOX',
  'CARGOBOX',
  'MT',
  'AT',
  'CVT',
  '4X2',
  '4X4',
  '2WD',
  '4WD',
  'AWD',
  'DIESEL',
  'BENCINA',
  'BENCINERO',
  'PETROLERO',
  'TURBO',
  'EURO4',
  'EURO5',
  'EURO6',
]);

function limpiarTextoSinTildes(str = '') {
  return String(str || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

/**
 * Construye en memoria la vista desglosada `v_agente_catalogo_frp` (equivalente a `20_fitment.sql` + `70_sucursales.sql`)
 * y el mapa vivo de marcas y modelos auto-descubiertos desde `inventario` y `proveedores`.
 */
export function construirIndiceFitmentCatalogoFrp(itemsInventario = [], proveedores = []) {
  const aliasMarcaMap = { ...MAP_MARCA_ALIAS_BASE };
  const marcasTrabajadasSet = new Set(MARCAS_OFICIALES_WORDPRESS_FRP);
  const modeloAMarcaMap = {};

  // 1) Auto-descubrir marcas desde la colección `proveedores` (Mesa WSP y Portal Proveedores)
  if (Array.isArray(proveedores)) {
    for (const p of proveedores) {
      const listaM = [
        ...(Array.isArray(p.marcas) ? p.marcas : []),
        ...(Array.isArray(p.marcasVehiculo) ? p.marcasVehiculo : []),
        ...(Array.isArray(p.marcasEspecialidad) ? p.marcasEspecialidad : []),
      ];
      for (const mRaw of listaM) {
        const mNorm = limpiarTextoSinTildes(mRaw);
        if (mNorm && mNorm.length >= 2 && mNorm !== 'MULTIMARCA') {
          const canon = aliasMarcaMap[mNorm] || mNorm;
          aliasMarcaMap[mNorm] = canon;
          marcasTrabajadasSet.add(canon);
        }
      }
    }
  }

  // Ordenar alias por largo descendente para que "GREAT WALL" le gane a "GW" y "GAC GONOW" le gane a "GAC" (igual que `20_fitment.sql` línea 95)
  const obtenerAliasOrdenados = () =>
    Object.entries(aliasMarcaMap).sort((a, b) => b[0].length - a[0].length);

  let aliasOrdenados = obtenerAliasOrdenados();
  const modelosInicioOrdenados = Object.entries(MODELOS_INICIO_BLOQUE_A_MARCA).sort(
    (a, b) => b[0].length - a[0].length
  );

  const resolverMarcaAlInicioDeBloque = (bloque = '') => {
    const bTrim = bloque.trim();
    // 1) Si empieza con un modelo compuesto explícito como "MG3", "MG5", "MG6", "GRAND TIGGO", "MD201", etc.,
    //    asignar la marca canónica pero CONSERVAR el modelo completo dentro de `textoModelos` para no perderlo.
    for (const [modPref, canonica] of modelosInicioOrdenados) {
      if (bTrim === modPref || bTrim.startsWith(`${modPref} `) || bTrim.startsWith(`${modPref},`)) {
        const modLimpio = modPref.startsWith(`${canonica} `)
          ? modPref.slice(canonica.length + 1).trim() + bTrim.slice(modPref.length)
          : bTrim;
        return {
          alias: modPref,
          marcaCanonica: canonica,
          textoModelos: modLimpio.trim(),
        };
      }
    }
    // 2) Alias de marca tradicional: recorta el nombre de la marca y deja la lista de modelos
    for (const [alias, canonica] of aliasOrdenados) {
      if (bTrim === alias || bTrim.startsWith(`${alias} `)) {
        const resto = bTrim.slice(alias.length).trim();
        return {
          alias,
          marcaCanonica: canonica,
          textoModelos: resto,
        };
      }
    }
    return { alias: null, marcaCanonica: null, textoModelos: bTrim };
  };

  const filasAplicacion = [];
  const porMarca = new Map();

  for (const item of itemsInventario) {
    const skuPub =
      item.skuPublicoFrp ||
      (item.nodoAilooId === 'soluparts' ? `FRP-SOL-${item.codigo}` : `FRP-LOC-${item.codigo}`);
    const stockVendible =
      item.nodoAilooId === 'soluparts' &&
      (item.stockSantiago !== undefined || item.stockRancagua !== undefined)
        ? Math.max(0, Number(item.stockSantiago || 0) + Number(item.stockRancagua || 0))
        : Number(item.stock || 0);

    // Paso 1 de `20_fitment.sql` mejorado: limpiar paréntesis de ofertas manteniendo OLD/NEW,
    // y reparar errores de tipeo reales del catálogo ("(SIN LADO)para HAFEI", "paraJAC S2", "par CHERY", paréntesis sin cerrar antes de "para").
    const nombreUpper = limpiarTextoSinTildes(item.nombre || '');
    const nombreNorm = nombreUpper
      .replace(/\((?:OFERTA|BODEGAZO|LIQUIDACION)[^)]*\)?/g, ' ')
      .replace(/\((?![^)]*\bPARA?\b)[^)]*$/g, ' ')
      .replace(/\)PARA\b/g, ') PARA ')
      .replace(/\bPARA([A-Z]{2,})\b/g, 'PARA $1')
      .replace(/\bPAR\s+(CHERY|CHANGAN|GREAT WALL|MG|JAC|DFM|DFSK|BYD|GEELY|LIFAN|FOTON|HAVAL|BRILLIANCE)\b/g, 'PARA $1')
      .replace(/\s+/g, ' ')
      .trim();

    // Separar por la primera ocurrencia de " PARA "
    const matchPara = nombreNorm.match(/^(.*?)\s+PARA\s+(.*)$/);
    let tipoPieza = (matchPara ? matchPara[1] : nombreNorm).trim();
    let textoAplicacion = matchPara ? matchPara[2].trim() : '';

    // Si en Ailoo olvidaron escribir "PARA" en el título (ej. "BOBINA CHERY IQ OLD 1.1 / DFSK DF2900", "PORTALON LIFAN 620", "BOTONERA TRASERA ARRIZO 3 OLD"),
    // detectar el corte donde empieza la primera marca o modelo conocido en la segunda mitad del título.
    if (!textoAplicacion) {
      const palabrasTit = nombreNorm.split(/\s+/);
      for (let i = 1; i < palabrasTit.length; i++) {
        const subResto = palabrasTit.slice(i).join(' ');
        const det = resolverMarcaAlInicioDeBloque(subResto);
        if (det.marcaCanonica && (det.textoModelos || i >= 2)) {
          tipoPieza = palabrasTit.slice(0, i).join(' ').trim();
          textoAplicacion = subResto;
          break;
        }
      }
    }

    // Si el ítem de un proveedor nuevo trae `marcaVehiculo` explícita aunque no tenga "PARA" en el título, auto-registrarla
    if (item.marcaVehiculo) {
      const mExp = limpiarTextoSinTildes(item.marcaVehiculo);
      if (mExp && mExp !== 'MULTIMARCA') {
        const canonExp = aliasMarcaMap[mExp] || mExp;
        if (!aliasMarcaMap[mExp]) {
          aliasMarcaMap[mExp] = canonExp;
          aliasOrdenados = obtenerAliasOrdenados();
        }
        marcasTrabajadasSet.add(canonExp);
      }
    }

    if (!textoAplicacion) {
      // Si el producto proviene de un Proveedor Local / Bodega Propia y declara `compatibilidadesVehiculo` o `marcasCompatibles` en Firestore,
      // desglosar cada marca/modelo compatible como fila en `v_agente_catalogo_frp`.
      const compatListDoc = Array.isArray(item.compatibilidadesVehiculo) ? item.compatibilidadesVehiculo : [];
      const marcasDoc = Array.isArray(item.marcasCompatibles) ? item.marcasCompatibles : [];
      if (compatListDoc.length > 0) {
        for (const c of compatListDoc) {
          const mNorm = limpiarTextoSinTildes(c.marca || '');
          const marcaCan = aliasMarcaMap[mNorm] || mNorm || null;
          if (marcaCan) marcasTrabajadasSet.add(marcaCan);
          const fila = {
            producto_id: item.id,
            sku: skuPub,
            codigo: item.codigo || '',
            producto: item.nombre || '',
            tipo_pieza: tipoPieza,
            precio: Number(item.precioVenta || item.precioCompra || 0),
            marca: marcaCan,
            modelo: limpiarTextoSinTildes(c.modelo || '') || null,
            cilindrada: null,
            anio_desde: Number(c.anioDesde || item.anioDesde || 0) || null,
            anio_hasta: Number(c.anioHasta || item.anioHasta || 0) || null,
            stock: stockVendible,
            stock_santiago: Math.max(0, Number(item.stockSantiago ?? stockVendible)),
            stock_rancagua: Math.max(0, Number(item.stockRancagua ?? 0)),
            ubicacion: String(item.ubicacion || item.ubicacionBodega || '').trim(),
            disponible: stockVendible > 0,
            es_soluparts: item.nodoAilooId === 'soluparts',
            itemOriginal: item,
          };
          filasAplicacion.push(fila);
          if (fila.marca) {
            if (!porMarca.has(fila.marca)) porMarca.set(fila.marca, []);
            porMarca.get(fila.marca).push(fila);
          }
        }
        continue;
      }
      if (marcasDoc.length > 0) {
        for (const mRaw of marcasDoc) {
          const mNorm = limpiarTextoSinTildes(mRaw);
          if (!mNorm || mNorm === 'MULTIMARCA') continue;
          const marcaCan = aliasMarcaMap[mNorm] || mNorm;
          marcasTrabajadasSet.add(marcaCan);
          const modsDeMarca =
            item.modelosCompatibles && Array.isArray(item.modelosCompatibles[mRaw]) && item.modelosCompatibles[mRaw].length > 0
              ? item.modelosCompatibles[mRaw]
              : [null];
          for (const modItem of modsDeMarca) {
            const fila = {
              producto_id: item.id,
              sku: skuPub,
              codigo: item.codigo || '',
              producto: item.nombre || '',
              tipo_pieza: tipoPieza,
              precio: Number(item.precioVenta || item.precioCompra || 0),
              marca: marcaCan,
              modelo: modItem ? limpiarTextoSinTildes(modItem) : null,
              cilindrada: null,
              anio_desde: Number(item.anioDesde || 0) || null,
              anio_hasta: Number(item.anioHasta || 0) || null,
              stock: stockVendible,
              stock_santiago: Math.max(0, Number(item.stockSantiago ?? stockVendible)),
              stock_rancagua: Math.max(0, Number(item.stockRancagua ?? 0)),
              ubicacion: String(item.ubicacion || item.ubicacionBodega || '').trim(),
              disponible: stockVendible > 0,
              es_soluparts: item.nodoAilooId === 'soluparts',
              itemOriginal: item,
            };
            filasAplicacion.push(fila);
            if (fila.marca) {
              if (!porMarca.has(fila.marca)) porMarca.set(fila.marca, []);
              porMarca.get(fila.marca).push(fila);
            }
          }
        }
        continue;
      }

      const marcaFallback = item.marcaVehiculo
        ? aliasMarcaMap[limpiarTextoSinTildes(item.marcaVehiculo)] ||
          limpiarTextoSinTildes(item.marcaVehiculo)
        : null;
      const fila = {
        producto_id: item.id,
        sku: skuPub,
        codigo: item.codigo || '',
        producto: item.nombre || '',
        tipo_pieza: tipoPieza,
        precio: Number(item.precioVenta || item.precioCompra || 0),
        marca: marcaFallback,
        modelo: limpiarTextoSinTildes(item.modeloVehiculo || '') || null,
        cilindrada: null,
        anio_desde: Number(item.anioDesde || 0) || null,
        anio_hasta: Number(item.anioHasta || 0) || null,
        stock: stockVendible,
        stock_santiago: Math.max(0, Number(item.stockSantiago ?? stockVendible)),
        stock_rancagua: Math.max(0, Number(item.stockRancagua ?? 0)),
        ubicacion: String(item.ubicacion || item.ubicacionBodega || '').trim(),
        disponible: stockVendible > 0,
        es_soluparts: item.nodoAilooId === 'soluparts',
        itemOriginal: item,
      };
      filasAplicacion.push(fila);
      if (fila.marca) {
        if (!porMarca.has(fila.marca)) porMarca.set(fila.marca, []);
        porMarca.get(fila.marca).push(fila);
      }
      continue;
    }

    // Paso 2 y 3 de `20_fitment.sql`: partir por "/" (bloques de marca) con herencia hacia adelante (`LAST_VALUE(marca_canonica IGNORE NULLS)`)
    const bloquesBrutos = textoAplicacion
      .split('/')
      .map((b) => {
        const bTrim = b.trim();
        const subPara = bTrim.match(/^.*?\s+PARA\s+(.*)$/);
        return (subPara ? subPara[1] : bTrim).trim();
      })
      .filter(Boolean);

    let ultimaMarcaCanonica = null;

    for (const bloque of bloquesBrutos) {
      let { marcaCanonica, textoModelos } = resolverMarcaAlInicioDeBloque(bloque);

      // Auto-descubrimiento: si un proveedor nuevo subió "PASTILLAS PARA SUBARU FORESTER" y la primera palabra no estaba en alias
      if (!marcaCanonica && !ultimaMarcaCanonica) {
        const primerToken = bloque.split(/\s+/)[0] || '';
        if (primerToken.length >= 3 && /^[A-Z]+$/.test(primerToken) && !MODELO_STOPWORDS.has(primerToken)) {
          marcaCanonica = primerToken;
          aliasMarcaMap[primerToken] = primerToken;
          marcasTrabajadasSet.add(primerToken);
          aliasOrdenados = obtenerAliasOrdenados();
          textoModelos = bloque.slice(primerToken.length).trim();
        }
      }

      const marcaEfectiva = marcaCanonica || ultimaMarcaCanonica;
      if (marcaCanonica) {
        ultimaMarcaCanonica = marcaCanonica;
      }

      // Paso 4 de `20_fitment.sql`: partir por "," (modelos individuales dentro de la marca)
      const tokensModelo = (textoModelos || '')
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

      if (tokensModelo.length === 0 && marcaEfectiva) {
        tokensModelo.push('');
      }

      for (const tok of tokensModelo) {
        const mCil = tok.match(/\b(\d\.\d)\b/);
        const cilindrada = mCil ? mCil[1] : null;

        const mRango = tok.match(/\b((?:19|20)\d{2})\s*-\s*((?:19|20)\d{2})\b/);
        const mDesde = tok.match(/\b(?:DESDE|DEL|A PARTIR DE)\s+((?:19|20)\d{2})\b/);
        const mHasta = tok.match(/\b(?:HASTA|ANTES DE)\s+((?:19|20)\d{2})\b/);
        const mSuelto = !mRango && !mDesde && !mHasta ? tok.match(/\b((?:19|20)\d{2})\b/) : null;

        const anioDesde = mRango
          ? Number(mRango[1])
          : mDesde
          ? Number(mDesde[1])
          : mSuelto
          ? Number(mSuelto[1])
          : Number(item.anioDesde || 0) || null;
        const anioHasta = mRango
          ? Number(mRango[2])
          : mHasta
          ? Number(mHasta[1])
          : mSuelto
          ? Number(mSuelto[1])
          : Number(item.anioHasta || 0) || null;

        let modeloBruto = tok
          .replace(/\b(?:19|20)\d{2}(?:\s*-\s*(?:19|20)\d{2})?\b/g, ' ')
          .replace(/\b(?:DESDE|HASTA|EN ADELANTE|A PARTIR DE|ANTES DE)\b/g, ' ')
          .replace(/\b\d\.\d(?:T|L)?\b/g, ' ')
          .replace(/[()]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();

        if (marcaEfectiva && modeloBruto.startsWith(`${marcaEfectiva} `)) {
          modeloBruto = modeloBruto.slice(marcaEfectiva.length + 1).trim();
        }
        modeloBruto = modeloBruto.replace(/^[\s-]+|[\s-]+$/g, '').trim();

        const palabrasModelo = modeloBruto.split(/\s+/).filter(Boolean);
        const palabrasUtiles = palabrasModelo.filter((w) => !MODELO_STOPWORDS.has(w));
        // Si para marcas comerciales (ej. LIFAN VAN 1.3, GAC GONOW CARGO/TRUCK) el modelo en Ailoo es literalmente "VAN" / "CARGO" / "TRUCK", conservar `modeloBruto` como fallback
        const modeloLimpio =
          palabrasUtiles.length > 0
            ? palabrasUtiles.join(' ')
            : palabrasModelo.length > 0
            ? palabrasModelo.join(' ')
            : null;

        if (modeloLimpio && marcaEfectiva) {
          const baseMod = palabrasUtiles[0];
          if (
            baseMod &&
            baseMod.length >= 2 &&
            !aliasMarcaMap[baseMod] &&
            !MODELO_STOPWORDS.has(baseMod) &&
            baseMod !== 'NEW' &&
            baseMod !== 'OLD'
          ) {
            modeloAMarcaMap[baseMod] = marcaEfectiva;
          }
          if (!aliasMarcaMap[modeloLimpio]) {
            modeloAMarcaMap[modeloLimpio] = marcaEfectiva;
          }
        }

        const fila = {
          producto_id: item.id,
          sku: skuPub,
          codigo: item.codigo || '',
          producto: item.nombre || '',
          tipo_pieza: tipoPieza,
          precio: Number(item.precioVenta || item.precioCompra || 0),
          marca: marcaEfectiva,
          modelo: modeloLimpio,
          cilindrada,
          anio_desde: anioDesde,
          anio_hasta: anioHasta,
          stock: stockVendible,
          stock_santiago: Math.max(0, Number(item.stockSantiago ?? stockVendible)),
          stock_rancagua: Math.max(0, Number(item.stockRancagua ?? 0)),
          ubicacion: String(item.ubicacion || item.ubicacionBodega || '').trim(),
          disponible: stockVendible > 0,
          es_soluparts: item.nodoAilooId === 'soluparts',
          itemOriginal: item,
        };

        filasAplicacion.push(fila);
        if (marcaEfectiva) {
          if (!porMarca.has(marcaEfectiva)) porMarca.set(marcaEfectiva, []);
          porMarca.get(marcaEfectiva).push(fila);
        }
      }
    }
  }

  return {
    filasAplicacion,
    porMarca,
    aliasMarcaMap,
    modeloAMarcaMap,
    marcasTrabajadas: Array.from(marcasTrabajadasSet),
  };
}

/**
 * Consulta en el índice `v_agente_catalogo_frp` todas las piezas disponibles para la marca y modelo del vehículo
 * (equivalente al `SELECT * FROM v_agente_catalogo WHERE marca = @marca AND modelo LIKE @modelo` que ejecuta Luna).
 */
export function consultarPiezasVehiculoEnIndice({
  indice,
  marca = '',
  modelo = '',
  anio = null,
  soloConStock = false,
}) {
  if (!indice || !indice.porMarca) return [];
  const marcaNorm = limpiarTextoSinTildes(marca);
  const marcaCanonica = indice.aliasMarcaMap?.[marcaNorm] || marcaNorm;
  if (!marcaCanonica || !indice.porMarca.has(marcaCanonica)) return [];

  const filasMarca = indice.porMarca.get(marcaCanonica) || [];
  const modeloNorm = limpiarTextoSinTildes(modelo);
  const modeloBase = modeloNorm
    .split(/[\s-]+/)
    .filter((w) => w && !MODELO_STOPWORDS.has(w) && !/^\d\.\d$/i.test(w))[0] || '';

  const EQUIVALENCIAS_FAMILIA = {
    JS2: ['JS2', 'S2'],
    S2: ['S2', 'JS2'],
    JS3: ['JS3', 'S3'],
    S3: ['S3', 'JS3'],
    JS4: ['JS4', 'S4'],
    S4: ['S4', 'JS4'],
    S50: ['S50', 'JOYEAR'],
    S500: ['S500', 'JOYEAR'],
    JOYEAR: ['JOYEAR', 'S50', 'S500', 'X3', 'XL'],
  };
  const modelosAceptados = modeloBase
    ? EQUIVALENCIAS_FAMILIA[modeloBase] || [modeloBase]
    : [];

  const filtradas = filasMarca.filter((f) => {
    if (soloConStock && !f.disponible) return false;
    if (anio && f.anio_desde && anio < f.anio_desde) return false;
    if (anio && f.anio_hasta && anio > f.anio_hasta) return false;
    if (!modeloBase) return true;
    if (!f.modelo) return false;
    return modelosAceptados.some((m) => new RegExp(`\\b${m}\\b`).test(f.modelo));
  });

  // Deduplicar por `sku`, agrupando los modelos/cilindradas a los que aplica dentro de esa marca
  const porSku = new Map();
  for (const f of filtradas) {
    if (!porSku.has(f.sku)) {
      porSku.set(f.sku, {
        ...f,
        modelos_aplicacion: f.modelo ? [f.modelo + (f.cilindrada ? ` ${f.cilindrada}` : '')] : [],
      });
    } else if (f.modelo) {
      const etq = f.modelo + (f.cilindrada ? ` ${f.cilindrada}` : '');
      const actual = porSku.get(f.sku);
      if (!actual.modelos_aplicacion.includes(etq)) {
        actual.modelos_aplicacion.push(etq);
      }
    }
  }

  return Array.from(porSku.values());
}

/**
 * Pilar 2 de Luna nativo en Repuestín:
 * Recibe la FRASE COMPLETA del cliente (sin parcelar) y la lista de piezas reales del vehículo en `v_agente_catalogo_frp`.
 * Gemini lee los nombres reales del catálogo del auto y selecciona únicamente el(los) SKU(s) que corresponden a lo que el cliente pide,
 * o indica que no hay stock si la pieza pedida no está en la lista.
 */
export async function seleccionarPiezaConGeminiSobreCatalogoVehiculo({
  textoCliente = '',
  vehiculo = null,
  piezasDelVehiculo = [],
  forzarEjecucion = false,
}) {
  const modoSelector = String(process.env.GEMINI_SELECTOR_MODO || 'off')
    .trim()
    .toLowerCase();
  if (!forzarEjecucion && modoSelector === 'off') {
    return null;
  }
  if (!Array.isArray(piezasDelVehiculo) || piezasDelVehiculo.length === 0) {
    return null;
  }

  try {
    const client = await googleAuth.getClient();
    const tokenRes = await client.getAccessToken();
    const accessToken = tokenRes?.token;
    if (!accessToken) return null;

    const piezasConStock = piezasDelVehiculo.filter((p) => p.disponible && p.stock > 0);
    if (piezasConStock.length === 0) return { skusSeleccionados: [], sinStockConfirmado: true };

    const listaCatalogoTxt = piezasConStock
      .slice(0, 80)
      .map(
        (p) =>
          `- SKU: ${p.sku} | Pieza: ${p.tipo_pieza} | Aplicación: ${p.marca} ${p.modelos_aplicacion.join(', ')} | Precio: $${p.precio} | Stock: ${p.stock}`
      )
      .join('\n');

    const vehTxt = [vehiculo?.marca, vehiculo?.modelo, vehiculo?.anio, vehiculo?.motor]
      .filter(Boolean)
      .join(' ');

    const systemPrompt = `Eres el motor selector de catálogo de Repuestín (basado en las reglas estrictas de Luna / Soluparts).
Tu única tarea es leer el mensaje completo del cliente (sin recortar palabras) y revisar la lista de productos disponibles con stock para su vehículo (${vehTxt}).

REGLAS ESTRICTAS (NO SE ROMPEN):
1. Elige ÚNICAMENTE el(los) SKU(s) de la lista que correspondan exactamente a la pieza y lado/posición que el cliente está pidiendo.
2. Si el cliente dice que NO quiere una pieza ("no los metales", "no quiero el parachoque solo marco bisel", "no es el bisel neblinero sino el marco bisel"), JAMÁS selecciones la pieza rechazada.
3. NUNCA ofrezcas una sub-pieza o accesorio distinto como reemplazo (ej. NO elijas una CORREA ni un TENSOR si pide un ALTERNADOR; NO elijas un METAL AXIAL si pide un AXIAL de dirección; NO elijas el PARACHOQUE completo si pide el MARCO / BISEL / MOLDURA / MENSULA del parachoque).
4. Respeta estrictamente el lado (IZQUIERDO / LH / Piloto vs DERECHO / RH / Copiloto) y la posición (DELANTERO vs TRASERO). Si pide un lado y en la lista con stock solo está el lado contrario, devuelve skusSeleccionados vacío ([]).
5. Si existen dos generaciones con stock (ej. OLD y NEW) y el cliente no especificó cuál generación es, devuelve ambos SKUs para que el cliente elija.
6. Devuelve ÚNICAMENTE un JSON válido: {"skusSeleccionados": ["FRP-..."]}`;

    const schema = {
      type: 'OBJECT',
      properties: {
        skusSeleccionados: {
          type: 'ARRAY',
          items: { type: 'STRING' },
        },
      },
      required: ['skusSeleccionados'],
    };

    const proyectos = Array.from(
      new Set([GCP_PROJECT_DEFAULT, 'gen-lang-client-0500452328', 'soluparts-mostrador-prod'])
    );

    for (const proj of proyectos) {
      const url = `https://aiplatform.googleapis.com/v1/projects/${proj}/locations/global/publishers/google/models/gemini-2.5-flash:generateContent`;
      let resp = null;
      try {
        resp = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: `[MENSAJE COMPLETO DEL CLIENTE]:\n${textoCliente}\n\n[CATÁLOGO CON STOCK PARA ${vehTxt}]:\n${listaCatalogoTxt}`,
                  },
                ],
              },
            ],
            generationConfig: {
              temperature: 0,
              maxOutputTokens: 256,
              thinkingConfig: { thinkingBudget: 0 },
              responseMimeType: 'application/json',
              responseSchema: schema,
            },
          }),
          signal: AbortSignal.timeout(7000),
        });
      } catch (errFetch) {
        console.warn(
          JSON.stringify({
            evento: 'gemini_vertex_error',
            componente: 'GEMINI_SELECTOR',
            proyecto: proj,
            region: 'global',
            modelo: 'gemini-2.5-flash',
            codigoHttp: 'EXCEPTION',
            error: errFetch?.name || 'Error',
          })
        );
        continue;
      }

      if (!resp.ok) {
        console.warn(
          JSON.stringify({
            evento: 'gemini_vertex_error',
            componente: 'GEMINI_SELECTOR',
            proyecto: proj,
            region: 'global',
            modelo: 'gemini-2.5-flash',
            codigoHttp: resp.status,
          })
        );
        continue;
      }

      const data = await resp.json();
      const rawText = (data?.candidates?.[0]?.content?.parts || [])
        .filter((p) => !p.thought && p.text)
        .map((p) => p.text)
        .join('')
        .trim();
      if (rawText) {
        const parsed = JSON.parse(rawText);
        if (Array.isArray(parsed.skusSeleccionados)) {
          return {
            skusSeleccionados: parsed.skusSeleccionados,
            sinStockConfirmado: parsed.skusSeleccionados.length === 0,
          };
        }
      }
    }
  } catch (err) {
    console.warn(
      JSON.stringify({
        evento: 'gemini_vertex_error',
        componente: 'GEMINI_SELECTOR',
        proyecto: GCP_PROJECT_DEFAULT,
        region: 'global',
        modelo: 'gemini-2.5-flash',
        codigoHttp: 'EXCEPTION',
        error: err?.name || 'Error',
      })
    );
  }
  return null;
}
