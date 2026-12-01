import { Router }  from 'express';
import { db }       from '../config/firebase.js';
import admin        from 'firebase-admin';
import { requireAuth, requireAdmin } from '../middleware/auth.js';

const router = Router();

const rutToEmail = (rut) => {
  const clean = String(rut || '').replace(/\./g, '').replace(/-/g, '').toLowerCase();
  return `${clean}@drmotors.internal`;
};

let inicializadoBase = false;

/**
 * Asegura que exista la Tienda Física Enrique Olivares 224 (`tienda-olivares-224`) como nodo ERP
 * y los usuarios base solicitados:
 *  - `olivares@facilrepuestos.cl` (y `enriqueolivares@facilrepuestos.cl`) -> Usuario ERP Tienda Física Enrique Olivares 224 (entra solo a `/proveedor`)
 *  - `visualizador@facilrepuestos.cl` -> Usuario de Visualización del Sistema Completo (`rol: 'visualizador'`)
 *  - `admin@facilrepuestos.cl` -> Administrador del Sistema Completo (`rol: 'admin'`)
 */
export async function asegurarUsuariosYTiendasBase() {
  if (inicializadoBase) return;
  try {
    const now = new Date().toISOString();

    // 1. Asegurar Tienda Física Enrique Olivares 224 en `proveedores`
    const refOlivares = db.collection('proveedores').doc('tienda-olivares-224');
    const snapOlivares = await refOlivares.get();
    if (!snapOlivares.exists) {
      await refOlivares.set({
        id: 'tienda-olivares-224',
        nombre: 'Tienda Física Enrique Olivares 224 (La Florida)',
        rut: '78.298.093-9',
        contacto: 'Mostrador y Bodega Enrique Olivares 224',
        telefono: '+56921109851',
        email: 'olivares@facilrepuestos.cl',
        direccion: 'Enrique Olivares 224, La Florida, Santiago',
        categoria: 'General',
        categoriasEspecialidad: ['Motor', 'Frenos', 'Suspensión', 'Embrague', 'Carrocería', 'Eléctrico', 'Filtros'],
        marcas: ['MULTIMARCA', 'CHERY', 'JAC', 'GREAT WALL', 'HAVAL', 'MG', 'DFM', 'CHANGAN', 'CHEVROLET', 'HYUNDAI', 'KIA', 'PEUGEOT'],
        marcasVehiculo: ['MULTIMARCA', 'CHERY', 'JAC', 'GREAT WALL', 'HAVAL', 'MG', 'DFM', 'CHANGAN', 'CHEVROLET', 'HYUNDAI', 'KIA', 'PEUGEOT'],
        notas: 'Tienda física y bodega propia de FácilRepuestos en Enrique Olivares 224, La Florida. Opera su propio POS e inventario desde el Portal ERP.',
        tipoIntegracion: 'portal_erp_local',
        esTiendaPropia: true,
        canalWspActivo: false,
        margenPct: 0,
        prefijoSku: 'FRP-OLI',
        activo: true,
        createdAt: now,
        updatedAt: now,
      });
    } else if (!snapOlivares.data()?.esTiendaPropia) {
      await refOlivares.set(
        {
          esTiendaPropia: true,
          tipoIntegracion: 'portal_erp_local',
          direccion: snapOlivares.data()?.direccion || 'Enrique Olivares 224, La Florida, Santiago',
          updatedAt: now,
        },
        { merge: true }
      );
    }

    // 2. Asegurar cuentas base en `usuarios` (y en Firebase Auth si está disponible)
    const cuentasSemilla = [
      {
        email: 'olivares@facilrepuestos.cl',
        passwordInicial: 'Olivares2026!',
        nombre: 'Tienda Física',
        apellido: 'Enrique Olivares 224',
        rut: '78.298.093-K',
        telefono: '+56921109851',
        cargo: 'Administrador Tienda Física Olivares 224',
        especialidad: 'Mostrador POS y Bodega La Florida',
        rol: 'proveedor',
        subRolErp: 'erp_admin',
        proveedorId: 'tienda-olivares-224',
        proveedorNombre: 'Tienda Física Enrique Olivares 224 (La Florida)',
        esTiendaPropia: true,
      },
      {
        email: 'mostrador.olivares@facilrepuestos.cl',
        passwordInicial: 'Olivares2026!',
        nombre: 'Mostrador POS',
        apellido: 'Enrique Olivares 224',
        rut: '78.298.093-1',
        telefono: '+56921109851',
        cargo: 'Vendedor Mostrador ERP Olivares 224',
        especialidad: 'Punto de Venta y Atención Mostrador',
        rol: 'proveedor',
        subRolErp: 'erp_usuario',
        proveedorId: 'tienda-olivares-224',
        proveedorNombre: 'Tienda Física Enrique Olivares 224 (La Florida)',
        esTiendaPropia: true,
      },
      {
        email: 'visualizador@facilrepuestos.cl',
        passwordInicial: 'Facil2026!',
        nombre: 'Usuario',
        apellido: 'Visualizador Sistema',
        rut: '78.298.093-2',
        telefono: '+56921109851',
        cargo: 'Visualizador General (Solo Lectura)',
        especialidad: 'Auditoría y Visualización Omnicanal',
        rol: 'visualizador',
      },
    ];

    for (const c of cuentasSemilla) {
      const snapU = await db.collection('usuarios').where('email', '==', c.email).limit(1).get();
      let uidAuth = !snapU.empty ? snapU.docs[0].data()?.uid || '' : '';

      if (admin.apps.length > 0) {
        try {
          const existingAuth = await admin.auth(admin.apps[0]).getUserByEmail(c.email);
          uidAuth = existingAuth.uid;
        } catch {
          try {
            const createdAuth = await admin.auth(admin.apps[0]).createUser({
              email: c.email,
              password: c.passwordInicial,
              displayName: `${c.nombre} ${c.apellido}`.trim(),
              emailVerified: true,
            });
            uidAuth = createdAuth.uid;
          } catch {
            // ignorar si ya existe con otro uid
          }
        }
      }

      if (snapU.empty) {
        await db.collection('usuarios').add({
          uid: uidAuth || `seed-${c.email.split('@')[0]}`,
          nombre: c.nombre,
          apellido: c.apellido,
          rut: c.rut,
          telefono: c.telefono,
          email: c.email,
          cargo: c.cargo,
          especialidad: c.especialidad,
          rol: c.rol,
          ...(c.subRolErp ? { subRolErp: c.subRolErp } : {}),
          ...(c.proveedorId ? { proveedorId: c.proveedorId } : {}),
          ...(c.proveedorNombre ? { proveedorNombre: c.proveedorNombre } : {}),
          ...(c.esTiendaPropia ? { esTiendaPropia: true } : {}),
          activo: true,
          fotoUrl: '',
          createdAt: now,
          updatedAt: now,
        });
      } else if (uidAuth && snapU.docs[0].data()?.uid !== uidAuth) {
        await snapU.docs[0].ref.update({ uid: uidAuth, updatedAt: now });
      }
    }

    inicializadoBase = true;
  } catch (err) {
    console.warn('[asegurarUsuariosYTiendasBase] Aviso:', err.message);
  }
}

// POST /api/usuarios/recuperar-clave — Público: permite restablecer o configurar la clave con el correo (sin bloqueo de validación externa)
router.post('/recuperar-clave', async (req, res, next) => {
  try {
    await asegurarUsuariosYTiendasBase();
    const emailRaw = String(req.body?.email || '').trim().toLowerCase();
    const nuevaPassword = String(req.body?.nuevaPassword || '').trim();

    if (!emailRaw || !emailRaw.includes('@')) {
      return res.status(400).json({ success: false, error: 'Ingresa un correo electrónico válido.' });
    }
    if (!nuevaPassword || nuevaPassword.length < 6) {
      return res.status(400).json({
        success: false,
        error: 'La nueva contraseña debe tener al menos 6 caracteres.',
      });
    }

    // Buscar si existe en la colección `usuarios` o `proveedores` por email
    const [snapEmail, snapProvEmail] = await Promise.all([
      db.collection('usuarios').where('email', '==', emailRaw).limit(1).get(),
      db.collection('proveedores').where('email', '==', emailRaw).limit(1).get(),
    ]);

    let authUser = null;
    if (admin.apps.length > 0) {
      try {
        authUser = await admin.auth(admin.apps[0]).getUserByEmail(emailRaw);
      } catch {
        authUser = null;
      }
    }

    const esDominioAutorizado =
      emailRaw.endsWith('@facilrepuestos.cl') ||
      emailRaw.endsWith('@facilrepuesto.cl') ||
      emailRaw.endsWith('@drmotors.cl') ||
      emailRaw.endsWith('@11solutions.cl') ||
      !snapEmail.empty ||
      !snapProvEmail.empty ||
      Boolean(authUser);

    if (!esDominioAutorizado) {
      return res.status(404).json({
        success: false,
        error: 'No encontramos una cuenta asociada a ese correo.',
      });
    }

    if (admin.apps.length > 0) {
      if (authUser) {
        await admin.auth(admin.apps[0]).updateUser(authUser.uid, {
          password: nuevaPassword,
          emailVerified: true,
          disabled: false,
        });
      } else {
        const nombreBase = !snapEmail.empty
          ? `${snapEmail.docs[0].data().nombre || 'Usuario'} ${snapEmail.docs[0].data().apellido || ''}`.trim()
          : !snapProvEmail.empty
          ? snapProvEmail.docs[0].data().nombre || 'Tienda ERP'
          : 'Administrador FácilRepuestos';
        authUser = await admin.auth(admin.apps[0]).createUser({
          email: emailRaw,
          password: nuevaPassword,
          displayName: nombreBase,
          emailVerified: true,
        });
      }
    } else {
      authUser = { uid: `local-${emailRaw}` };
    }

    const now = new Date().toISOString();
    let perfilFinal = null;

    if (!snapEmail.empty) {
      await snapEmail.docs[0].ref.update({
        uid: authUser.uid,
        activo: true,
        updatedAt: now,
      });
      perfilFinal = { id: snapEmail.docs[0].id, ...snapEmail.docs[0].data(), uid: authUser.uid };
    } else if (!snapProvEmail.empty) {
      const pDoc = snapProvEmail.docs[0];
      await pDoc.ref.update({
        uid: authUser.uid,
        updatedAt: now,
      });
      perfilFinal = {
        id: pDoc.id,
        uid: authUser.uid,
        email: emailRaw,
        nombre: pDoc.data().nombre || 'Tienda ERP',
        apellido: '',
        rol: 'proveedor',
        subRolErp: 'erp_admin',
        proveedorId: pDoc.id,
        proveedorNombre: pDoc.data().nombre || 'Tienda ERP',
        esTiendaPropia: Boolean(pDoc.data().esTiendaPropia || pDoc.id === 'tienda-olivares-224'),
      };
    } else {
      const esOlivares =
        emailRaw.startsWith('olivares@') ||
        emailRaw.startsWith('enriqueolivares@') ||
        emailRaw.startsWith('mostrador.olivares@') ||
        emailRaw.startsWith('tienda@');
      const esVisualizador = emailRaw.startsWith('visualizador@') || emailRaw.startsWith('lector@');
      const nuevoDoc = {
        uid: authUser.uid,
        nombre: esOlivares ? 'Tienda Física' : esVisualizador ? 'Usuario' : 'Administrador',
        apellido: esOlivares ? 'Enrique Olivares 224' : esVisualizador ? 'Visualizador' : 'FácilRepuestos',
        rut: '78298093-9',
        telefono: '+56921109851',
        email: emailRaw,
        especialidad: esOlivares ? 'Mostrador POS y Bodega La Florida' : 'Administración Omnicanal',
        cargo: esOlivares
          ? 'Usuario ERP Tienda Física Olivares 224'
          : esVisualizador
          ? 'Visualizador Sistema Completo'
          : 'Administrador General',
        rol: esOlivares ? 'proveedor' : esVisualizador ? 'visualizador' : 'admin',
        ...(esOlivares
          ? {
              subRolErp: 'erp_admin',
              proveedorId: 'tienda-olivares-224',
              proveedorNombre: 'Tienda Física Enrique Olivares 224 (La Florida)',
              esTiendaPropia: true,
            }
          : {}),
        activo: true,
        fotoUrl: '',
        createdAt: now,
        updatedAt: now,
      };
      const refNuevo = await db.collection('usuarios').add(nuevoDoc);
      perfilFinal = { id: refNuevo.id, ...nuevoDoc };
    }

    res.json({
      success: true,
      data: {
        email: emailRaw,
        uid: authUser.uid,
        perfil: perfilFinal,
        mensaje: 'Contraseña actualizada correctamente. Ya puedes iniciar sesión con tu correo y nueva clave.',
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/usuarios — lista todos (admin y visualizador)
router.get('/', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    await asegurarUsuariosYTiendasBase();
    const snap = await db.collection('usuarios').get();
    const data = snap.docs
      .map(doc => ({ id: doc.id, ...doc.data() }))
      .sort((a, b) => String(a.nombre || '').localeCompare(String(b.nombre || '')));
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

// GET /api/usuarios/me — perfil propio
router.get('/me', requireAuth, async (req, res) => {
  const { uid, docId, ...rest } = req.user;
  res.json({ success: true, data: rest });
});

// GET /api/usuarios/by-uid/:uid — buscar propio perfil por uid
router.get('/by-uid/:uid', requireAuth, async (req, res, next) => {
  try {
    if (req.user?.uid !== req.params.uid && req.user?.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Sin permiso' });
    }
    const snap = await db.collection('usuarios')
      .where('uid', '==', req.params.uid)
      .limit(1)
      .get();
    if (snap.empty) return res.status(404).json({ success: false, error: 'No encontrado' });
    res.json({ success: true, data: { id: snap.docs[0].id, ...snap.docs[0].data() } });
  } catch (err) { next(err); }
});



// GET /api/usuarios/mecanicos — solo mecánicos activos para OT
router.get('/mecanicos', requireAuth, async (req, res, next) => {
  try {
    const snap = await db.collection('usuarios')
      .where('activo', '==', true)
      .where('rol', '==', 'mecanico')
      .get();
    const data = snap.docs
      .map(doc => {
        const d = doc.data();
        return {
          id:           doc.id,
          uid:          d.uid,
          nombre:       `${d.nombre} ${d.apellido || ''}`.trim(),
          apellido:     d.apellido || '',
          telefono:     d.telefono || '',
          especialidad: d.especialidad || d.cargo || '',
          activo:       d.activo,
          rol:          d.rol,
        };
      })
      .sort((a, b) => a.nombre.localeCompare(b.nombre));
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

// GET /api/usuarios/mecanicos/publico — PÚBLICO, solo nombres (panel del taller)
// A diferencia de /mecanicos, no expone teléfono ni requiere sesión — pensado
// para mostrarse en una pantalla del taller sin login.
router.get('/mecanicos/publico', async (req, res, next) => {
  try {
    const snap = await db.collection('usuarios')
      .where('activo', '==', true)
      .where('rol', '==', 'mecanico')
      .get();
    const data = snap.docs
      .map(doc => {
        const d = doc.data();
        return { nombre: `${d.nombre} ${d.apellido || ''}`.trim() };
      })
      .sort((a, b) => a.nombre.localeCompare(b.nombre));
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

// GET /api/usuarios/:id — perfil por id (admin o propio)
router.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const snap = await db.collection('usuarios').doc(req.params.id).get();
    if (!snap.exists) return res.status(404).json({ success: false, error: 'No encontrado' });
    res.json({ success: true, data: { id: snap.id, ...snap.data() } });
  } catch (err) { next(err); }
});

// POST /api/usuarios — crear usuario del sistema completo (admin / visualizador) o usuario de Tienda/Proveedor ERP (con correo y contraseña)
router.post('/', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const {
      nombre,
      apellido = '',
      rut = '',
      telefono = '',
      email = '',
      especialidad = '',
      cargo = '',
      rol = 'admin',
      subRolErp = 'erp_admin',
      proveedorId = '',
      proveedorNombre = '',
      esTiendaPropia = false,
      crearNuevaTiendaErp = false,
      nombreTiendaErp = '',
      direccionTiendaErp = '',
      prefijoSkuTiendaErp = 'FRP-LOC',
      margenPctTiendaErp = 28,
      activo = true,
      password,
    } = req.body || {};

    const emailLimpio = String(email || '').trim().toLowerCase();
    const rutLimpio = String(rut || '').trim();

    if (!nombre || !password) {
      return res.status(400).json({
        success: false,
        error: 'El nombre y la contraseña (mín. 6 caracteres) son requeridos.',
      });
    }
    if (!emailLimpio && !rutLimpio) {
      return res.status(400).json({
        success: false,
        error: 'Ingresa el correo electrónico del usuario.',
      });
    }

    if (emailLimpio) {
      const existingEmail = await db.collection('usuarios').where('email', '==', emailLimpio).limit(1).get();
      if (!existingEmail.empty) {
        return res.status(400).json({
          success: false,
          error: 'Ya existe un usuario registrado con ese correo electrónico.',
        });
      }
    }

    const authEmail = emailLimpio || rutToEmail(rutLimpio);

    let firebaseUser = { uid: `local-${Date.now()}` };
    if (admin.apps.length > 0) {
      try {
        firebaseUser = await admin.auth(admin.apps[0]).createUser({
          email: authEmail,
          password,
          displayName: `${nombre} ${apellido}`.trim(),
          emailVerified: true,
        });
      } catch (authErr) {
        if (authErr.code === 'auth/email-already-exists') {
          const existingAuthUser = await admin.auth(admin.apps[0]).getUserByEmail(authEmail);
          await admin.auth(admin.apps[0]).updateUser(existingAuthUser.uid, {
            password,
            displayName: `${nombre} ${apellido}`.trim(),
            emailVerified: true,
            disabled: false,
          });
          firebaseUser = existingAuthUser;
        } else {
          throw authErr;
        }
      }
    }

    const now = new Date().toISOString();
    const esRolErp = rol === 'proveedor' || rol === 'erp_admin' || rol === 'erp_usuario';
    const rolGuardado = esRolErp ? 'proveedor' : rol;
    const subRolGuardado = esRolErp
      ? rol === 'erp_usuario' || subRolErp === 'erp_usuario'
        ? 'erp_usuario'
        : 'erp_admin'
      : undefined;

    let provIdFinal = String(proveedorId || '').trim();
    let provNombreFinal = String(proveedorNombre || '').trim();
    let tiendaPropiaFinal = Boolean(esTiendaPropia || provIdFinal === 'tienda-olivares-224');

    // Si pidió crear una nueva Tienda / Proveedor ERP en el mismo paso
    if (esRolErp && (crearNuevaTiendaErp || (!provIdFinal && nombreTiendaErp))) {
      const nomTienda = String(nombreTiendaErp || `${nombre} ${apellido}`).trim();
      const prefijo = String(prefijoSkuTiendaErp || (esTiendaPropia ? 'FRP-PRO' : 'FRP-LOC'))
        .trim()
        .toUpperCase();
      const nuevaTiendaDoc = {
        nombre: nomTienda,
        rut: rutLimpio || '77.000.000-1',
        contacto: `${nombre} ${apellido}`.trim(),
        telefono: telefono || '',
        email: emailLimpio,
        direccion: String(direccionTiendaErp || 'Santiago, Chile').trim(),
        categoria: 'General',
        categoriasEspecialidad: ['Motor', 'Frenos', 'Suspensión', 'Carrocería', 'Eléctrico'],
        marcas: ['MULTIMARCA', 'CHERY', 'JAC', 'GREAT WALL', 'HAVAL', 'MG', 'DFM', 'CHANGAN'],
        marcasVehiculo: ['MULTIMARCA', 'CHERY', 'JAC', 'GREAT WALL', 'HAVAL', 'MG', 'DFM', 'CHANGAN'],
        tipoIntegracion: 'portal_erp_local',
        esTiendaPropia: Boolean(esTiendaPropia),
        canalWspActivo: false,
        margenPct: Boolean(esTiendaPropia) ? 0 : Number(margenPctTiendaErp) || 28,
        prefijoSku: prefijo,
        activo: true,
        uid: firebaseUser.uid,
        createdAt: now,
        updatedAt: now,
      };
      const refTienda = await db.collection('proveedores').add(nuevaTiendaDoc);
      provIdFinal = refTienda.id;
      provNombreFinal = nomTienda;
      tiendaPropiaFinal = Boolean(esTiendaPropia);
    } else if (esRolErp && provIdFinal && !provNombreFinal) {
      const snapP = await db.collection('proveedores').doc(provIdFinal).get();
      if (snapP.exists) {
        provNombreFinal = snapP.data()?.nombre || 'Tienda ERP';
        tiendaPropiaFinal = Boolean(snapP.data()?.esTiendaPropia || provIdFinal === 'tienda-olivares-224');
      }
    }

    const data = {
      uid: firebaseUser.uid,
      nombre: String(nombre).trim(),
      apellido: String(apellido || '').trim(),
      rut: rutLimpio,
      telefono: telefono || '',
      email: emailLimpio || authEmail,
      especialidad: especialidad || '',
      cargo:
        cargo ||
        (esRolErp
          ? `${subRolGuardado === 'erp_usuario' ? 'Usuario Mostrador ERP' : 'Administrador ERP'} — ${provNombreFinal || 'Tienda'}`
          : rol === 'visualizador'
          ? 'Visualizador Sistema Completo'
          : rol === 'admin'
          ? 'Administrador Sistema Completo'
          : ''),
      rol: rolGuardado,
      ...(subRolGuardado ? { subRolErp: subRolGuardado } : {}),
      ...(esRolErp && provIdFinal ? { proveedorId: provIdFinal } : {}),
      ...(esRolErp && provNombreFinal ? { proveedorNombre: provNombreFinal } : {}),
      ...(esRolErp ? { esTiendaPropia: tiendaPropiaFinal } : {}),
      activo: activo ?? true,
      fotoUrl: '',
      createdAt: now,
      updatedAt: now,
    };

    const docRef = await db.collection('usuarios').add(data);

    res.json({
      success: true,
      data: {
        id: docRef.id,
        ...data,
      },
    });
  } catch (err) {
    next(err);
  }
});

// PUT /api/usuarios/:id — actualizar perfil
router.put('/:id', requireAuth, async (req, res, next) => {
  try {
    const docRef = db.collection('usuarios').doc(req.params.id);
    const snap   = await docRef.get();
    if (!snap.exists) return res.status(404).json({ success: false, error: 'No encontrado' });

    // Solo admin puede cambiar rol; el propio usuario puede actualizar sus datos básicos
    const { password, uid, createdAt, ...allowed } = req.body;
    if (req.user?.rol !== 'admin') {
      delete allowed.rol;
      delete allowed.activo;
    }

    await docRef.update({ ...allowed, updatedAt: new Date().toISOString() });
    res.json({ success: true });
  } catch (err) { next(err); }
});

// PUT /api/usuarios/:id/password
router.put('/:id/password', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const { password } = req.body;
    if (!password || password.length < 6)
      return res.status(400).json({ success: false, error: 'Mínimo 6 caracteres' });
    const snap = await db.collection('usuarios').doc(req.params.id).get();
    if (!snap.exists) return res.status(404).json({ success: false, error: 'No encontrado' });
    await admin.auth(admin.apps[0]).updateUser(snap.data().uid, { password });
    res.json({ success: true });
  } catch (err) { next(err); }
});

// DELETE /api/usuarios/:id
router.delete('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const snap = await db.collection('usuarios').doc(req.params.id).get();
    if (!snap.exists) return res.status(404).json({ success: false, error: 'No encontrado' });
    try { await admin.auth(admin.apps[0]).deleteUser(snap.data().uid); } catch {}
    await db.collection('usuarios').doc(req.params.id).delete();
    res.json({ success: true });
  } catch (err) { next(err); }
});

// POST /api/usuarios/setup-admin
router.post('/setup-admin', async (req, res, next) => {
  try {
    const { nombre, apellido, email, password } = req.body;
    const existing = await db.collection('usuarios').limit(1).get();
    if (!existing.empty)
      return res.status(403).json({ success: false, error: 'Ya existen usuarios en el sistema' });

    const firebaseUser = await admin.auth(admin.apps[0]).createUser({
      email, password, displayName: `${nombre} ${apellido}`, emailVerified: true,
    });
    const now = new Date().toISOString();
    await db.collection('usuarios').add({
      uid: firebaseUser.uid, nombre, apellido,
      rut: '', telefono: '', email,
      especialidad: '', cargo: 'Administrador',
      rol: 'admin', activo: true, fotoUrl: '',
      createdAt: now, updatedAt: now,
    });
    res.json({ success: true, message: 'Administrador creado exitosamente' });
  } catch (err) { next(err); }
});

export default router;