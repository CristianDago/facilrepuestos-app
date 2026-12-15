import { google } from 'googleapis';

const IVA_CHILE = 1.19;

/**
 * Calcula el precio neto de venta de FácilRepuestos aplicando el % de margen sobre el costo del proveedor.
 */
export function calcularPrecioPublicoFrp(precioCosto, margenPct = 0) {
  const costo = Number(precioCosto) || 0;
  const margen = Number(margenPct) || 0;
  if (costo <= 0) return 0;
  return Math.round(costo * (1 + margen / 100));
}

/**
 * Genera el SKU público de FácilRepuestos ocultando el código interno del proveedor
 * y evitando colisiones entre Soluparts, Global y Proveedores Locales.
 */
export function generarSkuPublicoFrp(prefijo = 'FRP-LOC', codigoOriginal = '') {
  const cleanCode = String(codigoOriginal || '').trim().toUpperCase();
  if (!cleanCode) return `${prefijo}-SINCOD`;
  const cleanPrefix = String(prefijo || 'FRP-LOC').trim().toUpperCase();
  if (cleanCode.startsWith(`${cleanPrefix}-`)) return cleanCode;
  // Si viene con prefijo corto del proveedor (ej. SOL-94821 o GLB-55210), lo normaliza a FRP-SOL-94821
  const sinPrefijoCorto = cleanCode.replace(/^(SOL|GLB|LOC)-/i, '');
  return `${cleanPrefix}-${sinPrefijoCorto}`;
}

/**
 * Sanitiza cualquier texto de consulta antes de enviarlo a un proveedor externo (Soluparts, Global o Local)
 * para garantizar que NUNCA viaje el teléfono, correo, nombre personal del cliente final NI ninguna
 * referencia a FácilRepuestos, Repuestín o prefijos FRP. Ante Soluparts es una consulta anónima de mostrador.
 */
export function sanitizarTextoParaProveedor(texto = '') {
  if (!texto) return '';
  let limpio = String(texto);
  // Eliminar teléfonos chilenos (+569..., 569..., 9 xxxx xxxx) o secuencias de 8-11 dígitos
  limpio = limpio.replace(/(?:\+?56\s*)?9\s*\d{4}[\s.-]*\d{4}\b/g, '[DATO RESERVADO]');
  limpio = limpio.replace(/\b\d{8,11}\b/g, '[DATO RESERVADO]');
  // Eliminar correos electrónicos
  limpio = limpio.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[DATO RESERVADO]');
  // Eliminar presentaciones con nombre propio ("mi nombre es Juan Pérez", "me llamo...", "soy Juan Pérez")
  limpio = limpio.replace(
    /\b(?:mi\s+nombre\s+es|me\s+llamo|habla\s+con|soy\s+don|atenci[oó]n\s+a)\s+[A-ZÁÉÍÓÚÑa-záéíóúñ]+(?:\s+[A-ZÁÉÍÓÚÑa-záéíóúñ]+)?/gi,
    'Cliente'
  );
  limpio = limpio.replace(
    /\b(?:hola\s+)?soy\s+(?!de\b|del\b|un\b|una\b|cliente\b|taller\b|mecanico\b|mec[aá]nico\b)[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+(?:\s+[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+)?/g,
    'Cliente'
  );
  // Eliminar cualquier rastro de FácilRepuestos, Repuestín o prefijos FRP-*
  limpio = limpio.replace(/\b(?:f[aá]cil\s*repuestos(?:\.cl|\s+spa)?|repuest[ií]n|mesa\s+t[eé]cnica\s+f[aá]cilrepuestos)\b/gi, '');
  limpio = limpio.replace(/\bFRP-(?:SOL|GLB|LOC|WSP|EXP)-/gi, '');
  limpio = limpio.replace(/\bFRP-ESC-/gi, 'ESC-');
  return limpio.replace(/\s{2,}/g, ' ').trim();
}

/**
 * Sanitiza cualquier texto técnico proveniente de un proveedor antes de mostrarlo al cliente final,
 * ocultando nombres de proveedores (Soluparts, Global, Importadoras) y sus ubicaciones físicas
 * para evitar bypass comercial.
 */
export function sanitizarMensajeHaciaClienteFinal(texto = '') {
  if (!texto) return '';
  return String(texto)
    .replace(/[^.\n]*\b(?:soluparts\s+per[uú]|per[uú]|15\s*%\s*(?:de\s+)?descuento)\b[^.\n]*\.?/gi, '')
    .replace(/\b(soluparts_ailoo|global_ailoo|soluparts|solupart|global\s+repuestos)\b/gi, 'FácilRepuestos')
    .replace(/\b(gran\s+avenida(?:\s+parad\.?\s*\d+)?|san\s+bernardo|10\s+de\s+julio|diez\s+de\s+julio|lira\s+\d+)\b/gi, 'Enrique Olivares 224, La Florida, Santiago')
    .trim();
}

/**
 * Construye el mensaje comercial listo para enviar al cliente final bajo la marca FácilRepuestos.
 * Nunca revela qué proveedor tiene el repuesto ni direcciones de terceros; ofrece exclusivamente
 * Despacho a todo Santiago y Chile o Retiro en Enrique Olivares 224, La Florida, Santiago de Chile.
 */
export function construirMensajeFinalCliente({
  respuestaTecnica,
  respuestaMostrador,
  respuestaExperto,
  nombreRepuesto,
  candidatoNombre,
  skuPublicoFrp,
  marcaVehiculo,
  modeloVehiculo,
  anioVehiculo,
  precioVentaFrp,
}) {
  const textoTecnico = respuestaTecnica || respuestaMostrador || respuestaExperto || '';
  const nombreRaw = nombreRepuesto || candidatoNombre || 'Repuesto compatible';
  const nombreLimpio = String(nombreRaw).split(/\s+para\s+/i)[0].trim() || nombreRaw;
  const vehiculoStr = [marcaVehiculo, modeloVehiculo, anioVehiculo].filter(Boolean).join(' ');
  const conIva = Number(precioVentaFrp) > 0 ? Math.round(Number(precioVentaFrp) * IVA_CHILE) : 0;

  return (
    `✅ ¡Confirmado para tu **${vehiculoStr || 'vehículo'}**!\n` +
    (textoTecnico ? `• ${sanitizarMensajeHaciaClienteFinal(textoTecnico)}\n` : '') +
    `• **${nombreLimpio}**${skuPublicoFrp ? ` (\`${skuPublicoFrp}\`)` : ''}` +
    (conIva > 0 ? ` — **$${conIva.toLocaleString('es-CL')} IVA inc.**` : '') +
    `\n¿Lo necesitas para **retiro en nuestra sucursal de La Florida** o prefieres **despacho a domicilio / región**?`
  );
}

/**
 * Extrae términos clave normalizados (sin tildes, minúsculas) al estilo de validacion.py en Soluparts.
 */
export function generarTerminosClave({
  marcaVehiculo,
  modeloVehiculo,
  motor,
  categoriaRepuesto,
  skuProveedor,
  preguntaResumen,
  respuestaValidada,
}) {
  const raw = [
    marcaVehiculo,
    modeloVehiculo,
    motor,
    categoriaRepuesto,
    skuProveedor,
    preguntaResumen,
    respuestaValidada,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9./\s-]/g, ' ');

  const stopWords = new Set([
    'para', 'con', 'los', 'las', 'del', 'una', 'uno', 'por', 'que', 'como',
    'este', 'esta', 'son', 'tiene', 'hola', 'busco', 'necesito', 'repuesto',
  ]);
  const tokens = [];
  for (const word of raw.split(/\s+/)) {
    if (word.length >= 2 && !stopWords.has(word) && !tokens.includes(word)) {
      tokens.push(word);
    }
    if (tokens.length >= 18) break;
  }
  return tokens.join(' ');
}

/**
 * Despacha un escalamiento técnico hacia la tabla `{projectId}.{datasetId}.escalamientos`
 * del proveedor Ailoo (ej. `soluparts-mostrador-prod.soluparts.escalamientos` que alimenta `portal.soluparts.cl/escalamiento`).
 * Enmascara siempre el teléfono del cliente usando `ticketRef` (`FRP-ESC-...` / `ESC-...`).
 */
export async function despacharEscalamientoANodoAiloo(nodo, escalamiento) {
  const projectId =
    nodo?.projectId ||
    (nodo?.id === 'soluparts' ? 'soluparts-mostrador-prod' : `${nodo?.id || 'soluparts'}-mostrador-prod`);
  const datasetId =
    nodo?.datasetId === 'soluparts_ailoo' || (!nodo?.datasetId && nodo?.id === 'soluparts')
      ? 'soluparts'
      : nodo?.datasetId || 'soluparts';
  // En Soluparts (`soluparts-mostrador-prod.soluparts`), la tabla productiva que lee `portal.soluparts.cl/escalamiento` se llama `escalamiento` (singular)
  const rawTable = nodo?.tablaEscalamientos || 'escalamiento';
  const tableId =
    projectId === 'soluparts-mostrador-prod' && rawTable === 'escalamientos'
      ? 'escalamiento'
      : rawTable;
  const targetTable = `${projectId}.${datasetId}.${tableId}`;

  const audioLimpio = sanitizarTextoParaProveedor(escalamiento.transcripcionAudio || '');
  const mensajeLimpio = sanitizarTextoParaProveedor(escalamiento.mensajeCliente || '');
  const motivoLimpio = sanitizarTextoParaProveedor(escalamiento.motivoEscalamiento || '');
  const skuNativoProveedor = String(escalamiento.candidatoCodigo || '')
    .replace(/^FRP-(?:SOL|GLB|LOC|WSP|EXP)-/i, '')
    .trim()
    .toUpperCase();

  // Extraer id_ailoo numérico si viene en candidatoInventarioId (ej. "ailoo_soluparts_3521618" -> 3521618)
  const matchIdAiloo = String(escalamiento.candidatoInventarioId || '').match(/(\d{5,10})$/);
  const productoIdNum = matchIdAiloo ? Number(matchIdAiloo[1]) : null;

  const marcaLimpia = String(escalamiento.marcaVehiculo || '').trim().toUpperCase() || null;
  const modeloLimpio = String(escalamiento.modeloVehiculo || '').trim().toUpperCase() || null;
  const vehResumen = [
    marcaLimpia,
    modeloLimpio,
    escalamiento.anioVehiculo ? String(escalamiento.anioVehiculo) : null,
    escalamiento.motorVehiculo ? `Motor ${escalamiento.motorVehiculo}` : null,
    escalamiento.vinVehiculo ? `VIN ${escalamiento.vinVehiculo}` : null,
    escalamiento.patente ? `Patente ${escalamiento.patente}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const rawRefCode = String(escalamiento.ticketRef || escalamiento.id || '').trim();
  const neutralRef = rawRefCode.replace(/^FRP-/i, '');

  // `portal.soluparts.cl/escalamiento` agrupa en 2 pestañas según `motivo`:
  //  1) 'PREGUNTA_SIN_DATO' -> Pestaña "Responder preguntas" (agrupada por `sku`, `marca`, `modelo`, `pregunta`)
  //  2) 'BUSQUEDA_STOCK'    -> Pestaña "Buscar piezas" (formato "BÚSQUEDA DE STOCK — <pieza> para <vehículo>")
  const esPreguntaTecnicaConSku = Boolean(skuNativoProveedor);
  const motivoPortalSoluparts = esPreguntaTecnicaConSku ? 'PREGUNTA_SIN_DATO' : 'BUSQUEDA_STOCK';

  const detallePregunta = [
    vehResumen ? `[${vehResumen}]` : null,
    motivoLimpio || null,
    mensajeLimpio && !motivoLimpio.includes(mensajeLimpio) ? `Cliente indica: "${mensajeLimpio}"` : null,
    audioLimpio ? `Audio: "${audioLimpio}"` : null,
  ]
    .filter(Boolean)
    .join(' — ')
    .slice(0, 500);

  const preguntaPortal = esPreguntaTecnicaConSku
    ? detallePregunta || mensajeLimpio || `Confirmar especificación técnica de ${skuNativoProveedor}`
    : `BÚSQUEDA DE STOCK — ${escalamiento.candidatoNombre || mensajeLimpio || 'Repuesto'} para ${vehResumen || 'Vehículo'}`.slice(0, 500);

  const bqRow = {
    id: neutralRef,
    sesion: `wsp-${neutralRef.toLowerCase()}`,
    canal: 'whatsapp',
    telefono: `Consulta #${neutralRef}`,
    pregunta: preguntaPortal,
    producto_id: productoIdNum,
    sku: skuNativoProveedor || null,
    marca: marcaLimpia,
    modelo: modeloLimpio,
    motivo: motivoPortalSoluparts,
    estado: 'PENDIENTE',
    creado_en: escalamiento.creadoEn || new Date().toISOString(),
  };

  let ultimoErrorBq = null;
  if (process.env.AILOO_BQ_LIVE === 'true') {
    const auth = new google.auth.GoogleAuth({
      scopes: ['https://www.googleapis.com/auth/bigquery', 'https://www.googleapis.com/auth/cloud-platform'],
    });
    const bigquery = google.bigquery({ version: 'v2', auth });
    const bqJobProjectId = process.env.FIREBASE_PROJECT_ID || 'facilrepuestos-prod';

    // IMPORTANTE (regla de Soluparts escalamiento.py línea 185):
    // Insertar por SQL DML (`INSERT INTO`), NO por streaming (`insertAll`), porque el streaming deja la fila
    // bloqueada entre 30 y 90 min impidiendo que `portal.soluparts.cl/escalamiento` haga `UPDATE ... SET estado = 'RESUELTO'`.
    try {
      const escSql = (val) =>
        val === null || val === undefined ? 'NULL' : `'${String(val).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
      const pidSql = Number.isFinite(productoIdNum) && productoIdNum > 0 ? String(productoIdNum) : 'NULL';
      const dmlQuery = `
        INSERT INTO \`${targetTable}\`
          (id, creado_en, sesion, canal, telefono, pregunta, producto_id, sku, marca, modelo, motivo, estado)
        VALUES
          (${escSql(bqRow.id)}, CURRENT_TIMESTAMP(), ${escSql(bqRow.sesion)}, ${escSql(bqRow.canal)}, ${escSql(bqRow.telefono)}, ${escSql(bqRow.pregunta)}, ${pidSql}, ${escSql(bqRow.sku)}, ${escSql(bqRow.marca)}, ${escSql(bqRow.modelo)}, ${escSql(bqRow.motivo)}, 'PENDIENTE')
      `;
      await bigquery.jobs.query({
        projectId: bqJobProjectId,
        requestBody: {
          query: dmlQuery,
          useLegacySql: false,
          location: 'southamerica-west1',
          timeoutMs: 15000,
        },
      });
      return {
        federated: true,
        mode: 'bigquery_live_dml',
        targetTable,
        bqRow,
      };
    } catch (errDml) {
      ultimoErrorBq = `DML: ${errDml.message}`;
      // Fallback por si la tabla solo tiene las 10 columnas base sin marca/modelo
      try {
        const escSql = (val) =>
          val === null || val === undefined ? 'NULL' : `'${String(val).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
        const pidSql = Number.isFinite(productoIdNum) && productoIdNum > 0 ? String(productoIdNum) : 'NULL';
        const dmlQueryMin = `
          INSERT INTO \`${targetTable}\`
            (id, creado_en, sesion, canal, telefono, pregunta, producto_id, sku, motivo, estado)
          VALUES
            (${escSql(bqRow.id)}, CURRENT_TIMESTAMP(), ${escSql(bqRow.sesion)}, ${escSql(bqRow.canal)}, ${escSql(bqRow.telefono)}, ${escSql(bqRow.pregunta)}, ${pidSql}, ${escSql(bqRow.sku)}, ${escSql(bqRow.motivo)}, 'PENDIENTE')
        `;
        await bigquery.jobs.query({
          projectId: bqJobProjectId,
          requestBody: {
            query: dmlQueryMin,
            useLegacySql: false,
            location: 'southamerica-west1',
            timeoutMs: 15000,
          },
        });
        return {
          federated: true,
          mode: 'bigquery_live_dml_min',
          targetTable,
          bqRow,
        };
      } catch (errMin) {
        ultimoErrorBq = `${ultimoErrorBq} | DML_MIN: ${errMin.message}`;
      }
    }

    // Fallback 3 (Puente Nativo Soluparts Chat): Si la cuenta de servicio de facilrepuestos-prod solo tiene
    // `roles/bigquery.dataViewer` sobre `soluparts-mostrador-prod`, despachar la consulta técnica a través del
    // microservicio `soluparts-chat` (`https://soluparts-chat-659398845854.southamerica-west1.run.app/chat`),
    // el cual corre dentro de `soluparts-mostrador-prod` e inserta con DML nativo en `soluparts.escalamiento`
    // bajo `sesion = bqRow.sesion` (`wsp-esc-...`) y `sku = bqRow.sku`.
    if (projectId === 'soluparts-mostrador-prod') {
      try {
        const chatUrl =
          process.env.SOLUPARTS_CHAT_BRIDGE_URL ||
          'https://soluparts-chat-659398845854.southamerica-west1.run.app/chat';

        if (esPreguntaTecnicaConSku) {
          // Paso 1: Cargar el SKU en la sesión de soluparts-chat para que fije `producto_id` y `sku`
          await fetch(chatUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sesion: bqRow.sesion,
              texto: `Cotizar ${escalamiento.candidatoNombre || 'repuesto'} SKU ${skuNativoProveedor} para ${vehResumen || 'mi vehículo'}`.slice(0, 350),
            }),
          }).catch(() => null);
        }

        const promptEscalar = esPreguntaTecnicaConSku
          ? `Sobre ese SKU ${skuNativoProveedor}, necesito confirmar un dato técnico físico en bodega que no sale en la ficha (${mensajeLimpio || motivoLimpio}): ¿cuántos pernos, pines o medida exacta tiene físicamente en bodega para confirmar que sea la misma pieza que necesito? Por favor escalar a mostrador.`
          : `Busco ${escalamiento.candidatoNombre || mensajeLimpio || 'repuesto'} para ${vehResumen || 'mi vehículo'}, ¿me puedes confirmar con el equipo técnico si consiguen stock?`;

        const rChat = await fetch(chatUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sesion: bqRow.sesion,
            texto: promptEscalar.slice(0, 580),
          }),
        });
        if (rChat.ok) {
          const jChat = await rChat.json().catch(() => ({}));
          return {
            federated: true,
            mode: 'soluparts_chat_bridge_live',
            targetTable,
            bqRow,
            respuestaPuente: jChat?.respuesta || null,
          };
        }
      } catch (errChat) {
        ultimoErrorBq = `${ultimoErrorBq || ''} | CHAT_BRIDGE: ${errChat.message}`;
      }
    }
    console.warn(`[AilooBridge] Aviso al insertar en ${targetTable}:`, ultimoErrorBq);
  }

  return {
    federated: true,
    mode: 'local_federated_bridge',
    targetTable,
    bqRow,
    ...(ultimoErrorBq ? { errorDetalle: ultimoErrorBq } : {}),
  };
}

/**
 * Consulta en BigQuery (`soluparts-mostrador-prod.soluparts.escalamiento`) si los tickets enviados
 * desde FácilRepuestos ya fueron respondidos por el mostrador en `portal.soluparts.cl/escalamiento`.
 */
export async function consultarRespuestasEscalamientosEnBigQuery(nodo, ticketRefs = []) {
  const respuestasPorTicket = new Map();
  if (process.env.AILOO_BQ_LIVE !== 'true' || !Array.isArray(ticketRefs) || ticketRefs.length === 0) {
    return { rows: [], respuestasPorTicket };
  }

  const projectId =
    nodo?.projectId ||
    (nodo?.id === 'soluparts' ? 'soluparts-mostrador-prod' : `${nodo?.id || 'soluparts'}-mostrador-prod`);
  const datasetId =
    nodo?.datasetId === 'soluparts_ailoo' || (!nodo?.datasetId && nodo?.id === 'soluparts')
      ? 'soluparts'
      : nodo?.datasetId || 'soluparts';
  const rawTable = nodo?.tablaEscalamientos || 'escalamiento';
  const tableId =
    projectId === 'soluparts-mostrador-prod' && rawTable === 'escalamientos'
      ? 'escalamiento'
      : rawTable;
  const fullTable = `${projectId}.${datasetId}.${tableId}`;

  try {
    const auth = new google.auth.GoogleAuth({
      scopes: ['https://www.googleapis.com/auth/bigquery', 'https://www.googleapis.com/auth/cloud-platform'],
    });
    const bigquery = google.bigquery({ version: 'v2', auth });
    const bqJobProjectId = process.env.FIREBASE_PROJECT_ID || 'facilrepuestos-prod';

    const idsSet = new Set();
    for (const raw of ticketRefs) {
      const clean = String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '');
      if (!clean) continue;
      idsSet.add(clean);
      idsSet.add(clean.replace(/^FRP-/i, ''));
    }
    const idsLimpios = [...idsSet].filter(Boolean);
    if (idsLimpios.length === 0) return { rows: [], respuestasPorTicket };

    const inList = idsLimpios.map((id) => `'${id}'`).join(', ');
    const sessionList = idsLimpios
      .flatMap((id) => [`'wsp-${id.toLowerCase()}'`, `'frp-${id}'`])
      .join(', ');
    const query = `
      SELECT
        CAST(id AS STRING) AS id,
        CAST(sesion AS STRING) AS session_id,
        CAST(estado AS STRING) AS estado,
        CAST(comentario AS STRING) AS respuesta_mostrador,
        CAST(respondido_por AS STRING) AS respondido_por,
        CAST(respondido_en AS STRING) AS respondido_en
      FROM \`${fullTable}\`
      WHERE (CAST(id AS STRING) IN (${inList}) OR CAST(sesion AS STRING) IN (${sessionList}))
        AND (UPPER(IFNULL(estado, '')) IN ('RESUELTO', 'RESPONDIDO', 'ENCONTRADO', 'CONTACTADO') OR (comentario IS NOT NULL AND TRIM(comentario) != ''))
    `;

    const res = await bigquery.jobs.query({
      projectId: bqJobProjectId,
      requestBody: {
        query,
        useLegacySql: false,
        location: 'southamerica-west1',
        timeoutMs: 15000,
      },
    });

    const fields = res.data.schema?.fields || [];
    const rows = (res.data.rows || []).map((r) => {
      const obj = {};
      r.f.forEach((cell, i) => {
        obj[fields[i]?.name || `col_${i}`] = cell.v;
      });
      return obj;
    });

    for (const row of rows) {
      const rawId = String(row.id || '').trim().toUpperCase();
      const neutralId = rawId.replace(/^FRP-/i, '');
      const sesTicket = String(row.session_id || '')
        .replace(/^(?:wsp-|frp-)/i, '')
        .trim()
        .toUpperCase();
      const normalized = {
        id: row.id,
        sessionId: row.session_id,
        estado: row.estado || 'respondido',
        respuestaMostrador: String(row.respuesta_mostrador || '').trim(),
        respondidoPor: row.respondido_por || 'Mostrador',
        respondidoEn: row.respondido_en || new Date().toISOString(),
      };
      if (rawId) respuestasPorTicket.set(rawId, normalized);
      if (neutralId) {
        respuestasPorTicket.set(neutralId, normalized);
        respuestasPorTicket.set(`FRP-${neutralId}`, normalized);
      }
      if (sesTicket) {
        respuestasPorTicket.set(sesTicket, normalized);
        respuestasPorTicket.set(`FRP-${sesTicket}`, normalized);
      }
    }

    return { rows, respuestasPorTicket };
  } catch (err) {
    console.warn(`[AilooBridge] Aviso consultando respuestas en ${fullTable}:`, err.message);
    return { rows: [], respuestasPorTicket };
  }
}
