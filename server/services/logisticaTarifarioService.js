// ============================================================================
// FácilRepuestos — Motor de Tarificación Logística, Volumetría y Multi-Taller
// ----------------------------------------------------------------------------
// Resuelve:
//  1. Tallas Logísticas Automotrices (XS, S, M, L, XL) con dimensiones de caja,
//     peso físico, peso volumétrico (L×A×H / 4000) y vehículo requerido
//     (Moto/Furgón vs Peugeot Partner).
//  2. Arquitectura Multi-Hub / Multi-Taller (por defecto: Enrique Olivares 224,
//     La Florida, Santiago; escalable a nuevos talleres en RM o regiones).
//  3. Cálculo de Despacho Pre-Pagado para Repuestín (WhatsApp/Web) y WordPress:
//     - Región Metropolitana (4 Anillos desde el taller más cercano en Peugeot Partner).
//     - Regiones de Chile (4 Macrozonas × Talla XS..XL referenciado en Starken/Courier).
// ============================================================================

const TALLAS_LOGISTICAS = {
  XS: {
    codigo: "XS",
    nombre: "Talla XS — Sobre / Caja Mini",
    descripcion: "Sensores, bujías, retenes, termostatos, chapas, manillas, filtros pequeños",
    dimensionesCm: { largo: 22, ancho: 16, alto: 12 },
    pesoFisicoKg: 0.8,
    pesoVolumetricoKg: 1.1, // (22*16*12)/4000 = 1.056
    pesoTarifableKg: 1.1,
    vehiculoRequerido: "moto_o_partner",
    orden: 1,
  },
  S: {
    codigo: "S",
    nombre: "Talla S — Caja Chica",
    descripcion: "Pastillas de freno, bombas de agua/aceite, espejos, faroles traseros, homocinéticas, soportes motor, kits distribución",
    dimensionesCm: { largo: 32, ancho: 25, alto: 18 },
    pesoFisicoKg: 2.5,
    pesoVolumetricoKg: 3.6, // (32*25*18)/4000 = 3.6
    pesoTarifableKg: 3.6,
    vehiculoRequerido: "moto_o_partner",
    orden: 2,
  },
  M: {
    codigo: "M",
    nombre: "Talla M — Caja Mediana",
    descripcion: "Kits de embrague, ópticos delanteros, alternadores, motores de partida, amortiguadores, bandejas, calipers",
    dimensionesCm: { largo: 50, ancho: 38, alto: 25 },
    pesoFisicoKg: 6.5,
    pesoVolumetricoKg: 11.9, // (50*38*25)/4000 = 11.875
    pesoTarifableKg: 11.9,
    vehiculoRequerido: "peugeot_partner",
    orden: 3,
  },
  L: {
    codigo: "L",
    nombre: "Talla L — Caja Grande / Pesada",
    descripcion: "Discos y tambores de freno, cremalleras de dirección, radiadores, condensadores, culatas, cigüeñales, espirales",
    dimensionesCm: { largo: 70, ancho: 45, alto: 30 },
    pesoFisicoKg: 14.0,
    pesoVolumetricoKg: 23.6, // (70*45*30)/4000 = 23.625
    pesoTarifableKg: 23.6,
    vehiculoRequerido: "peugeot_partner",
    orden: 4,
  },
  XL: {
    codigo: "XL",
    nombre: "Talla XL — Sobredimensionado / Carrocería",
    descripcion: "Parachoques, capots, tapabarros, máscaras frontales grandes, puertas, portalones, parabrisas",
    dimensionesCm: { largo: 155, ancho: 60, alto: 40 },
    pesoFisicoKg: 12.0,
    pesoVolumetricoKg: 93.0, // (155*60*40)/4000 = 93.0 (en Starken aplica factor volumétrico especial)
    pesoTarifableKg: 38.0,
    vehiculoRequerido: "peugeot_partner_exclusiva",
    orden: 5,
  },
};

// Nodos de Despacho / Talleres Habilitados (Hub #1: Enrique Olivares 224, La Florida)
const NODOS_DESPACHO_DEFAULT = [
  {
    id: "hub-la-florida-olivares-224",
    nombre: "Casa Matriz / Taller FácilRepuestos — La Florida",
    direccion: "Enrique Olivares 224, La Florida, Santiago",
    comuna: "La Florida",
    region: "Región Metropolitana",
    lat: -33.5268,
    lng: -70.5885,
    vehiculoFlota: "Peugeot Partner / Furgón Utilitario",
    activo: true,
    esPrincipal: true,
    permiteRetiroTienda: true,
    permiteDeliveryExpress: true,
    coberturaAnillos: {
      1: [
        "la florida",
        "macul",
        "penalolen",
        "peñalolen",
        "puente alto",
        "la granja",
        "san joaquin",
      ],
      2: [
        "nunoa",
        "ñuñoa",
        "providencia",
        "santiago",
        "santiago centro",
        "san miguel",
        "la cisterna",
        "la reina",
        "las condes",
        "san ramon",
        "la pintana",
        "pirque",
      ],
      3: [
        "maipu",
        "pudahuel",
        "estacion central",
        "cerrillos",
        "quilicura",
        "huechuraba",
        "recoleta",
        "independencia",
        "conchali",
        "renca",
        "vitacura",
        "lo barnechea",
        "san bernardo",
        "el bosque",
        "lo espejo",
        "pedro aguirre cerda",
        "cerro navia",
        "lo prado",
        "quinta normal",
      ],
      4: [
        "colina",
        "chicura",
        "chicureo",
        "lampa",
        "padre hurtado",
        "penaflor",
        "peñaflor",
        "talagante",
        "buin",
        "paine",
        "calera de tango",
        "melipilla",
        "curacavi",
        "isla de maipo",
        "el monte",
        "san jose de maipo",
        "tiltil",
        "maria pinto",
      ],
    },
  },
];

// Tarifas RM en Furgón Peugeot Partner desde el Taller asignado (IVA incluido)
const TARIFAS_RM_ANILLOS = {
  1: {
    anillo: 1,
    nombre: "Anillo 1 RM (0–7 km desde Taller)",
    tiempoEstimado: "Delivery Express 2 horas (Lunes a Viernes 09:00 a 18:00 hrs; compras tras 16:00 hrs al día siguiente)",
    preciosPorTalla: {
      XS: 3990,
      S: 3990,
      M: 3990,
      L: 5990,
      XL: 9990,
    },
  },
  2: {
    anillo: 2,
    nombre: "Anillo 2 RM (7–15 km desde Taller)",
    tiempoEstimado: "Delivery Express 2 horas (Lunes a Viernes 09:00 a 18:00 hrs; compras tras 16:00 hrs al día siguiente)",
    preciosPorTalla: {
      XS: 5490,
      S: 5490,
      M: 5490,
      L: 7990,
      XL: 12990,
    },
  },
  3: {
    anillo: 3,
    nombre: "Anillo 3 RM (15–26 km Gran Santiago)",
    tiempoEstimado: "Delivery Express 2 horas (Lunes a Viernes 09:00 a 18:00 hrs; compras tras 16:00 hrs al día siguiente)",
    preciosPorTalla: {
      XS: 6990,
      S: 6990,
      M: 6990,
      L: 9990,
      XL: 15990,
    },
  },
  4: {
    anillo: 4,
    nombre: "Anillo 4 RM Periferia (26–45 km)",
    tiempoEstimado: "Delivery Santiago 2 horas (Lunes a Viernes 09:00 a 18:00 hrs; compras tras 16:00 hrs al día siguiente)",
    preciosPorTalla: {
      XS: 9990,
      S: 9990,
      M: 9990,
      L: 13990,
      XL: 21990,
    },
  },
};

// Tarifas Regiones Pre-Pagadas (Referencia Starken / Blue Express Domicilio o Agencia)
const MACROZONAS_REGIONES = {
  ZONA_CENTRO: {
    codigo: "ZONA_CENTRO",
    nombre: "Zona Centro (Valparaíso, O'Higgins, Maule, Coquimbo)",
    courierReferencia: "Starken / Courier Prepagado",
    tiempoEstimado: "24 a 48 hrs hábiles",
    preciosPorTalla: {
      XS: 4990,
      S: 6490,
      M: 9490,
      L: 14990,
      XL: 26990,
    },
    keywords: [
      "valparaiso",
      "vina del mar",
      "viña del mar",
      "quilpue",
      "villa alemana",
      "concon",
      "quillota",
      "la calera",
      "san antonio",
      "los andes",
      "san felipe",
      "limache",
      "olmue",
      "olmué",
      "casablanca",
      "la ligua",
      "la cruz",
      "hijuelas",
      "nogales",
      "quintero",
      "puchuncavi",
      "algarrobo",
      "el quisco",
      "el tabo",
      "cartagena",
      "santo domingo",
      "llay llay",
      "llay-llay",
      "catemu",
      "panquehue",
      "putaendo",
      "santa maria",
      "san esteban",
      "calle larga",
      "rinconada",
      "cabildo",
      "papudo",
      "zapallar",
      "petorca",
      "rancagua",
      "machali",
      "san fernando",
      "rengo",
      "santa cruz",
      "san vicente",
      "graneros",
      "mostazal",
      "doñihue",
      "donihue",
      "coltauco",
      "requinoa",
      "peumo",
      "las cabras",
      "pichidegua",
      "nancagua",
      "lolol",
      "peralillo",
      "pichilemu",
      "chimbarongo",
      "talca",
      "curico",
      "linares",
      "constitucion",
      "cauquenes",
      "parral",
      "molina",
      "teno",
      "romeral",
      "sagrada familia",
      "hualañe",
      "hualane",
      "licanten",
      "vichuquen",
      "colbun",
      "longavi",
      "villa alegre",
      "san javier",
      "san clemente",
      "la serena",
      "coquimbo",
      "ovalle",
      "illapel",
      "los vilos",
      "vicuna",
      "vicuña",
      "andacollo",
      "combarbala",
      "monte patria",
      "punitaqui",
      "salamanca",
      "quinta region",
      "sexta region",
      "septima region",
      "cuarta region",
      "ohiggins",
      "o'higgins",
      "maule",
    ],
  },
  ZONA_SUR: {
    codigo: "ZONA_SUR",
    nombre: "Zona Centro-Sur y Sur (Ñuble, Biobío, Araucanía, Los Ríos, Los Lagos, Atacama)",
    courierReferencia: "Starken / Courier Prepagado",
    tiempoEstimado: "48 a 72 hrs hábiles",
    preciosPorTalla: {
      XS: 5990,
      S: 7990,
      M: 12490,
      L: 19990,
      XL: 34990,
    },
    keywords: [
      "chillan",
      "san carlos",
      "bulnes",
      "nuble",
      "ñuble",
      "concepcion",
      "talcahuano",
      "san pedro de la paz",
      "chiguayante",
      "coronel",
      "lota",
      "tome",
      "penco",
      "los angeles",
      "arauco",
      "curanilahue",
      "canete",
      "cañete",
      "mulchen",
      "cabrero",
      "biobio",
      "bio bio",
      "temuco",
      "padre las casas",
      "villarrica",
      "pucon",
      "angol",
      "victoria",
      "lautaro",
      "nueva imperial",
      "pitrufquen",
      "collipulli",
      "araucania",
      "valdivia",
      "la union",
      "rio bueno",
      "panguipulli",
      "paillaco",
      "los rios",
      "puerto montt",
      "puerto varas",
      "osorno",
      "castro",
      "ancud",
      "quellon",
      "chiloe",
      "frutillar",
      "llanquihue",
      "calbuco",
      "los lagos",
      "copiapo",
      "vallenar",
      "chanaral",
      "chañaral",
      "caldera",
      "atacama",
      "octava region",
      "novena region",
      "decima region",
    ],
  },
  ZONA_NORTE: {
    codigo: "ZONA_NORTE",
    nombre: "Zona Norte Grande (Antofagasta, Tarapacá, Arica y Parinacota)",
    courierReferencia: "Starken / Courier Prepagado",
    tiempoEstimado: "3 a 5 días hábiles",
    preciosPorTalla: {
      XS: 7490,
      S: 10490,
      M: 16990,
      L: 26990,
      XL: 46990,
    },
    keywords: [
      "antofagasta",
      "calama",
      "tocopilla",
      "mejillones",
      "tal tal",
      "taltal",
      "san pedro de atacama",
      "iquique",
      "alto hospicio",
      "pozo almonte",
      "tarapaca",
      "arica",
      "parinacota",
      "segunda region",
      "primera region",
    ],
  },
  ZONA_AUSTRAL: {
    codigo: "ZONA_AUSTRAL",
    nombre: "Zona Austral Extrema (Aysén y Magallanes)",
    courierReferencia: "Starken / Carga Austral Prepagada",
    tiempoEstimado: "5 a 8 días hábiles",
    preciosPorTalla: {
      XS: 10990,
      S: 15990,
      M: 24990,
      L: 39990,
      XL: 64990,
    },
    keywords: [
      "coyhaique",
      "puerto aysen",
      "aysen",
      "chile chico",
      "cochrane",
      "punta arenas",
      "puerto natales",
      "porvenir",
      "magallanes",
    ],
  },
};

function normalizarTextoLogistica(texto = "") {
  return String(texto || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/**
 * Clasifica automáticamente cualquier repuesto del catálogo en su Talla Logística
 * (XS, S, M, L, XL) a partir de su nombre, subcategoría y categoría.
 */
function clasificarTallaLogisticaRepuesto(item = {}) {
  if (item.tallaLogistica && TALLAS_LOGISTICAS[item.tallaLogistica]) {
    const t = TALLAS_LOGISTICAS[item.tallaLogistica];
    return {
      tallaLogistica: t.codigo,
      nombreTalla: t.nombre,
      dimensionesCm: t.dimensionesCm,
      pesoFisicoKg: t.pesoFisicoKg,
      pesoVolumetricoKg: t.pesoVolumetricoKg,
      pesoTarifableKg: t.pesoTarifableKg,
      vehiculoRequerido: t.vehiculoRequerido,
    };
  }

  const texto = normalizarTextoLogistica(
    `${item.nombre || item.name || ""} ${item.subcategoria || ""} ${item.categoria || ""}`
  );

  let codigo = "S"; // Default seguro: Caja Chica

  // 1. XL — Sobredimensionado / Carrocería Grande
  if (
    /\b(parachoque|parachoques|capot|capo|tapabarro|guardafango|puerta\b|portalon|maletero|parabrisas|luneta|panel frontal|frontal completo|techo|pick up|pickup|pisadera|barra antivuelco|mascara frontal|rejilla frontal grande)\b/.test(
      texto
    ) &&
    !/\b(soporte|guia|broche|clip|moldura chica|sensor|luz|foco|emblema|logo|bisagra|chapa|manilla|amortiguador portalon)\b/.test(
      texto
    )
  ) {
    codigo = "XL";
  }
  // 2. L — Pesado o Voluminoso Mediano-Grande
  else if (
    /\b(disco de freno|disco freno|tambor de freno|tambor freno|cremallera|radiador|condensador|intercooler|culata|ciguenal|cigüeñal|eje trasero|puente trasero|cuna motor|subchasis|espiral|resorte suspension|paquete resorte|ballesta|volante motor|volante bimasa|catalitico|silenciador|escape completo|cardan|diferencial|caja de cambio|transmision completa)\b/.test(
      texto
    )
  ) {
    codigo = "L";
  }
  // 3. M — Caja Mediana
  else if (
    /\b(kit de embrague|kit embrague|prensa embrague|disco embrague|optico|faro delantero|focos delanteros|alternador|motor de partida|arranque|amortiguador|bandeja|brazo suspension|caliper|mordaza|compresor aire|compresor a\/c|electroventilador|ventilador radiador|multiple admision|multiple escape|bomba direccion|servo freno|servofreno|semieje|palier|eje completo|faro neblinero kit|mascara)\b/.test(
      texto
    )
  ) {
    codigo = "M";
  }
  // 4. XS — Sobre / Caja Mini
  else if (
    /\b(sensor|bujia|reten|termostato|chapa|manilla|interruptor|switch|rele|relay|fusible|ampolleta|bulbo|foco led|filtro de aceite|filtro aceite|filtro combustible|filtro bencina|filtro petroleo|tapa radiador|tapa aceite|tapa termostato|emblema|logo|clip|broche|goma barra|buje|bieleta|terminal direccion|terminal de direccion|rotula|bulbo temperatura|valvula pcv|valvula iac|inyector|bobina encendido|bobina|cable bujia|piola|cilindro puerta|llave|cinta airbag|cinta|telecomando|alzavidrio|correa)\b/.test(
      texto
    )
  ) {
    codigo = "XS";
  }
  // 5. S — Caja Chica (Pastillas, bombas de agua/aceite, espejos, faroles traseros, correas, kits distribución, filtros aire/cabina, etc.)
  else {
    codigo = "S";
  }

  const talla = TALLAS_LOGISTICAS[codigo];
  return {
    tallaLogistica: talla.codigo,
    nombreTalla: talla.nombre,
    dimensionesCm: talla.dimensionesCm,
    pesoFisicoKg: talla.pesoFisicoKg,
    pesoVolumetricoKg: talla.pesoVolumetricoKg,
    pesoTarifableKg: talla.pesoTarifableKg,
    vehiculoRequerido: talla.vehiculoRequerido,
  };
}

/**
 * Calcula la talla consolidada de un carrito (1 o más productos).
 * Toma la talla dominante del ítem más grande y suma los pesos; si la suma
 * de pesos supera el umbral de la talla dominante, escala 1 nivel.
 */
function calcularVolumetriaCarrito(itemsCarrito = []) {
  const lista = Array.isArray(itemsCarrito) && itemsCarrito.length > 0 ? itemsCarrito : [{}];

  let ordenMax = 1;
  let codigoDominante = "XS";
  let pesoFisicoTotalKg = 0;
  let pesoVolumetricoTotalKg = 0;
  let cantidadTotalUnidades = 0;

  const detalleItems = lista.map((item) => {
    const cantidad = Math.max(1, Number(item.cantidad || item.quantity || 1));
    const info = clasificarTallaLogisticaRepuesto(item);
    const def = TALLAS_LOGISTICAS[info.tallaLogistica] || TALLAS_LOGISTICAS.S;
    if (def.orden > ordenMax) {
      ordenMax = def.orden;
      codigoDominante = def.codigo;
    }
    pesoFisicoTotalKg += info.pesoFisicoKg * cantidad;
    pesoVolumetricoTotalKg += info.pesoVolumetricoKg * cantidad;
    cantidadTotalUnidades += cantidad;
    return {
      nombre: item.nombre || item.name || "Repuesto",
      cantidad,
      tallaLogistica: info.tallaLogistica,
      pesoFisicoUnitarioKg: info.pesoFisicoKg,
      pesoVolumetricoUnitarioKg: info.pesoVolumetricoKg,
    };
  });

  // Escalamiento por consolidación si lleva muchas unidades chicas
  const pesoTarifableConsolidadoKg = Number(
    Math.max(pesoFisicoTotalKg, pesoVolumetricoTotalKg).toFixed(1)
  );

  if (codigoDominante === "XS" && (pesoTarifableConsolidadoKg > 2.2 || cantidadTotalUnidades >= 4)) {
    codigoDominante = "S";
  } else if (codigoDominante === "S" && pesoTarifableConsolidadoKg > 7.5) {
    codigoDominante = "M";
  } else if (codigoDominante === "M" && pesoTarifableConsolidadoKg > 18.0) {
    codigoDominante = "L";
  }

  const tallaConsolidada = TALLAS_LOGISTICAS[codigoDominante] || TALLAS_LOGISTICAS.S;

  return {
    tallaConsolidada: tallaConsolidada.codigo,
    nombreTallaConsolidada: tallaConsolidada.nombre,
    dimensionesReferencialesCm: tallaConsolidada.dimensionesCm,
    pesoFisicoTotalKg: Number(pesoFisicoTotalKg.toFixed(1)),
    pesoVolumetricoTotalKg: Number(pesoVolumetricoTotalKg.toFixed(1)),
    pesoTarifableConsolidadoKg,
    vehiculoRequerido: tallaConsolidada.vehiculoRequerido,
    cantidadTotalUnidades,
    detalleItems,
  };
}

/**
 * Detecta si la dirección o comuna ingresada pertenece a la Región Metropolitana
 * (y en qué Anillo respecto al taller más cercano) o a una Macrozona de Regiones.
 */
function resolverZonaDestinoYHub(direccionOComuna = "", nodosActivos = NODOS_DESPACHO_DEFAULT) {
  const textoNorm = normalizarTextoLogistica(direccionOComuna);
  const listaNodos =
    Array.isArray(nodosActivos) && nodosActivos.length > 0
      ? nodosActivos.filter((n) => n.activo !== false)
      : NODOS_DESPACHO_DEFAULT;

  // 1. Revisar si calza con algún anillo de alguno de los talleres activos (eligiendo el anillo menor / más cercano)
  let mejorMatchRM = null;

  for (const nodo of listaNodos) {
    const anillos = nodo.coberturaAnillos || NODOS_DESPACHO_DEFAULT[0].coberturaAnillos;
    for (const numAnillo of [1, 2, 3, 4]) {
      const comunas = anillos[numAnillo] || [];
      for (const comunaKey of comunas) {
        const keyNorm = normalizarTextoLogistica(comunaKey);
        const regex = new RegExp(`(^|[^a-z0-9])${keyNorm.replace(/\s+/g, "\\s+")}($|[^a-z0-9])`, "i");
        if (regex.test(textoNorm)) {
          if (!mejorMatchRM || numAnillo < mejorMatchRM.anillo) {
            mejorMatchRM = {
              esRegionMetropolitana: true,
              anillo: numAnillo,
              comunaDetectada: comunaKey.replace(/\b\w/g, (l) => l.toUpperCase()),
              nodoOrigen: {
                id: nodo.id,
                nombre: nodo.nombre,
                direccion: nodo.direccion,
                comuna: nodo.comuna,
                vehiculoFlota: nodo.vehiculoFlota || "Peugeot Partner",
              },
            };
          }
        }
      }
    }
  }

  if (mejorMatchRM) {
    return mejorMatchRM;
  }

  // 2. Revisar si calza con una Macrozona de Regiones
  for (const [codigoZona, defZona] of Object.entries(MACROZONAS_REGIONES)) {
    for (const kw of defZona.keywords) {
      const kwNorm = normalizarTextoLogistica(kw);
      const regex = new RegExp(`(^|[^a-z0-9])${kwNorm.replace(/\s+/g, "\\s+")}($|[^a-z0-9])`, "i");
      if (regex.test(textoNorm)) {
        const nodoPrincipal = listaNodos.find((n) => n.esPrincipal) || listaNodos[0];
        return {
          esRegionMetropolitana: false,
          macrozona: codigoZona,
          nombreZona: defZona.nombre,
          ciudadORegionDetectada: kw.replace(/\b\w/g, (l) => l.toUpperCase()),
          courierReferencia: defZona.courierReferencia,
          tiempoEstimado: defZona.tiempoEstimado,
          nodoOrigen: {
            id: nodoPrincipal.id,
            nombre: nodoPrincipal.nombre,
            direccion: nodoPrincipal.direccion,
            comuna: nodoPrincipal.comuna,
            vehiculoFlota: "Traslado a Agencia Courier en Peugeot Partner",
          },
        };
      }
    }
  }

  // 3. Si menciona explícitamente "region" o "starken" sin ciudad específica -> Zona Sur (promedio nacional seguro)
  const nodoPrincipal = listaNodos.find((n) => n.esPrincipal) || listaNodos[0];
  if (/\b(region|regiones|starken|chilexpress|blue express|provincia)\b/.test(textoNorm)) {
    const defZona = MACROZONAS_REGIONES.ZONA_SUR;
    return {
      esRegionMetropolitana: false,
      macrozona: defZona.codigo,
      nombreZona: defZona.nombre,
      ciudadORegionDetectada: "Regiones de Chile",
      courierReferencia: defZona.courierReferencia,
      tiempoEstimado: defZona.tiempoEstimado,
      nodoOrigen: {
        id: nodoPrincipal.id,
        nombre: nodoPrincipal.nombre,
        direccion: nodoPrincipal.direccion,
        comuna: nodoPrincipal.comuna,
        vehiculoFlota: "Traslado a Agencia Courier en Peugeot Partner",
      },
    };
  }

  // 4. Fallback por defecto en RM (Anillo 2 Gran Santiago desde Enrique Olivares 224)
  return {
    esRegionMetropolitana: true,
    anillo: 2,
    comunaDetectada: "Santiago RM (Referencial)",
    esFallbackReferencial: true,
    nodoOrigen: {
      id: nodoPrincipal.id,
      nombre: nodoPrincipal.nombre,
      direccion: nodoPrincipal.direccion,
      comuna: nodoPrincipal.comuna,
      vehiculoFlota: nodoPrincipal.vehiculoFlota || "Peugeot Partner",
    },
  };
}

/**
 * Tabla oficial parametrizada desde `soluparts-mostrador-prod.soluparts.map_traslado`
 * (actualizada en sincronización a `nodos_ailoo/soluparts.mapTraslado`).
 */
const TABLA_MAP_TRASLADO_OFICIAL = [
  { zona_origen: "MISMA", zona_destino: "MISMA", horas_habiles: 0, corte_hora: null },
  { zona_origen: "SANTIAGO", zona_destino: "SANTIAGO", horas_habiles: 24, corte_hora: "13:00" },
  { zona_origen: "RANCAGUA", zona_destino: "SANTIAGO", horas_habiles: 72, corte_hora: null },
  { zona_origen: "SANTIAGO", zona_destino: "RANCAGUA", horas_habiles: 72, corte_hora: null },
  { zona_origen: "SERENA", zona_destino: "SANTIAGO", horas_habiles: 120, corte_hora: null },
  { zona_origen: "SANTIAGO", zona_destino: "SERENA", horas_habiles: 120, corte_hora: null },
  { zona_origen: "RANCAGUA", zona_destino: "SERENA", horas_habiles: 120, corte_hora: null },
  { zona_origen: "SERENA", zona_destino: "RANCAGUA", horas_habiles: 120, corte_hora: null },
];

/**
 * Calcula los días hábiles de traslado entre bodega zona centro y Santiago
 * a partir de `map_traslado` (`Math.ceil(horas_habiles / 24)`).
 * Si `mapTraslado` no tiene dato o `horas_habiles` no es válido (> 0), retorna `null`.
 */
function calcularDiasHabilesTrasladoBodegaCentro(
  mapTraslado = TABLA_MAP_TRASLADO_OFICIAL,
  { zonaOrigen = "RANCAGUA", zonaDestino = "SANTIAGO" } = {}
) {
  if (!Array.isArray(mapTraslado) || mapTraslado.length === 0) return null;
  const origUpper = String(zonaOrigen || "").trim().toUpperCase();
  const destUpper = String(zonaDestino || "").trim().toUpperCase();
  const fila = mapTraslado.find((r) => {
    if (!r || typeof r !== "object") return false;
    const zo = String(r.zona_origen || r.zonaOrigen || "").trim().toUpperCase();
    const zd = String(r.zona_destino || r.zonaDestino || "").trim().toUpperCase();
    return (zo === origUpper && zd === destUpper) || (zo === destUpper && zd === origUpper);
  });
  const horas = Number(fila?.horas_habiles ?? fila?.horasHabiles);
  if (!Number.isFinite(horas) || horas <= 0) return null;
  return Math.ceil(horas / 24);
}

/**
 * Determina si un ítem tiene stock únicamente en la bodega de zona centro (sin stock en Santiago).
 * Excluye ítems de bodega propia (`FRP-LOC`, `FRP-OWN`, `stock_propio`) y baterías.
 */
function esItemSoloBodegaCentroTraslado(item = {}) {
  if (!item || typeof item !== "object") return false;
  if (item.soloBodegaCentroTraslado === true) return true;
  const sku = String(item.skuPublicoFrp || item.codigo || "").toUpperCase();
  const origen = String(item.origen || item.origenCatalogo || "").toLowerCase();
  const nodo = String(item.nodoAilooId || "").toLowerCase();
  const provNombre = String(item.proveedorNombre || item.proveedor || "").toLowerCase();
  const esSolupartsItem =
    nodo === "soluparts" ||
    origen === "soluparts_ailoo" ||
    sku.startsWith("FRP-SOL-") ||
    provNombre.includes("solupart");
  if (!esSolupartsItem) return false;

  const nombrePieza = String(item.nombre || "")
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/\s+PARA\s+/)[0]
    .trim();
  const categoriaPieza = String(item.categoria || "")
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
  const esBateria =
    (/\bBATERIAS?\b/.test(`${nombrePieza} ${categoriaPieza}`) &&
      !/\b(SOPORTE|BORNE|CABLE|FUNDA|TAPA|CAJA|ALTERNADOR|ARRANQUE|PARTIDA|MOTOR)\b/.test(
        nombrePieza
      )) ||
    /\bBAT-\d+/i.test(sku);
  if (esBateria) return false;

  if (item.stockSantiago === undefined && item.stockRancagua === undefined) return false;
  const stockStgo = Number(item.stockSantiago || 0);
  const stockCentro = Number(item.stockRancagua || 0);
  const stockTotal = Number(item.stock ?? stockStgo + stockCentro);
  return stockTotal > 0 && stockStgo <= 0 && stockCentro > 0;
}

/**
 * Determina el SLA exacto de Retiro en Tienda (Enrique Olivares 224, La Florida) y
 * Despacho Delivery en Santiago según la hora actual en Chile (`America/Santiago`) y el
 * origen del stock de los repuestos.
 */
function calcularPromesaRetiroYDespacho({
  itemsCarrito = [],
  fechaActual = new Date(),
  mapTraslado = TABLA_MAP_TRASLADO_OFICIAL,
} = {}) {
  const partes = new Intl.DateTimeFormat("es-CL", {
    timeZone: "America/Santiago",
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(fechaActual);

  const map = {};
  for (const p of partes) map[p.type] = p.value;
  const diaSemana = String(map.weekday || "").toLowerCase();
  const hora = parseInt(map.hour || "12", 10);
  const minuto = parseInt(map.minute || "0", 10);
  const minutosDia = hora * 60 + minuto;
  const horaStr = `${String(hora).padStart(2, "0")}:${String(minuto).padStart(2, "0")}`;

  const esLunesAViernes = [
    "lunes",
    "martes",
    "miércoles",
    "miercoles",
    "jueves",
    "viernes",
  ].includes(diaSemana);
  const antesDeLas1130 = minutosDia < 11 * 60 + 30;
  const antesDeLas12 = minutosDia < 12 * 60;
  const enVentanaDeliveryHoy =
    esLunesAViernes && minutosDia >= 9 * 60 && minutosDia < 16 * 60;

  const lista = Array.isArray(itemsCarrito) ? itemsCarrito : [];
  let tieneSoluparts = false;
  let tienePortalProveedor = false;
  let tieneStockPropio = false;

  for (const it of lista) {
    const sku = String(it?.skuPublicoFrp || it?.codigo || "").toUpperCase();
    const origen = String(it?.origen || it?.origenCatalogo || "").toLowerCase();
    const nodo = String(it?.nodoAilooId || "").toLowerCase();
    const provNombre = String(it?.proveedorNombre || it?.proveedor || "").toLowerCase();

    if (
      nodo === "soluparts" ||
      origen === "soluparts_ailoo" ||
      sku.startsWith("FRP-SOL-") ||
      provNombre.includes("solupart")
    ) {
      tieneSoluparts = true;
    } else if (
      origen === "portal_proveedor_local" ||
      origen === "mesa_whatsapp" ||
      origen === "mesa_whatsapp_etapa3" ||
      sku.startsWith("FRP-WSP-") ||
      sku.startsWith("FRP-PROV-") ||
      sku.startsWith("FRP-LOC-") ||
      sku.startsWith("FRP-TND-") ||
      Boolean(it?.proveedorId)
    ) {
      tienePortalProveedor = true;
    } else if (
      it?.enStockPropioTienda === true ||
      origen === "stock_propio" ||
      sku.startsWith("FRP-OWN-") ||
      sku.startsWith("FRP-STOCK-") ||
      (!it?.proveedorId &&
        !nodo &&
        (!provNombre ||
          /facil\s*repuesto|bodega\s*local|stock\s*propio|enrique\s*olivares|taller\s*propio/i.test(
            provNombre
          )))
    ) {
      tieneStockPropio = true;
    } else {
      tienePortalProveedor = true;
    }
  }

  // Determinar regla aplicable al retiro según los productos en el carrito
  let tipoOrigenConsolidado = "general";
  let promesaRetiroCorta = "";
  let promesaRetiroDetallada = "";

  const itemsSoloTrasladoCentro = lista.filter((it) => esItemSoloBodegaCentroTraslado(it));
  const itemsEnSantiagoOPropio = lista.filter((it) => !esItemSoloBodegaCentroTraslado(it));
  const diasTrasladoCalc =
    Number(itemsSoloTrasladoCentro[0]?.diasHabilesTrasladoRetiro) ||
    calcularDiasHabilesTrasladoBodegaCentro(mapTraslado);

  const etiquetaCortaItem = (it) => {
    const raw = String(it?.nombre || it?.skuPublicoFrp || "Repuesto").trim();
    const base = raw.split(/\s+para\s+/i)[0].replace(/\s+/g, " ").trim();
    const sku = it?.skuPublicoFrp ? ` (\`${it.skuPublicoFrp}\`)` : "";
    return `**${base}**${sku}`;
  };

  let promesaDespachoSantiagoCorta = enVentanaDeliveryHoy
    ? "Delivery Express en 2 horas a todo Santiago (Lunes a Viernes 09:00 a 18:00 hrs)"
    : "Despacho al día hábil siguiente a primera hora (compras después de las 16:00 hrs se despachan al día siguiente; horario Delivery 2 hrs: Lunes a Viernes 09:00 a 18:00 hrs)";

  let promesaDespachoSantiagoDetallada = enVentanaDeliveryHoy
    ? `Contamos con Delivery Express en 2 horas para todo Santiago (operamos de Lunes a Viernes de 09:00 a 18:00 hrs; las compras después de las 16:00 hrs se despachan al día siguiente).`
    : `Ofrecemos Delivery en 2 horas para todo Santiago de Lunes a Viernes entre 09:00 y 18:00 hrs. Como son las ${horaStr} hrs (después del corte de las 16:00 hrs o fuera de jornada L-V), tu compra queda programada para despacho a primera hora del día hábil siguiente.`;

  if (
    itemsSoloTrasladoCentro.length > 0 &&
    itemsEnSantiagoOPropio.length === 0 &&
    Number.isFinite(diasTrasladoCalc) &&
    diasTrasladoCalc > 0
  ) {
    tipoOrigenConsolidado = "bodega_centro_traslado";
    const txtDias = `${diasTrasladoCalc} ${diasTrasladoCalc === 1 ? "día hábil" : "días hábiles"}`;
    promesaRetiroCorta = `El retiro en nuestra sucursal de La Florida (Enrique Olivares 224) toma aproximadamente ${txtDias} desde tu compra`;
    promesaRetiroDetallada = `Para este repuesto, el retiro en nuestra sucursal de La Florida (Enrique Olivares 224) toma aproximadamente ${txtDias} desde tu compra; y si eliges despacho a domicilio, el repuesto llega a Santiago en aproximadamente ${txtDias} desde tu compra y luego se despacha.`;
    promesaDespachoSantiagoCorta = `el repuesto llega a Santiago en aproximadamente ${txtDias} desde tu compra y luego se despacha`;
    promesaDespachoSantiagoDetallada = `Para este repuesto, el repuesto llega a Santiago en aproximadamente ${txtDias} desde tu compra y luego se despacha a domicilio.`;
  } else if (
    itemsSoloTrasladoCentro.length > 0 &&
    itemsEnSantiagoOPropio.length > 0 &&
    Number.isFinite(diasTrasladoCalc) &&
    diasTrasladoCalc > 0
  ) {
    tipoOrigenConsolidado = "mixto_santiago_y_traslado";
    const txtDias = `${diasTrasladoCalc} ${diasTrasladoCalc === 1 ? "día hábil" : "días hábiles"}`;
    const nombresTraslado = itemsSoloTrasladoCentro.map(etiquetaCortaItem).join(", ");
    const nombresStgo = itemsEnSantiagoOPropio.map(etiquetaCortaItem).join(", ");
    const reglaStgoTxt =
      esLunesAViernes && antesDeLas1130
        ? "retiro hoy desde las 15:30 hrs comprando antes de las 11:30 hrs (o desde las 15:30 hrs del siguiente día hábil)"
        : "retiro desde las 15:30 hrs del siguiente día hábil (compras antes de las 11:30 hrs se retiran el mismo día desde las 15:30 hrs)";
    promesaRetiroCorta = `Para ${nombresTraslado}, el retiro en nuestra sucursal de La Florida (Enrique Olivares 224) toma aproximadamente ${txtDias} desde tu compra; mientras que para ${nombresStgo} tienes ${reglaStgoTxt}`;
    promesaDespachoSantiagoCorta = `para ${nombresTraslado}, el repuesto llega a Santiago en aproximadamente ${txtDias} desde tu compra y luego se despacha; para ${nombresStgo}, despacho estándar en 24 a 48 hrs hábiles`;
    promesaDespachoSantiagoDetallada = `Para ${nombresTraslado}, el repuesto llega a Santiago en aproximadamente ${txtDias} desde tu compra y luego se despacha; mientras que para ${nombresStgo} aplica despacho estándar en 24 a 48 hrs hábiles.`;
    promesaRetiroDetallada = `${promesaRetiroCorta}. En despacho a domicilio: ${promesaDespachoSantiagoCorta}.`;
  } else if (tieneSoluparts) {
    tipoOrigenConsolidado = "soluparts";
    if (esLunesAViernes && antesDeLas1130) {
      promesaRetiroCorta =
        "Retiro HOY desde las 15:30 hrs (3:30 PM) en Enrique Olivares 224, La Florida (comprando antes de las 11:30 hrs en nuestro portal)";
      promesaRetiroDetallada =
        "Si compras en nuestro portal antes de las 11:30 del día, puedes retirar hoy mismo a partir de las 15:30 hrs (3:30 de la tarde) en nuestra sucursal de Enrique Olivares 224, La Florida; o bien te calculamos despacho según dimensión en Santiago y todo Chile.";
    } else {
      promesaRetiroCorta =
        "Retiro desde las 15:30 hrs (3:30 PM) del siguiente día hábil en Enrique Olivares 224, La Florida";
      promesaRetiroDetallada =
        "Para compras posteriores a las 11:30 hrs, tu pedido entra en el corte de antes de las 12:00 del día siguiente, por lo que puedes retirar a partir de las 15:30 hrs (3:30 de la tarde) del siguiente día hábil en Enrique Olivares 224, La Florida; o bien te calculamos despacho según dimensión en Santiago y todo Chile.";
    }
  } else if (tienePortalProveedor) {
    tipoOrigenConsolidado = "portal_proveedor";
    promesaRetiroCorta =
      "Despacho calculado según dimensión en Santiago y todo Chile (comprando en facilrepuestos.cl)";
    promesaRetiroDetallada =
      "Este repuesto se gestiona con despacho a domicilio calculado según su dimensión y talla logística en Santiago y todo Chile comprando directamente en nuestro portal facilrepuestos.cl.";
  } else if (tieneStockPropio) {
    tipoOrigenConsolidado = "stock_propio";
    promesaRetiroCorta =
      "Retiro inmediato / automático en Enrique Olivares 224, La Florida";
    promesaRetiroDetallada =
      "¡Está en nuestro stock directo en tienda! Puedes retirarlo y pagarlo de inmediato en Enrique Olivares 224, La Florida, o pedir despacho a domicilio.";
  } else {
    tipoOrigenConsolidado = "sin_items_especificos";
    promesaRetiroCorta =
      "Retiro en Enrique Olivares 224, La Florida (Stock propio inmediato · Línea Bodega Central desde 15:30 hrs comprando antes de 11:30 hrs)";
    promesaRetiroDetallada =
      "En Enrique Olivares 224, La Florida tenemos: (1) Stock propio en tienda con retiro y pago inmediato; (2) Línea Bodega Central: comprando en nuestro portal antes de las 11:30 hrs puedes retirar el mismo día desde las 15:30 hrs (3:30 PM), y si compras después de las 11:30 hrs pasa para retiro desde las 15:30 hrs del día siguiente; (3) O bien calculamos y entregamos cotización de despacho según dimensión en Santiago y todo Chile.";
  }

  const resumenReglasCliente =
    `📍 **Reglas de Retiro en Enrique Olivares 224, La Florida y Despacho en Santiago y Chile:**\n` +
    `• **Stock directo en tienda (Enrique Olivares 224):** Único con pago presencial en La Florida y retiro inmediato.\n` +
    `• **Línea Bodega Central (comprando en nuestro portal web):** Si compras **antes de las 11:30 hrs**, puedes retirar el **mismo día a partir de las 15:30 hrs (3:30 PM)** en **Enrique Olivares 224, La Florida**. Si compras **después de las 11:30 hrs**, pasa para el corte de antes de las 12:00 del día siguiente, con retiro **desde las 15:30 hrs (3:30 PM) del día siguiente** en Enrique Olivares 224.\n` +
    `• **Despacho en Santiago y todo Chile:** Calculamos y entregamos la cotización exacta según la **dimensión / talla volumétrica (XS a XL)** y tu comuna o región.`;

  return {
    horaChile: horaStr,
    diaSemana,
    esLunesAViernes,
    antesDeLas1130,
    antesDeLas12,
    enVentanaDeliveryHoy,
    tipoOrigenConsolidado,
    tieneSoluparts,
    tienePortalProveedor,
    tieneStockPropio,
    promesaRetiroCorta,
    promesaRetiroDetallada,
    promesaDespachoSantiagoCorta,
    promesaDespachoSantiagoDetallada,
    textoRetiroCarrito: promesaRetiroCorta,
    textoDespachoSantiago: promesaDespachoSantiagoCorta,
    resumenReglasCliente,
  };
}

/**
 * Cotiza el despacho pre-pagado exacto (RM en Peugeot Partner desde el taller más cercano
 * o Regiones vía Courier Prepagado según Talla Volumétrica XS..XL).
 */
function cotizarDespachoAnticipado({
  direccionOComuna = "",
  itemsCarrito = [],
  nodosActivos = NODOS_DESPACHO_DEFAULT,
  modalidad = "Despacho a domicilio",
  mapTraslado = TABLA_MAP_TRASLADO_OFICIAL,
} = {}) {
  const esRetiro = /retiro/i.test(String(modalidad || ""));
  const volumetria = calcularVolumetriaCarrito(itemsCarrito);
  const promesaSla = calcularPromesaRetiroYDespacho({ itemsCarrito, mapTraslado });
  const nodoPrincipal =
    (Array.isArray(nodosActivos) && nodosActivos.find((n) => n.esPrincipal)) ||
    NODOS_DESPACHO_DEFAULT[0];

  if (esRetiro) {
    return {
      modalidad: "Retiro en tienda",
      costoDespachoConIva: 0,
      esPrepagado: true,
      esRegionMetropolitana: true,
      tituloTarifa: `Retiro Gratis en Taller (${nodoPrincipal.direccion})`,
      tiempoEstimado: promesaSla.promesaRetiroCorta,
      promesaSla,
      nodoOrigen: {
        id: nodoPrincipal.id,
        nombre: nodoPrincipal.nombre,
        direccion: nodoPrincipal.direccion,
        comuna: nodoPrincipal.comuna,
      },
      volumetria,
      explicacionCliente: `${promesaSla.promesaRetiroDetallada}`,
    };
  }

  const destino = resolverZonaDestinoYHub(direccionOComuna, nodosActivos);
  const talla = volumetria.tallaConsolidada;

  const refRmMin = TARIFAS_RM_ANILLOS[1].preciosPorTalla[talla] || 3990;
  const refRmMax = TARIFAS_RM_ANILLOS[3].preciosPorTalla[talla] || 6990;
  const refCentro = MACROZONAS_REGIONES.ZONA_CENTRO.preciosPorTalla[talla] || 6490;
  const refSur = MACROZONAS_REGIONES.ZONA_SUR.preciosPorTalla[talla] || 7990;
  const refNorte = MACROZONAS_REGIONES.ZONA_NORTE.preciosPorTalla[talla] || 10490;

  const resumenPreciosReferencialesNacional = {
    talla,
    santiagoRangoTexto: `$${refRmMin.toLocaleString("es-CL")} a $${refRmMax.toLocaleString("es-CL")} IVA inc.`,
    zonaCentroTexto: `~$${refCentro.toLocaleString("es-CL")} IVA inc.`,
    zonaSurNorteTexto: `~$${refSur.toLocaleString("es-CL")} a $${refNorte.toLocaleString("es-CL")} IVA inc.`,
  };

  if (destino.esRegionMetropolitana) {
    const defAnillo = TARIFAS_RM_ANILLOS[destino.anillo] || TARIFAS_RM_ANILLOS[2];
    const costo = defAnillo.preciosPorTalla[talla] || defAnillo.preciosPorTalla.S;
    const minRef = Math.max(3990, costo - 1000);
    const maxRef = costo + 1500;

    return {
      modalidad: "Despacho a domicilio",
      costoDespachoConIva: costo,
      rangoReferencialMin: minRef,
      rangoReferencialMax: maxRef,
      rangoReferencialTexto: `$${minRef.toLocaleString("es-CL")} a $${maxRef.toLocaleString("es-CL")} IVA inc.`,
      resumenPreciosReferencialesNacional,
      esPrepagado: true,
      esRegionMetropolitana: true,
      anillo: defAnillo.anillo,
      comunaDetectada: destino.comunaDetectada,
      esFallbackReferencial: Boolean(destino.esFallbackReferencial),
      tituloTarifa: `Delivery Propio FácilRepuestos — ${defAnillo.nombre} (${volumetria.tallaConsolidada})`,
      tiempoEstimado: promesaSla.promesaDespachoSantiagoCorta,
      promesaSla,
      medioTransporte: destino.nodoOrigen.vehiculoFlota || "Peugeot Partner",
      nodoOrigen: destino.nodoOrigen,
      volumetria,
      explicacionCliente: `${promesaSla.promesaDespachoSantiagoDetallada} Salida desde ${destino.nodoOrigen.direccion} hacia ${destino.comunaDetectada} (Caja Talla ${talla}, ~${volumetria.pesoTarifableConsolidadoKg} kg volumétricos).`,
    };
  }

  const defMacrozona =
    MACROZONAS_REGIONES[destino.macrozona] || MACROZONAS_REGIONES.ZONA_SUR;
  const costoRegion =
    defMacrozona.preciosPorTalla[talla] || defMacrozona.preciosPorTalla.S;
  const minRefReg = Math.max(4990, costoRegion - 1500);
  const maxRefReg = costoRegion + 1500;

  return {
    modalidad: "Despacho a domicilio (Regiones Prepagado)",
    costoDespachoConIva: costoRegion,
    rangoReferencialMin: minRefReg,
    rangoReferencialMax: maxRefReg,
    rangoReferencialTexto: `$${minRefReg.toLocaleString("es-CL")} a $${maxRefReg.toLocaleString("es-CL")} IVA inc.`,
    resumenPreciosReferencialesNacional,
    esPrepagado: true,
    esRegionMetropolitana: false,
    macrozona: defMacrozona.codigo,
    nombreZona: defMacrozona.nombre,
    comunaDetectada: destino.ciudadORegionDetectada,
    tituloTarifa: `Envío Prepagado a Regiones — ${defMacrozona.nombre} (Talla ${talla})`,
    tiempoEstimado:
      promesaSla.tipoOrigenConsolidado === "bodega_centro_traslado" ||
      promesaSla.tipoOrigenConsolidado === "mixto_santiago_y_traslado"
        ? promesaSla.promesaDespachoSantiagoCorta
        : defMacrozona.tiempoEstimado,
    promesaSla,
    medioTransporte: defMacrozona.courierReferencia,
    nodoOrigen: destino.nodoOrigen,
    volumetria,
    explicacionCliente: `Envío 100% prepagado (sin sorpresas por pagar al recibir) saliendo desde ${destino.nodoOrigen.direccion} vía ${defMacrozona.courierReferencia} hacia ${destino.ciudadORegionDetectada} (Caja Talla ${talla}: ${volumetria.dimensionesReferencialesCm.largo}×${volumetria.dimensionesReferencialesCm.ancho}×${volumetria.dimensionesReferencialesCm.alto} cm, ~${volumetria.pesoTarifableConsolidadoKg} kg).`,
  };
}

/**
 * Carga la lista de nodos/talleres desde Firestore (`nodos_despacho`).
 * Si aún no existe la colección, inicializa el Hub #1 (Enrique Olivares 224, La Florida).
 */
async function obtenerNodosDespachoActivos(db) {
  if (!db) return NODOS_DESPACHO_DEFAULT;
  try {
    const snap = await db.collection("nodos_despacho").get();
    if (snap.empty) {
      const hubDefault = NODOS_DESPACHO_DEFAULT[0];
      await db
        .collection("nodos_despacho")
        .doc(hubDefault.id)
        .set({
          ...hubDefault,
          actualizadoEn: new Date().toISOString(),
        });
      return NODOS_DESPACHO_DEFAULT;
    }
    const nodos = [];
    snap.forEach((doc) => {
      const d = doc.data();
      if (d && d.activo !== false) {
        nodos.push({ id: doc.id, ...d });
      }
    });
    return nodos.length > 0 ? nodos : NODOS_DESPACHO_DEFAULT;
  } catch (_err) {
    return NODOS_DESPACHO_DEFAULT;
  }
}

export {
  TALLAS_LOGISTICAS,
  NODOS_DESPACHO_DEFAULT,
  TARIFAS_RM_ANILLOS,
  MACROZONAS_REGIONES,
  TABLA_MAP_TRASLADO_OFICIAL,
  calcularDiasHabilesTrasladoBodegaCentro,
  esItemSoloBodegaCentroTraslado,
  clasificarTallaLogisticaRepuesto,
  calcularVolumetriaCarrito,
  calcularPromesaRetiroYDespacho,
  resolverZonaDestinoYHub,
  cotizarDespachoAnticipado,
  obtenerNodosDespachoActivos,
};

