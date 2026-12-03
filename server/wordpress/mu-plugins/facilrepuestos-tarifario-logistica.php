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
            $rates[$rate_id]->label = 'Retiro Gratis en Sucursal (Enrique Olivares 224, La Florida — SOLO PREVIA COORDINACIÓN: no se entregan productos sin coordinar antes)';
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

/**
 * ============================================================================
 * 7. BANNER GLOBAL EN TODAS LAS SECCIONES + AVISOS ANTES DE COMPRAR
 *    (Coordinación previa obligatoria en Enrique Olivares 224 por variedad de bodegas)
 * ============================================================================
 */
function frp_html_banner_global_coordinacion() {
    ob_start();
    ?>
    <div id="frp-global-coordinacion-banner" class="frp-coord-top-banner" role="region" aria-label="Aviso importante sobre retiros y compras">
        <div class="frp-coord-top-inner">
            <span class="frp-coord-badge">⚠️ IMPORTANTE</span>
            <p class="frp-coord-top-text">
                <strong>Todos los retiros y compras son posteriores a la coordinación:</strong>
                En <strong>Enrique Olivares 224 (La Florida)</strong> <u>NO se entregan productos sin antes coordinar</u>, debido a la gran variedad de bodegas con las que trabajamos.
            </p>
        </div>
    </div>
    <?php
    return ob_get_clean();
}

function frp_html_aviso_antes_de_comprar($contexto = 'producto') {
    $titulo = 'Aviso importante antes de comprar o retirar';
    if ($contexto === 'checkout') {
        $titulo = 'Importante antes de confirmar tu compra';
    } elseif ($contexto === 'carrito') {
        $titulo = 'Importante antes de pasar al pago';
    }

    ob_start();
    ?>
    <div class="frp-coord-precompra-box frp-coord-ctx-<?php echo esc_attr($contexto); ?>" role="note">
        <div class="frp-coord-precompra-header">
            <span class="frp-coord-precompra-icon">📦</span>
            <strong><?php echo esc_html($titulo); ?>: Coordinación Previa Obligatoria</strong>
        </div>
        <div class="frp-coord-precompra-body">
            Todos los retiros y compras son <strong>posteriores a la coordinación</strong>. En nuestra sucursal de <strong>Enrique Olivares 224 (La Florida) NO se entregan productos sin antes coordinar</strong>, por la gran variedad de bodegas con las que trabajamos. Una vez realizada tu compra, coordinaremos el traslado de tu repuesto y te avisaremos apenas esté listo para retiro o despacho.
        </div>
    </div>
    <?php
    return ob_get_clean();
}

// 7.1 Estilos CSS para el banner superior global y las tarjetas pre-compra
add_action('wp_head', function () {
    if (is_admin()) {
        return;
    }
    ?>
    <style id="frp-coordinacion-bodegas-styles">
        .frp-coord-top-banner {
            background: linear-gradient(90deg, #111827 0%, #1f2937 50%, #111827 100%);
            border-bottom: 3px solid #e94216;
            color: #ffffff;
            padding: 10px 16px;
            font-family: 'Poppins', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            font-size: 13.5px;
            line-height: 1.45;
            position: relative;
            z-index: 9999;
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.22);
        }
        .frp-coord-top-inner {
            max-width: 1240px;
            margin: 0 auto;
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 12px;
            text-align: center;
            flex-wrap: wrap;
        }
        .frp-coord-badge {
            background-color: #e94216;
            color: #ffffff;
            font-family: 'Montserrat', sans-serif;
            font-weight: 700;
            font-size: 11.5px;
            letter-spacing: 0.5px;
            padding: 4px 10px;
            border-radius: 999px;
            white-space: nowrap;
            text-transform: uppercase;
            box-shadow: 0 1px 4px rgba(233, 66, 22, 0.45);
        }
        .frp-coord-top-text {
            margin: 0 !important;
            color: #f9fafb !important;
            font-size: 13.5px;
            line-height: 1.45;
        }
        .frp-coord-top-text strong {
            color: #fde047;
            font-weight: 700;
        }
        .frp-coord-top-text u {
            text-decoration-color: #e94216;
            text-underline-offset: 3px;
            font-weight: 700;
            color: #ffffff;
        }
        .frp-coord-precompra-box {
            display: block !important;
            flex-direction: column !important;
            width: 100% !important;
            box-sizing: border-box !important;
            background: #fffbeb;
            border: 1.5px solid #f59e0b;
            border-left: 6px solid #e94216;
            border-radius: 8px;
            padding: 14px 16px;
            margin: 14px 0 18px 0;
            font-family: 'Poppins', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            color: #1f2937;
            box-shadow: 0 2px 6px rgba(233, 66, 22, 0.08);
            text-align: left;
        }
        /* Impedir que el cuadro pre-compra aparezca dentro de tarjetas de carruseles, grillas o sliders */
        ul.products li.product .frp-coord-precompra-box,
        .swiper-slide .frp-coord-precompra-box,
        .slick-slide .frp-coord-precompra-box,
        .owl-item .frp-coord-precompra-box,
        .e-loop-item .frp-coord-precompra-box,
        .related.products .frp-coord-precompra-box,
        .upsells.products .frp-coord-precompra-box,
        .cross-sells .frp-coord-precompra-box {
            display: none !important;
        }
        .frp-coord-precompra-header {
            display: flex !important;
            flex-direction: row !important;
            align-items: center !important;
            width: 100% !important;
            box-sizing: border-box !important;
            gap: 8px;
            font-family: 'Montserrat', sans-serif;
            font-size: 14.5px;
            font-weight: 700;
            color: #9a3412;
            margin-bottom: 6px;
            line-height: 1.3;
        }
        .frp-coord-precompra-icon {
            font-size: 18px;
            line-height: 1;
            flex-shrink: 0;
        }
        .frp-coord-precompra-body {
            display: block !important;
            width: 100% !important;
            box-sizing: border-box !important;
            font-size: 13px;
            line-height: 1.55;
            color: #374151;
        }
        .frp-coord-precompra-body strong {
            color: #111827;
            font-weight: 600;
        }
        @media (max-width: 768px) {
            .frp-coord-top-banner {
                padding: 9px 12px;
                font-size: 12px;
            }
            .frp-coord-top-text {
                font-size: 12px;
            }
            .frp-coord-precompra-box {
                padding: 12px 13px;
            }
            .frp-coord-precompra-header {
                font-size: 13.5px;
            }
            .frp-coord-precompra-body {
                font-size: 12.5px;
            }
        }
    </style>
    <?php
}, 30);

// 7.2 Inyectar el banner global al abrir el <body> en todas las páginas del sitio
global $frp_banner_global_impreso;
$frp_banner_global_impreso = false;

add_action('wp_body_open', function () {
    if (is_admin()) {
        return;
    }
    global $frp_banner_global_impreso;
    $frp_banner_global_impreso = true;
    echo frp_html_banner_global_coordinacion();
}, 5);

// Fallback por si alguna plantilla personalizada o widget de Elementor no llama a wp_body_open() o a algún hook de WooCommerce
add_action('wp_footer', function () {
    if (is_admin()) {
        return;
    }
    $banner_json = wp_json_encode(frp_html_banner_global_coordinacion());
    $aviso_prod_json = wp_json_encode(frp_html_aviso_antes_de_comprar('producto'));
    $aviso_cart_json = wp_json_encode(frp_html_aviso_antes_de_comprar('carrito'));
    $aviso_chk_json  = wp_json_encode(frp_html_aviso_antes_de_comprar('checkout'));
    ?>
    <script>
    (function() {
        function asegurarAvisosCoordinacionFrp() {
            // 1. Asegurar Banner Global en la parte superior de todas las secciones
            if (!document.getElementById('frp-global-coordinacion-banner') && document.body) {
                var wrap = document.createElement('div');
                wrap.innerHTML = <?php echo $banner_json; ?>;
                if (wrap.firstElementChild) {
                    document.body.insertBefore(wrap.firstElementChild, document.body.firstChild);
                }
            }

            // 1.5 Limpiar cualquier cuadro pre-compra que por algún loop o widget haya caído dentro de un carrusel o tarjeta de grilla
            var strayBoxes = document.querySelectorAll('ul.products li.product .frp-coord-precompra-box, .swiper-slide .frp-coord-precompra-box, .slick-slide .frp-coord-precompra-box, .owl-item .frp-coord-precompra-box, .e-loop-item .frp-coord-precompra-box, .related.products .frp-coord-precompra-box, .upsells.products .frp-coord-precompra-box, .cross-sells .frp-coord-precompra-box');
            for (var s = 0; s < strayBoxes.length; s++) {
                if (strayBoxes[s] && strayBoxes[s].parentNode) {
                    strayBoxes[s].parentNode.removeChild(strayBoxes[s]);
                }
            }

            // 2. Asegurar aviso antes del botón "Añadir al carrito" ÚNICAMENTE en la ficha individual de producto
            if (document.body && document.body.classList.contains('single-product')) {
                var formsCart = document.querySelectorAll('.summary form.cart, .elementor-add-to-cart form.cart, div.product > form.cart');
                var mainFormCart = null;
                for (var i = 0; i < formsCart.length; i++) {
                    var fc = formsCart[i];
                    if (!fc.closest('ul.products, .swiper-slide, .slick-slide, .owl-item, .e-loop-item, .related.products, .upsells.products, .cross-sells')) {
                        mainFormCart = fc;
                        break;
                    }
                }
                if (mainFormCart && !document.querySelector('.frp-coord-ctx-producto')) {
                    var divP = document.createElement('div');
                    divP.innerHTML = <?php echo $aviso_prod_json; ?>;
                    if (divP.firstElementChild) {
                        mainFormCart.parentNode.insertBefore(divP.firstElementChild, mainFormCart);
                    }
                }
            }

            // 3. Asegurar aviso en Carrito antes de "Finalizar compra"
            var btnCheckout = document.querySelector('.wc-proceed-to-checkout, .wp-block-woocommerce-proceed-to-checkout-block');
            if (btnCheckout && !document.querySelector('.frp-coord-ctx-carrito-boton') && !document.querySelector('.frp-coord-ctx-carrito')) {
                var divC = document.createElement('div');
                divC.innerHTML = <?php echo $aviso_cart_json; ?>;
                if (divC.firstElementChild) {
                    btnCheckout.insertBefore(divC.firstElementChild, btnCheckout.firstChild);
                }
            }

            // 4. Asegurar aviso en Checkout antes de "Realizar el pedido"
            var formCheckout = document.querySelector('form.checkout, .wp-block-woocommerce-checkout');
            if (formCheckout && !document.querySelector('.frp-coord-ctx-checkout')) {
                var divK = document.createElement('div');
                divK.innerHTML = <?php echo $aviso_chk_json; ?>;
                if (divK.firstElementChild) {
                    formCheckout.parentNode.insertBefore(divK.firstElementChild, formCheckout);
                }
            }
        }

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', asegurarAvisosCoordinacionFrp);
        } else {
            asegurarAvisosCoordinacionFrp();
        }
    })();
    </script>
    <?php
}, 5);

// 7.3 Mensajes ANTES DE COMPRAR en Ficha de Producto, Catálogo, Mini-Carrito, Carrito, Checkout y Post-Compra

// A) En la Ficha Individual de Producto (justo antes del botón "Añadir al carrito")
add_action('woocommerce_before_add_to_cart_form', function () {
    // Evitar que se imprima dentro de carruseles de inicio, productos relacionados o shortcodes de catálogo
    if (!function_exists('is_product') || !is_product()) {
        return;
    }
    if (function_exists('get_queried_object_id') && get_the_ID() !== get_queried_object_id()) {
        return;
    }
    if (function_exists('wc_get_loop_prop') && (wc_get_loop_prop('name') || wc_get_loop_prop('is_shortcode'))) {
        return;
    }
    echo frp_html_aviso_antes_de_comprar('producto');
}, 10);

// B) En la página de Tienda / Categorías / Resultados de Búsqueda de Repuestos
add_action('woocommerce_before_shop_loop', function () {
    // No imprimir arriba de carruseles o shortcodes insertados en la página de inicio (Home)
    if (is_front_page() || is_home()) {
        return;
    }
    if (function_exists('wc_get_loop_prop') && wc_get_loop_prop('is_shortcode')) {
        return;
    }
    echo frp_html_aviso_antes_de_comprar('catalogo');
}, 12);

// C) En el Mini-Carrito desplegable (antes de los botones "Ver carrito / Finalizar compra")
add_action('woocommerce_widget_shopping_cart_before_buttons', function () {
    echo '<div style="background:#fffbeb;border:1px solid #f59e0b;border-left:4px solid #e94216;border-radius:6px;padding:8px 10px;margin:8px 0 10px 0;font-size:11.5px;line-height:1.4;color:#1f2937;"><strong>⚠️ Coordinación previa obligatoria:</strong> Todos los retiros y compras son posteriores a la coordinación. En <strong>Enrique Olivares 224</strong> no se entregan productos sin antes coordinar por la gran variedad de bodegas con las que trabajamos.</div>';
}, 5);

// D) En la página del Carrito (arriba de la tabla y antes del botón Finalizar Compra)
add_action('woocommerce_before_cart', function () {
    echo frp_html_aviso_antes_de_comprar('carrito');
}, 10);

add_action('woocommerce_proceed_to_checkout', function () {
    echo frp_html_aviso_antes_de_comprar('carrito-boton');
}, 5);

// E) En la página de Checkout / Finalizar Compra (arriba del formulario y justo antes del botón Realizar el pedido)
add_action('woocommerce_before_checkout_form', function () {
    echo frp_html_aviso_antes_de_comprar('checkout');
}, 5);

add_action('woocommerce_review_order_before_submit', function () {
    echo frp_html_aviso_antes_de_comprar('checkout-submit');
}, 10);

// F) En la página de Pedido Recibido / Gracias por tu compra
add_action('woocommerce_thankyou', function () {
    echo frp_html_aviso_antes_de_comprar('postcompra');
}, 5);
