<?php
/**
 * Plugin Name: FácilRepuestos - Motor de Tarifario Logístico por Talla (XS..XL), Anillos RM y Macrozonas Regiones
 * Description: Conecta WooCommerce en facilrepuestos.cl con la matriz oficial de FácilRepuestos (Tallas XS, S, M, L, XL × 4 Anillos RM y 4 Macrozonas de Regiones).
 * Version: 2.0.0
 * Author: FácilRepuestos
 */

if (!defined('ABSPATH')) {
    exit;
}

/**
 * 1. Normalizador de texto (sin tildes, minúsculas) para comparar comunas y nombres de repuestos.
 */
function frp_norm_texto($str) {
    $s = mb_strtolower(trim((string) $str), 'UTF-8');
    $reemplazos = [
        'á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n',
        'Á' => 'a', 'É' => 'e', 'Í' => 'i', 'Ó' => 'o', 'Ú' => 'u', 'Ü' => 'u', 'Ñ' => 'n',
    ];
    return strtr($s, $reemplazos);
}

/**
 * 2. Clasifica un producto de WooCommerce en su Talla Logística (XS, S, M, L, XL)
 *    usando exactamente las mismas reglas que server/services/logisticaTarifarioService.js.
 */
function frp_clasificar_talla_repuesto($nombre_producto) {
    $texto = frp_norm_texto($nombre_producto);

    $pesos = [
        'XS' => ['orden' => 1, 'fisico' => 0.8,  'volumetrico' => 1.1],
        'S'  => ['orden' => 2, 'fisico' => 2.5,  'volumetrico' => 3.6],
        'M'  => ['orden' => 3, 'fisico' => 6.5,  'volumetrico' => 11.9],
        'L'  => ['orden' => 4, 'fisico' => 14.0, 'volumetrico' => 23.6],
        'XL' => ['orden' => 5, 'fisico' => 12.0, 'volumetrico' => 38.0],
    ];

    $codigo = 'S';

    // 1. XL — Sobredimensionado / Carrocería
    if (
        preg_match('/\b(parachoque|parachoques|capot|capo|tapabarro|guardafango|puerta|portalon|maletero|parabrisas|luneta|techo|panel frontal|frontal completo|alma parachoque|refuerzo parachoque|motor completo|block motor|pickup|estribos|pisadera)\b/', $texto) &&
        !preg_match('/\b(soporte|guia|broche|clip|moldura chica|sensor|luz|foco|emblema|logo|bisagra|chapa|manilla|amortiguador portalon|mensula)\b/', $texto)
    ) {
        $codigo = 'XL';
    }
    // 2. L — Pesado o Voluminoso Mediano-Grande
    elseif (
        preg_match('/\b(disco de freno|disco freno|tambor de freno|tambor freno|cremallera|radiador|condensador|intercooler|culata|ciguenal|eje trasero|puente trasero|cuna motor|subchasis|espiral|resorte suspension|paquete resorte|ballesta|volante motor|volante bimasa|catalitico|silenciador|escape completo|cardan|diferencial|caja de cambio|transmision completa)\b/', $texto)
    ) {
        $codigo = 'L';
    }
    // 3. M — Caja Mediana
    elseif (
        preg_match('/\b(kit de embrague|kit embrague|prensa embrague|disco embrague|optico|faro delantero|focos delanteros|alternador|motor de partida|arranque|amortiguador|bandeja|brazo suspension|caliper|mordaza|compresor aire|compresor a\/c|electroventilador|ventilador radiador|multiple admision|multiple escape|bomba direccion|servo freno|servofreno|semieje|palier|eje completo|faro neblinero kit|mascara)\b/', $texto)
    ) {
        $codigo = 'M';
    }
    // 4. XS — Sobre / Caja Mini
    elseif (
        preg_match('/\b(sensor|bujia|reten|termostato|chapa|manilla|interruptor|switch|rele|relay|fusible|ampolleta|bulbo|foco led|filtro de aceite|filtro aceite|filtro combustible|filtro bencina|filtro petroleo|tapa radiador|tapa aceite|tapa termostato|emblema|logo|clip|broche|goma barra|buje|bieleta|terminal direccion|terminal de direccion|rotula|bulbo temperatura|valvula pcv|valvula iac|inyector|bobina encendido|bobina|cable bujia|piola|cilindro puerta|llave|cinta airbag|cinta|telecomando|alzavidrio|correa)\b/', $texto)
    ) {
        $codigo = 'XS';
    }

    return [
        'talla'       => $codigo,
        'orden'       => $pesos[$codigo]['orden'],
        'fisico'      => $pesos[$codigo]['fisico'],
        'volumetrico' => $pesos[$codigo]['volumetrico'],
    ];
}

/**
 * 3. Calcula la Talla Consolidada del paquete de WooCommerce ($package['contents']).
 */
function frp_calcular_talla_paquete($package) {
    $orden_max = 1;
    $talla_dominante = 'XS';
    $peso_fisico_total = 0.0;
    $peso_vol_total = 0.0;
    $unidades_totales = 0;

    $contents = isset($package['contents']) && is_array($package['contents']) ? $package['contents'] : [];
    if (empty($contents)) {
        return 'S';
    }

    foreach ($contents as $item) {
        $qty = isset($item['quantity']) ? max(1, (int) $item['quantity']) : 1;
        $nombre = '';
        if (isset($item['data']) && is_object($item['data']) && method_exists($item['data'], 'get_name')) {
            $nombre = $item['data']->get_name();
        }
        $info = frp_clasificar_talla_repuesto($nombre);
        if ($info['orden'] > $orden_max) {
            $orden_max = $info['orden'];
            $talla_dominante = $info['talla'];
        }
        $peso_fisico_total += $info['fisico'] * $qty;
        $peso_vol_total += $info['volumetrico'] * $qty;
        $unidades_totales += $qty;
    }

    $peso_tarifable = max($peso_fisico_total, $peso_vol_total);
    if ($talla_dominante === 'XS' && ($peso_tarifable > 2.2 || $unidades_totales >= 4)) {
        $talla_dominante = 'S';
    } elseif ($talla_dominante === 'S' && $peso_tarifable > 7.5) {
        $talla_dominante = 'M';
    } elseif ($talla_dominante === 'M' && $peso_tarifable > 18.0) {
        $talla_dominante = 'L';
    }

    return $talla_dominante;
}

/**
 * 4. Resuelve el destino (Anillo 1..4 en RM o Macrozona en Regiones) y devuelve
 *    el costo con IVA y el título descriptivo para el checkout de WooCommerce.
 */
function frp_cotizar_despacho_paquete($package) {
    $talla = frp_calcular_talla_paquete($package);

    $dest = isset($package['destination']) && is_array($package['destination']) ? $package['destination'] : [];
    $state_raw = isset($dest['state']) ? strtoupper(trim((string) $dest['state'])) : '';
    $city_raw  = isset($dest['city']) ? (string) $dest['city'] : '';
    $addr1_raw = isset($dest['address']) ? (string) $dest['address'] : (isset($dest['address_1']) ? (string) $dest['address_1'] : '');
    $addr2_raw = isset($dest['address_2']) ? (string) $dest['address_2'] : '';

    $texto_ubicacion = frp_norm_texto($city_raw . ' ' . $addr1_raw . ' ' . $addr2_raw);

    // Tarifas RM por Anillo (IVA inc.)
    $tarifas_rm = [
        1 => [
            'nombre' => 'Anillo 1 RM',
            'plazo'  => '24 a 48 hrs hábiles',
            'precios' => ['XS' => 3990, 'S' => 3990, 'M' => 3990, 'L' => 5990, 'XL' => 9990],
            'comunas' => ['la florida', 'macul', 'penalolen', 'puente alto', 'la granja', 'san joaquin'],
        ],
        2 => [
            'nombre' => 'Anillo 2 RM',
            'plazo'  => '24 a 48 hrs hábiles',
            'precios' => ['XS' => 5490, 'S' => 5490, 'M' => 5490, 'L' => 7990, 'XL' => 12990],
            'comunas' => ['nunoa', 'providencia', 'santiago', 'santiago centro', 'san miguel', 'la cisterna', 'la reina', 'las condes', 'san ramon', 'la pintana', 'pirque'],
        ],
        3 => [
            'nombre' => 'Anillo 3 RM',
            'plazo'  => '24 a 48 hrs hábiles',
            'precios' => ['XS' => 6990, 'S' => 6990, 'M' => 6990, 'L' => 9990, 'XL' => 15990],
            'comunas' => ['maipu', 'pudahuel', 'estacion central', 'cerrillos', 'quilicura', 'huechuraba', 'recoleta', 'independencia', 'conchali', 'renca', 'vitacura', 'lo barnechea', 'san bernardo', 'el bosque', 'lo espejo', 'pedro aguirre cerda', 'cerro navia', 'lo prado', 'quinta normal'],
        ],
        4 => [
            'nombre' => 'Anillo 4 RM Periferia',
            'plazo'  => '24 a 48 hrs hábiles',
            'precios' => ['XS' => 9990, 'S' => 9990, 'M' => 9990, 'L' => 13990, 'XL' => 21990],
            'comunas' => ['colina', 'chicureo', 'lampa', 'tiltil', 'til til', 'padre hurtado', 'penaflor', 'talagante', 'buin', 'paine', 'calera de tango', 'melipilla', 'curacavi', 'isla de maipo', 'el monte', 'san jose de maipo', 'maria pinto', 'alhue'],
        ],
    ];

    // Macrozonas Regiones (IVA inc.)
    $macrozonas = [
        'ZONA_CENTRO' => [
            'nombre' => 'Zona Centro (V, VI, VII y IV Región)',
            'plazo'  => '24 a 48 hrs hábiles vía Starken / Blue Express',
            'precios' => ['XS' => 4990, 'S' => 6490, 'M' => 9490, 'L' => 14990, 'XL' => 26990],
            'states' => ['CL-VS', 'VS', 'CL-LI', 'LI', 'CL-ML', 'ML', 'CL-CO', 'CO'],
            'comunas' => [
                'valparaiso', 'vina del mar', 'quilpue', 'villa alemana', 'concon', 'quillota', 'la calera', 'calera',
                'san antonio', 'los andes', 'san felipe', 'limache', 'olmue', 'casablanca', 'la ligua', 'la cruz',
                'hijuelas', 'nogales', 'quintero', 'puchuncavi', 'algarrobo', 'el quisco', 'el tabo', 'cartagena',
                'santo domingo', 'llay llay', 'llaillay', 'catemu', 'panquehue', 'putaendo', 'santa maria',
                'san esteban', 'calle larga', 'rinconada', 'cabildo', 'papudo', 'zapallar', 'petorca',
                'rancagua', 'machali', 'san fernando', 'rengo', 'santa cruz', 'san vicente', 'graneros', 'mostazal',
                'donihue', 'coltauco', 'requinoa', 'peumo', 'las cabras', 'pichidegua', 'nancagua', 'lolol', 'peralillo',
                'pichilemu', 'chimbarongo', 'talca', 'curico', 'linares', 'constitucion', 'cauquenes', 'parral',
                'molina', 'teno', 'romeral', 'sagrada familia', 'hualane', 'licanten', 'vichuquen', 'colbun', 'longavi',
                'villa alegre', 'san javier', 'san clemente', 'la serena', 'coquimbo', 'ovalle', 'illapel', 'los vilos',
                'vicuna', 'andacollo', 'combarbala', 'monte patria', 'punitaqui', 'salamanca',
            ],
        ],
        'ZONA_SUR' => [
            'nombre' => 'Zona Centro-Sur y Sur',
            'plazo'  => '48 a 72 hrs hábiles vía Starken / Blue Express',
            'precios' => ['XS' => 5990, 'S' => 7990, 'M' => 12490, 'L' => 19990, 'XL' => 34990],
            'states' => ['CL-NB', 'NB', 'CL-BI', 'BI', 'CL-AR', 'AR', 'CL-LR', 'LR', 'CL-LL', 'LL', 'CL-AT', 'AT'],
            'comunas' => [
                'chillan', 'san carlos', 'bulnes', 'coelemu', 'quirihue', 'coihueco', 'yungay',
                'concepcion', 'talcahuano', 'hualpen', 'san pedro de la paz', 'chiguayante', 'coronel', 'lota', 'tome',
                'penco', 'los angeles', 'arauco', 'curanilahue', 'lebu', 'canete', 'mulchen', 'nacimiento', 'laja', 'cabrero',
                'temuco', 'padre las casas', 'villarrica', 'pucon', 'angol', 'victoria', 'lautaro', 'nueva imperial',
                'carahue', 'pitrufquen', 'collipulli', 'traiguen', 'curacautin', 'loncoche',
                'valdivia', 'la union', 'rio bueno', 'panguipulli', 'paillaco', 'los lagos', 'lanco', 'mariquina', 'futrono',
                'puerto montt', 'puerto varas', 'osorno', 'castro', 'ancud', 'quellon', 'chiloe', 'frutillar', 'llanquihue',
                'calbuco', 'purranque', 'rio negro', 'copiapo', 'vallenar', 'chanaral', 'caldera', 'tierra amarilla', 'huasco',
            ],
        ],
        'ZONA_NORTE' => [
            'nombre' => 'Zona Norte Grande',
            'plazo'  => '3 a 5 días hábiles vía Starken / Blue Express',
            'precios' => ['XS' => 7490, 'S' => 10490, 'M' => 16990, 'L' => 26990, 'XL' => 46990],
            'states' => ['CL-AN', 'AN', 'CL-TA', 'TA', 'CL-AP', 'AP'],
            'comunas' => [
                'antofagasta', 'calama', 'tocopilla', 'mejillones', 'taltal', 'san pedro de atacama', 'maria elena',
                'iquique', 'alto hospicio', 'pozo almonte', 'pica', 'arica', 'putre',
            ],
        ],
        'ZONA_AUSTRAL' => [
            'nombre' => 'Zona Austral Extrema',
            'plazo'  => '5 a 8 días hábiles vía Starken / Carga Austral',
            'precios' => ['XS' => 10990, 'S' => 15990, 'M' => 24990, 'L' => 39990, 'XL' => 64990],
            'states' => ['CL-AI', 'AI', 'CL-MA', 'MA'],
            'comunas' => [
                'coyhaique', 'coihaique', 'puerto aysen', 'aysen', 'chile chico', 'cochrane',
                'punta arenas', 'puerto natales', 'porvenir', 'puerto williams',
            ],
        ],
    ];

    // PASO A: Si escribió una comuna de Regiones explícitamente en Ciudad/Comuna, respetarla primero
    if ($texto_ubicacion !== '') {
        foreach ($macrozonas as $cod_zona => $z) {
            foreach ($z['comunas'] as $comuna_kw) {
                if (preg_match('/(^|[^a-z0-9])' . preg_quote($comuna_kw, '/') . '($|[^a-z0-9])/', $texto_ubicacion)) {
                    $costo = $z['precios'][$talla];
                    $comuna_cap = mb_convert_case($comuna_kw, MB_CASE_TITLE, 'UTF-8');
                    return [
                        'es_rm'  => false,
                        'costo'  => $costo,
                        'titulo' => sprintf('Despacho a %s — %s (Talla %s · %s)', $comuna_cap, $z['nombre'], $talla, $z['plazo']),
                    ];
                }
            }
        }

        // PASO B: Revisar si escribió una comuna de la Región Metropolitana (Anillos 1 a 4)
        foreach ($tarifas_rm as $num_anillo => $anillo) {
            foreach ($anillo['comunas'] as $comuna_rm) {
                if (preg_match('/(^|[^a-z0-9])' . preg_quote($comuna_rm, '/') . '($|[^a-z0-9])/', $texto_ubicacion)) {
                    $costo = $anillo['precios'][$talla];
                    $comuna_cap = mb_convert_case($comuna_rm, MB_CASE_TITLE, 'UTF-8');
                    return [
                        'es_rm'  => true,
                        'costo'  => $costo,
                        'titulo' => sprintf('Delivery FácilRepuestos a %s — %s (Talla %s · %s)', $comuna_cap, $anillo['nombre'], $talla, $anillo['plazo']),
                    ];
                }
            }
        }
    }

    // PASO C: Si aún no escribe comuna reconocida, resolver por el selector de Región ($state_raw)
    if ($state_raw === 'CL-RM' || $state_raw === 'RM') {
        $anillo_def = $tarifas_rm[2];
        return [
            'es_rm'  => true,
            'costo'  => $anillo_def['precios'][$talla],
            'titulo' => sprintf('Delivery Furgón FácilRepuestos RM (Talla %s · %s)', $talla, $anillo_def['plazo']),
        ];
    }

    foreach ($macrozonas as $cod_zona => $z) {
        if (in_array($state_raw, $z['states'], true)) {
            return [
                'es_rm'  => false,
                'costo'  => $z['precios'][$talla],
                'titulo' => sprintf('Despacho Pre-Pagado %s (Talla %s · %s)', $z['nombre'], $talla, $z['plazo']),
            ];
        }
    }

    // Fallback por defecto (Zona Centro-Sur según Talla)
    $z_def = $macrozonas['ZONA_CENTRO'];
    return [
        'es_rm'  => false,
        'costo'  => $z_def['precios'][$talla],
        'titulo' => sprintf('Despacho a Domicilio Chile (Talla %s · %s)', $talla, $z_def['plazo']),
    ];
}

/**
 * 5. Hook principal de WooCommerce: sobrescribe en vivo el costo y título de `flat_rate`
 *    según la Talla (XS..XL) de los repuestos del carrito y el Anillo RM / Macrozona de Regiones.
 */
add_filter('woocommerce_package_rates', function ($rates, $package) {
    if (empty($rates) || !is_array($rates)) {
        return $rates;
    }

    $cotizacion = frp_cotizar_despacho_paquete($package);

    foreach ($rates as $rate_id => $rate) {
        if ($rate->method_id === 'flat_rate') {
            $rates[$rate_id]->cost  = $cotizacion['costo'];
            $rates[$rate_id]->label = $cotizacion['titulo'];
            // Si hubiese impuestos separados sobre envío, dejarlos en 0 porque nuestras tarifas ya son IVA incluido
            if (!empty($rates[$rate_id]->taxes) && is_array($rates[$rate_id]->taxes)) {
                foreach ($rates[$rate_id]->taxes as $tax_key => $tax_val) {
                    $rates[$rate_id]->taxes[$tax_key] = 0;
                }
            }
        } elseif ($rate->method_id === 'local_pickup') {
            $rates[$rate_id]->cost  = 0;
            $rates[$rate_id]->label = 'Retiro Gratis en Sucursal (Enrique Olivares 224, La Florida, Santiago — Previa Coordinación)';
        }
    }

    return $rates;
}, 20, 2);

/**
 * 6. En el Checkout de WooCommerce, hacer que el campo Ciudad / Comuna dispare `update_checkout`
 *    al cambiar para que el precio por Anillo o Comuna se recalcule instantáneamente.
 */
add_filter('woocommerce_default_address_fields', function ($fields) {
    if (isset($fields['city'])) {
        $fields['city']['label'] = 'Comuna / Ciudad';
        $fields['city']['placeholder'] = 'Ej: La Florida, Maipú, Limache, Concepción...';
        if (!isset($fields['city']['class']) || !is_array($fields['city']['class'])) {
            $fields['city']['class'] = [];
        }
        $fields['city']['class'][] = 'update_totals_on_change';
    }
    return $fields;
}, 20, 1);

add_action('wp_footer', function () {
    if (!function_exists('is_checkout') || !is_checkout()) {
        return;
    }
    ?>
    <script>
    jQuery(function($) {
        var timerFrpCity = null;
        $(document.body).on('change input', '#billing_city, #shipping_city, #billing_state, #shipping_state', function() {
            clearTimeout(timerFrpCity);
            timerFrpCity = setTimeout(function() {
                $(document.body).trigger('update_checkout');
            }, 450);
        });
    });
    </script>
    <?php
}, 99);
