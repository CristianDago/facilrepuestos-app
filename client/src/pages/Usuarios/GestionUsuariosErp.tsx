import React, { useEffect, useState } from 'react';
import { useAuth, resolveApiBaseUrl } from '../../contexts/AuthContext';

interface UsuarioSistema {
  id: string;
  uid?: string;
  nombre: string;
  apellido: string;
  email: string;
  rut?: string;
  telefono?: string;
  cargo?: string;
  rol: 'admin' | 'visualizador' | 'proveedor' | 'mecanico' | 'administrativo';
  subRolErp?: 'erp_admin' | 'erp_usuario';
  proveedorId?: string;
  proveedorNombre?: string;
  esTiendaPropia?: boolean;
  activo: boolean;
  createdAt?: string;
}

interface TiendaProveedorErp {
  id: string;
  nombre: string;
  rut?: string;
  email?: string;
  telefono?: string;
  direccion?: string;
  prefijoSku?: string;
  margenPct?: number;
  esTiendaPropia?: boolean;
  tipoIntegracion?: string;
  uid?: string;
}

export default function GestionUsuariosErp() {
  const { user, getToken } = useAuth();
  const esSoloVisualizacion = user?.rol === 'visualizador';

  const [tabActiva, setTabActiva] = useState<'sistema' | 'erp_tiendas'>('sistema');
  const [usuarios, setUsuarios] = useState<UsuarioSistema[]>([]);
  const [tiendasErp, setTiendasErp] = useState<TiendaProveedorErp[]>([]);
  const [loading, setLoading] = useState(true);
  const [busqueda, setBusqueda] = useState('');
  const [mensajeOk, setMensajeOk] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Modal Crear / Editar Usuario
  const [mostrarModalUsuario, setMostrarModalUsuario] = useState(false);
  const [modoModalUsuario, setModoModalUsuario] = useState<'crear' | 'editar'>('crear');
  const [editId, setEditId] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);

  const [formUsuario, setFormUsuario] = useState({
    tipoAmbito: 'sistema' as 'sistema' | 'erp',
    rolSistema: 'admin' as 'admin' | 'visualizador',
    subRolErp: 'erp_admin' as 'erp_admin' | 'erp_usuario',
    modoTiendaErp: 'existente' as 'existente' | 'nueva',
    proveedorId: 'tienda-olivares-224',
    nombreTiendaErp: '',
    direccionTiendaErp: '',
    prefijoSkuTiendaErp: 'FRP-LOC',
    margenPctTiendaErp: 28,
    esTiendaPropia: false,
    nombre: '',
    apellido: '',
    email: '',
    password: '',
    telefono: '',
    rut: '',
    cargo: '',
    activo: true,
  });

  // Modal Cambiar Contraseña
  const [usuarioClaveModal, setUsuarioClaveModal] = useState<UsuarioSistema | null>(null);
  const [nuevaClaveModal, setNuevaClaveModal] = useState('');

  // Modal Crear Nueva Tienda / Proveedor ERP independiente
  const [mostrarModalTienda, setMostrarModalTienda] = useState(false);
  const [formTienda, setFormTienda] = useState({
    nombre: '',
    emailAdmin: '',
    passwordAdmin: '',
    direccion: '',
    telefono: '',
    rut: '',
    prefijoSku: 'FRP-LOC',
    margenPct: 28,
    esTiendaPropia: false,
  });

  const apiBase = resolveApiBaseUrl();

  const buildHeaders = async (): Promise<Record<string, string>> => {
    let token = await getToken();
    if (!token && user && import.meta.env.DEV) {
      const b64 = btoa(
        unescape(
          encodeURIComponent(
            JSON.stringify({
              uid: user.uid,
              email: user.email,
              rol: user.rol,
              nombre: user.nombre,
              apellido: user.apellido,
            })
          )
        )
      );
      token = `dev-token:${b64}`;
    }
    return {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  };

  const cargarTodo = async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const headers = await buildHeaders();
      const [resU, resP] = await Promise.all([
        fetch(`${apiBase}/api/usuarios`, { headers }),
        fetch(`${apiBase}/api/proveedores?incluirTiendasPropias=true`, { headers }),
      ]);
      const dataU = await resU.json().catch(() => null);
      const dataP = await resP.json().catch(() => null);
      if (dataU?.success && Array.isArray(dataU.data)) {
        setUsuarios(dataU.data);
      }
      if (dataP?.success && Array.isArray(dataP.data)) {
        setTiendasErp(dataP.data);
      }
    } catch {
      setErrorMsg('Error al cargar usuarios y tiendas del ERP.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void cargarTodo();
  }, []);

  const abrirCrearUsuarioSistema = (rolInicial: 'admin' | 'visualizador' = 'admin') => {
    setModoModalUsuario('crear');
    setEditId(null);
    setFormUsuario({
      tipoAmbito: 'sistema',
      rolSistema: rolInicial,
      subRolErp: 'erp_admin',
      modoTiendaErp: 'existente',
      proveedorId: 'tienda-olivares-224',
      nombreTiendaErp: '',
      direccionTiendaErp: '',
      prefijoSkuTiendaErp: 'FRP-LOC',
      margenPctTiendaErp: 28,
      esTiendaPropia: false,
      nombre: '',
      apellido: '',
      email: '',
      password: '',
      telefono: '',
      rut: '',
      cargo: rolInicial === 'visualizador' ? 'Visualizador Sistema Completo' : 'Administrador Sistema Completo',
      activo: true,
    });
    setMostrarModalUsuario(true);
  };

  const abrirCrearUsuarioErp = (
    proveedorPreseleccionadoId = 'tienda-olivares-224',
    subRolInicial: 'erp_admin' | 'erp_usuario' = 'erp_admin'
  ) => {
    setModoModalUsuario('crear');
    setEditId(null);
    const tiendaSel = tiendasErp.find((t) => t.id === proveedorPreseleccionadoId);
    setFormUsuario({
      tipoAmbito: 'erp',
      rolSistema: 'admin',
      subRolErp: subRolInicial,
      modoTiendaErp: 'existente',
      proveedorId: proveedorPreseleccionadoId || tiendasErp[0]?.id || 'tienda-olivares-224',
      nombreTiendaErp: '',
      direccionTiendaErp: '',
      prefijoSkuTiendaErp: 'FRP-LOC',
      margenPctTiendaErp: 28,
      esTiendaPropia: Boolean(tiendaSel?.esTiendaPropia || proveedorPreseleccionadoId === 'tienda-olivares-224'),
      nombre: '',
      apellido: '',
      email: '',
      password: '',
      telefono: '',
      rut: '',
      cargo: '',
      activo: true,
    });
    setMostrarModalUsuario(true);
  };

  const abrirEditarUsuario = (u: UsuarioSistema) => {
    const esErp = u.rol === 'proveedor';
    setModoModalUsuario('editar');
    setEditId(u.id);
    setFormUsuario({
      tipoAmbito: esErp ? 'erp' : 'sistema',
      rolSistema: u.rol === 'visualizador' ? 'visualizador' : 'admin',
      subRolErp: u.subRolErp || 'erp_admin',
      modoTiendaErp: 'existente',
      proveedorId: u.proveedorId || 'tienda-olivares-224',
      nombreTiendaErp: '',
      direccionTiendaErp: '',
      prefijoSkuTiendaErp: 'FRP-LOC',
      margenPctTiendaErp: 28,
      esTiendaPropia: Boolean(u.esTiendaPropia || u.proveedorId === 'tienda-olivares-224'),
      nombre: u.nombre || '',
      apellido: u.apellido || '',
      email: u.email || '',
      password: '',
      telefono: u.telefono || '',
      rut: u.rut || '',
      cargo: u.cargo || '',
      activo: u.activo !== false,
    });
    setMostrarModalUsuario(true);
  };

  const handleGuardarUsuario = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setMensajeOk('');

    if (!formUsuario.nombre.trim() || !formUsuario.email.trim()) {
      setErrorMsg('El nombre y el correo electrónico son obligatorios.');
      return;
    }
    if (modoModalUsuario === 'crear' && formUsuario.password.trim().length < 6) {
      setErrorMsg('La contraseña debe tener al menos 6 caracteres.');
      return;
    }

    setGuardando(true);
    try {
      const headers = await buildHeaders();
      const esErp = formUsuario.tipoAmbito === 'erp';
      const tiendaExistente = tiendasErp.find((t) => t.id === formUsuario.proveedorId);

      const payload = {
        nombre: formUsuario.nombre.trim(),
        apellido: formUsuario.apellido.trim(),
        email: formUsuario.email.trim().toLowerCase(),
        password: formUsuario.password.trim() || undefined,
        telefono: formUsuario.telefono.trim(),
        rut: formUsuario.rut.trim(),
        cargo: formUsuario.cargo.trim(),
        rol: esErp ? 'proveedor' : formUsuario.rolSistema,
        subRolErp: esErp ? formUsuario.subRolErp : undefined,
        proveedorId:
          esErp && formUsuario.modoTiendaErp === 'existente' ? formUsuario.proveedorId : undefined,
        proveedorNombre:
          esErp && formUsuario.modoTiendaErp === 'existente' ? tiendaExistente?.nombre : undefined,
        esTiendaPropia:
          esErp && formUsuario.modoTiendaErp === 'existente'
            ? Boolean(tiendaExistente?.esTiendaPropia || formUsuario.proveedorId === 'tienda-olivares-224')
            : Boolean(formUsuario.esTiendaPropia),
        crearNuevaTiendaErp: esErp && formUsuario.modoTiendaErp === 'nueva',
        nombreTiendaErp: formUsuario.nombreTiendaErp.trim(),
        direccionTiendaErp: formUsuario.direccionTiendaErp.trim(),
        prefijoSkuTiendaErp: formUsuario.prefijoSkuTiendaErp.trim(),
        margenPctTiendaErp: Number(formUsuario.margenPctTiendaErp) || 28,
        activo: formUsuario.activo,
      };

      const url =
        modoModalUsuario === 'crear'
          ? `${apiBase}/api/usuarios`
          : `${apiBase}/api/usuarios/${editId}`;
      const method = modoModalUsuario === 'crear' ? 'POST' : 'PUT';

      const res = await fetch(url, {
        method,
        headers,
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'No se pudo guardar el usuario.');
      }

      if (formUsuario.password.trim().length >= 6) {
        localStorage.setItem(
          `facilrepuestos_clave_${formUsuario.email.trim().toLowerCase()}`,
          formUsuario.password.trim()
        );
      }

      setMostrarModalUsuario(false);
      setMensajeOk(
        modoModalUsuario === 'crear'
          ? `✅ Usuario ${formUsuario.email} creado exitosamente con correo y contraseña.`
          : `✅ Usuario ${formUsuario.email} actualizado.`
      );
      await cargarTodo();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error al guardar usuario.');
    } finally {
      setGuardando(false);
    }
  };

  const handleCrearTiendaConAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setMensajeOk('');
    if (!formTienda.nombre.trim() || !formTienda.emailAdmin.trim() || formTienda.passwordAdmin.trim().length < 6) {
      setErrorMsg('Ingresa el nombre de la tienda/proveedor, correo del administrador y contraseña (mín. 6 caracteres).');
      return;
    }
    setGuardando(true);
    try {
      const headers = await buildHeaders();
      const res = await fetch(`${apiBase}/api/usuarios`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          nombre: formTienda.nombre.trim(),
          apellido: '(Admin ERP)',
          email: formTienda.emailAdmin.trim().toLowerCase(),
          password: formTienda.passwordAdmin.trim(),
          telefono: formTienda.telefono.trim(),
          rut: formTienda.rut.trim(),
          rol: 'proveedor',
          subRolErp: 'erp_admin',
          crearNuevaTiendaErp: true,
          nombreTiendaErp: formTienda.nombre.trim(),
          direccionTiendaErp: formTienda.direccion.trim(),
          prefijoSkuTiendaErp: formTienda.prefijoSku.trim() || 'FRP-LOC',
          margenPctTiendaErp: Number(formTienda.margenPct) || 28,
          esTiendaPropia: formTienda.esTiendaPropia,
          activo: true,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'No se pudo crear la tienda ERP.');
      }
      localStorage.setItem(
        `facilrepuestos_clave_${formTienda.emailAdmin.trim().toLowerCase()}`,
        formTienda.passwordAdmin.trim()
      );
      setMostrarModalTienda(false);
      setMensajeOk(`✅ Tienda ERP "${formTienda.nombre}" y su cuenta ${formTienda.emailAdmin} creadas exitosamente.`);
      await cargarTodo();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error al crear tienda ERP.');
    } finally {
      setGuardando(false);
    }
  };

  const handleCambiarPasswordDirecto = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!usuarioClaveModal) return;
    if (nuevaClaveModal.trim().length < 6) {
      setErrorMsg('La contraseña debe tener al menos 6 caracteres.');
      return;
    }
    setGuardando(true);
    setErrorMsg('');
    try {
      const headers = await buildHeaders();
      if (usuarioClaveModal.email) {
        await fetch(`${apiBase}/api/usuarios/recuperar-clave`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            email: usuarioClaveModal.email,
            nuevaPassword: nuevaClaveModal.trim(),
          }),
        });
        localStorage.setItem(
          `facilrepuestos_clave_${usuarioClaveModal.email.toLowerCase()}`,
          nuevaClaveModal.trim()
        );
      } else {
        await fetch(`${apiBase}/api/usuarios/${usuarioClaveModal.id}/password`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({ password: nuevaClaveModal.trim() }),
        });
      }
      setMensajeOk(`🔑 Contraseña actualizada para ${usuarioClaveModal.email || usuarioClaveModal.nombre}.`);
      setUsuarioClaveModal(null);
      setNuevaClaveModal('');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error al actualizar contraseña.');
    } finally {
      setGuardando(false);
    }
  };

  const handleEliminarUsuario = async (u: UsuarioSistema) => {
    if (!window.confirm(`¿Eliminar el acceso de ${u.nombre} ${u.apellido} (${u.email})?`)) return;
    try {
      const headers = await buildHeaders();
      const res = await fetch(`${apiBase}/api/usuarios/${u.id}`, {
        method: 'DELETE',
        headers,
      });
      if (res.ok) {
        setMensajeOk(`Usuario ${u.email} eliminado.`);
        await cargarTodo();
      }
    } catch {
      setErrorMsg('No se pudo eliminar el usuario.');
    }
  };

  const q = busqueda.trim().toLowerCase();
  const usuariosSistema = usuarios.filter(
    (u) =>
      u.rol !== 'proveedor' &&
      (!q ||
        `${u.nombre} ${u.apellido} ${u.email} ${u.rol}`.toLowerCase().includes(q))
  );
  const usuariosErp = usuarios.filter(
    (u) =>
      u.rol === 'proveedor' &&
      (!q ||
        `${u.nombre} ${u.apellido} ${u.email} ${u.proveedorNombre || ''}`.toLowerCase().includes(q))
  );

  return (
    <div style={{ padding: '24px', maxWidth: 1280, margin: '0 auto' }}>
      {/* CABECERA */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: 16,
          flexWrap: 'wrap',
          marginBottom: 20,
        }}
      >
        <div>
          <h1 style={{ fontSize: '1.5rem', fontWeight: 800, color: '#0f172a', margin: 0 }}>
            🔐 Usuarios del Sistema & Accesos Tiendas ERP
          </h1>
          <p style={{ color: '#475569', fontSize: '0.9rem', marginTop: 4, marginBottom: 0 }}>
            Administra con <strong>correo y contraseña</strong> los usuarios del Sistema Completo (Administradores y Visualizadores) y los usuarios de Tiendas / Proveedores del ERP (incluyendo <strong>Tienda Física Enrique Olivares 224</strong>).
          </p>
        </div>

        {!esSoloVisualizacion && (
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => abrirCrearUsuarioSistema('visualizador')}
            >
              👁️ + Crear Visualizador Sistema
            </button>
            <button
              type="button"
              className="btn btn-dark"
              onClick={() => abrirCrearUsuarioSistema('admin')}
            >
              🛠 + Crear Admin Sistema Completo
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => abrirCrearUsuarioErp('tienda-olivares-224', 'erp_admin')}
            >
              🏪 + Crear Usuario / Admin ERP
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ background: '#0f766e', color: '#fff', borderColor: '#0f766e' }}
              onClick={() => setMostrarModalTienda(true)}
            >
              🏢 + Nueva Tienda / Proveedor ERP
            </button>
          </div>
        )}
      </div>

      {/* TARJETA DE ACCESOS RÁPIDOS PRECONFIGURADOS */}
      <div
        style={{
          background: '#f8fafc',
          border: '1px solid #cbd5e1',
          borderRadius: 12,
          padding: '14px 18px',
          marginBottom: 20,
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
          gap: 14,
        }}
      >
        <div
          style={{
            background: '#ffffff',
            border: '1px solid #fed7aa',
            borderLeft: '4px solid #ea580c',
            borderRadius: 8,
            padding: 12,
          }}
        >
          <div style={{ fontSize: '0.74rem', fontWeight: 800, color: '#ea580c', textTransform: 'uppercase' }}>
            🏪 Tienda Física Enrique Olivares 224 (Solo Portal ERP)
          </div>
          <div style={{ fontSize: '0.84rem', color: '#0f172a', marginTop: 4 }}>
            <strong>Admin Tienda ERP:</strong> <code>olivares@facilrepuestos.cl</code>
            <br />
            <strong>Usuario Mostrador POS:</strong> <code>mostrador.olivares@facilrepuestos.cl</code>
            <br />
            <strong>Clave inicial:</strong> <code>Olivares2026!</code>
          </div>
          <div style={{ fontSize: '0.74rem', color: '#64748b', marginTop: 4 }}>
            Ingresa directo al ERP de la tienda (<code>/proveedor</code>: POS, Inventario Olivares 224 y Consultas IA) sin ver el resto del sistema ni aparecer como proveedor externo.
          </div>
        </div>

        <div
          style={{
            background: '#ffffff',
            border: '1px solid #bae6fd',
            borderLeft: '4px solid #0284c7',
            borderRadius: 8,
            padding: 12,
          }}
        >
          <div style={{ fontSize: '0.74rem', fontWeight: 800, color: '#0284c7', textTransform: 'uppercase' }}>
            👁️ Visualización Sistema Completo (Solo Lectura)
          </div>
          <div style={{ fontSize: '0.84rem', color: '#0f172a', marginTop: 4 }}>
            <strong>Correo:</strong> <code>visualizador@facilrepuestos.cl</code>
            <br />
            <strong>Clave inicial:</strong> <code>Facil2026!</code>
          </div>
          <div style={{ fontSize: '0.74rem', color: '#64748b', marginTop: 4 }}>
            Puede recorrer todo el Centro de Mando, Repuestín WSP, Ventas y Estadísticas en modo lectura.
          </div>
        </div>

        <div
          style={{
            background: '#ffffff',
            border: '1px solid #bbf7d0',
            borderLeft: '4px solid #16a34a',
            borderRadius: 8,
            padding: 12,
          }}
        >
          <div style={{ fontSize: '0.74rem', fontWeight: 800, color: '#16a34a', textTransform: 'uppercase' }}>
            🛠 Administrador Sistema Completo
          </div>
          <div style={{ fontSize: '0.84rem', color: '#0f172a', marginTop: 4 }}>
            <strong>Correo principal:</strong> <code>admin@facilrepuestos.cl</code>
          </div>
          <div style={{ fontSize: '0.74rem', color: '#64748b', marginTop: 4 }}>
            Control total de módulos, usuarios, proveedores, Repuestín WhatsApp y configuraciones.
          </div>
        </div>
      </div>

      {mensajeOk && (
        <div
          style={{
            background: '#f0fdf4',
            border: '1px solid #86efac',
            color: '#166534',
            padding: '10px 14px',
            borderRadius: 8,
            marginBottom: 16,
            fontSize: '0.86rem',
            fontWeight: 600,
          }}
        >
          {mensajeOk}
        </div>
      )}
      {errorMsg && (
        <div
          style={{
            background: '#fef2f2',
            border: '1px solid #fca5a5',
            color: '#991b1b',
            padding: '10px 14px',
            borderRadius: 8,
            marginBottom: 16,
            fontSize: '0.86rem',
            fontWeight: 600,
          }}
        >
          {errorMsg}
        </div>
      )}

      {/* PESTAÑAS Y BUSCADOR */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          flexWrap: 'wrap',
          marginBottom: 16,
        }}
      >
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            onClick={() => setTabActiva('sistema')}
            style={{
              padding: '9px 16px',
              borderRadius: 8,
              border: tabActiva === 'sistema' ? '2px solid #0f172a' : '1px solid #cbd5e1',
              background: tabActiva === 'sistema' ? '#0f172a' : '#ffffff',
              color: tabActiva === 'sistema' ? '#ffffff' : '#334155',
              fontWeight: 700,
              fontSize: '0.85rem',
              cursor: 'pointer',
            }}
          >
            🏢 Usuarios Sistema Completo ({usuariosSistema.length})
          </button>
          <button
            type="button"
            onClick={() => setTabActiva('erp_tiendas')}
            style={{
              padding: '9px 16px',
              borderRadius: 8,
              border: tabActiva === 'erp_tiendas' ? '2px solid #ea580c' : '1px solid #cbd5e1',
              background: tabActiva === 'erp_tiendas' ? '#ea580c' : '#ffffff',
              color: tabActiva === 'erp_tiendas' ? '#ffffff' : '#334155',
              fontWeight: 700,
              fontSize: '0.85rem',
              cursor: 'pointer',
            }}
          >
            🏪 Tiendas & Proveedores ERP + Usuarios ({usuariosErp.length})
          </button>
        </div>

        <input
          type="text"
          placeholder="Buscar por nombre, correo o tienda ERP..."
          value={busqueda}
          onChange={(e) => setBusqueda(e.target.value)}
          style={{
            padding: '8px 12px',
            borderRadius: 8,
            border: '1px solid #cbd5e1',
            minWidth: 260,
            fontSize: '0.85rem',
          }}
        />
      </div>

      {loading ? (
        <div style={{ padding: 40, textAlign: 'center', color: '#64748b' }}>
          Cargando usuarios y tiendas ERP...
        </div>
      ) : tabActiva === 'sistema' ? (
        /* TAB 1: USUARIOS DEL SISTEMA COMPLETO */
        <div
          style={{
            background: '#ffffff',
            border: '1px solid #e2e8f0',
            borderRadius: 12,
            overflow: 'hidden',
          }}
        >
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.86rem' }}>
            <thead>
              <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', textAlign: 'left' }}>
                <th style={{ padding: '12px 16px' }}>Nombre</th>
                <th style={{ padding: '12px 16px' }}>Correo de Ingreso</th>
                <th style={{ padding: '12px 16px' }}>Rol en Sistema</th>
                <th style={{ padding: '12px 16px' }}>Cargo / Detalle</th>
                <th style={{ padding: '12px 16px' }}>Estado</th>
                {!esSoloVisualizacion && <th style={{ padding: '12px 16px', textAlign: 'right' }}>Acciones</th>}
              </tr>
            </thead>
            <tbody>
              {usuariosSistema.map((u) => (
                <tr key={u.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '12px 16px', fontWeight: 700, color: '#0f172a' }}>
                    {u.nombre} {u.apellido}
                  </td>
                  <td style={{ padding: '12px 16px', fontFamily: 'monospace', color: '#0369a1' }}>
                    {u.email || '—'}
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    {u.rol === 'admin' ? (
                      <span
                        style={{
                          background: '#dcfce7',
                          color: '#166534',
                          padding: '3px 9px',
                          borderRadius: 999,
                          fontSize: '0.75rem',
                          fontWeight: 800,
                        }}
                      >
                        🛠 Administrador Total
                      </span>
                    ) : u.rol === 'visualizador' ? (
                      <span
                        style={{
                          background: '#e0f2fe',
                          color: '#075985',
                          padding: '3px 9px',
                          borderRadius: 999,
                          fontSize: '0.75rem',
                          fontWeight: 800,
                        }}
                      >
                        👁️ Visualización (Solo Lectura)
                      </span>
                    ) : (
                      <span
                        style={{
                          background: '#f1f5f9',
                          color: '#475569',
                          padding: '3px 9px',
                          borderRadius: 999,
                          fontSize: '0.75rem',
                          fontWeight: 700,
                        }}
                      >
                        {u.rol}
                      </span>
                    )}
                  </td>
                  <td style={{ padding: '12px 16px', color: '#475569' }}>{u.cargo || '—'}</td>
                  <td style={{ padding: '12px 16px' }}>
                    <span
                      style={{
                        color: u.activo !== false ? '#16a34a' : '#dc2626',
                        fontWeight: 700,
                        fontSize: '0.78rem',
                      }}
                    >
                      {u.activo !== false ? '● Activo' : '○ Inactivo'}
                    </span>
                  </td>
                  {!esSoloVisualizacion && (
                    <td style={{ padding: '12px 16px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-outline"
                        style={{ marginRight: 6 }}
                        onClick={() => abrirEditarUsuario(u)}
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-outline"
                        style={{ marginRight: 6 }}
                        onClick={() => {
                          setUsuarioClaveModal(u);
                          setNuevaClaveModal('');
                        }}
                      >
                        🔑 Clave
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ background: '#fee2e2', color: '#991b1b', border: 'none' }}
                        onClick={() => void handleEliminarUsuario(u)}
                      >
                        ✕
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        /* TAB 2: TIENDAS / PROVEEDORES ERP Y SUS USUARIOS */
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          {/* LISTA DE USUARIOS ERP POR TIENDA */}
          <div
            style={{
              background: '#ffffff',
              border: '1px solid #e2e8f0',
              borderRadius: 12,
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                padding: '14px 18px',
                background: '#fff7ed',
                borderBottom: '1px solid #fed7aa',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 10,
              }}
            >
              <div>
                <strong style={{ color: '#9a3412', fontSize: '0.92rem' }}>
                  👥 Usuarios con Acceso Exclusivo al Portal ERP (<code>/proveedor</code>)
                </strong>
                <div style={{ fontSize: '0.78rem', color: '#c2410c' }}>
                  Estos usuarios ingresan con su correo y contraseña directamente al ERP de su tienda/bodega asignada (POS, Inventario y Consultas IA), sin ver el resto del sistema completo.
                </div>
              </div>
              {!esSoloVisualizacion && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => abrirCrearUsuarioErp('tienda-olivares-224', 'erp_usuario')}
                >
                  + Agregar Usuario a Enrique Olivares 224
                </button>
              )}
            </div>

            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.86rem' }}>
              <thead>
                <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', textAlign: 'left' }}>
                  <th style={{ padding: '12px 16px' }}>Tienda / Bodega ERP</th>
                  <th style={{ padding: '12px 16px' }}>Usuario</th>
                  <th style={{ padding: '12px 16px' }}>Correo de Ingreso</th>
                  <th style={{ padding: '12px 16px' }}>Perfil dentro del ERP</th>
                  <th style={{ padding: '12px 16px' }}>Estado</th>
                  {!esSoloVisualizacion && <th style={{ padding: '12px 16px', textAlign: 'right' }}>Acciones</th>}
                </tr>
              </thead>
              <tbody>
                {usuariosErp.map((u) => (
                  <tr key={u.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '12px 16px', fontWeight: 800, color: '#0f172a' }}>
                      {u.esTiendaPropia || u.proveedorId === 'tienda-olivares-224' ? '🏪 ' : '🏭 '}
                      {u.proveedorNombre || 'Tienda Física Enrique Olivares 224'}
                      {(u.esTiendaPropia || u.proveedorId === 'tienda-olivares-224') && (
                        <div style={{ fontSize: '0.7rem', color: '#ea580c', fontWeight: 700 }}>
                          Tienda Propia (Oculta como proveedor externo)
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '12px 16px', fontWeight: 600 }}>
                      {u.nombre} {u.apellido}
                    </td>
                    <td style={{ padding: '12px 16px', fontFamily: 'monospace', color: '#0369a1' }}>
                      {u.email}
                    </td>
                    <td style={{ padding: '12px 16px' }}>
                      {u.subRolErp === 'erp_usuario' ? (
                        <span
                          style={{
                            background: '#fef3c7',
                            color: '#92400e',
                            padding: '3px 9px',
                            borderRadius: 999,
                            fontSize: '0.75rem',
                            fontWeight: 800,
                          }}
                        >
                          🛒 Usuario Mostrador / POS ERP
                        </span>
                      ) : (
                        <span
                          style={{
                            background: '#ffedd5',
                            color: '#9a3412',
                            padding: '3px 9px',
                            borderRadius: 999,
                            fontSize: '0.75rem',
                            fontWeight: 800,
                          }}
                        >
                          🔑 Administrador Tienda ERP
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '12px 16px' }}>
                      <span
                        style={{
                          color: u.activo !== false ? '#16a34a' : '#dc2626',
                          fontWeight: 700,
                          fontSize: '0.78rem',
                        }}
                      >
                        {u.activo !== false ? '● Activo' : '○ Inactivo'}
                      </span>
                    </td>
                    {!esSoloVisualizacion && (
                      <td style={{ padding: '12px 16px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <button
                          type="button"
                          className="btn btn-sm btn-outline"
                          style={{ marginRight: 6 }}
                          onClick={() => abrirEditarUsuario(u)}
                        >
                          Editar
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-outline"
                          style={{ marginRight: 6 }}
                          onClick={() => {
                            setUsuarioClaveModal(u);
                            setNuevaClaveModal('');
                          }}
                        >
                          🔑 Clave
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          style={{ background: '#fee2e2', color: '#991b1b', border: 'none' }}
                          onClick={() => void handleEliminarUsuario(u)}
                        >
                          ✕
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
                {usuariosErp.length === 0 && (
                  <tr>
                    <td colSpan={6} style={{ padding: 24, textAlign: 'center', color: '#64748b' }}>
                      No hay usuarios ERP registrados con ese filtro.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* DIRECTORIO DE TIENDAS Y PROVEEDORES HABILITADOS EN EL ERP */}
          <div
            style={{
              background: '#ffffff',
              border: '1px solid #e2e8f0',
              borderRadius: 12,
              padding: 18,
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 14,
              }}
            >
              <div>
                <h3 style={{ margin: 0, fontSize: '1rem', color: '#0f172a' }}>
                  🏢 Tiendas y Proveedores del ERP ({tiendasErp.length})
                </h3>
                <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
                  Puedes agregar nuevos Administradores o Usuarios de Mostrador a cualquiera de estas tiendas/bodegas:
                </div>
              </div>
              {!esSoloVisualizacion && (
                <button
                  type="button"
                  className="btn btn-sm btn-dark"
                  onClick={() => setMostrarModalTienda(true)}
                >
                  + Crear Nueva Tienda / Proveedor ERP
                </button>
              )}
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
                gap: 12,
              }}
            >
              {tiendasErp.map((t) => {
                const cantUsuariosTienda = usuariosErp.filter((u) => u.proveedorId === t.id).length;
                return (
                  <div
                    key={t.id}
                    style={{
                      border:
                        t.id === 'tienda-olivares-224' || t.esTiendaPropia
                          ? '2px solid #ea580c'
                          : '1px solid #e2e8f0',
                      borderRadius: 10,
                      padding: 14,
                      background:
                        t.id === 'tienda-olivares-224' || t.esTiendaPropia ? '#fff7ed' : '#f8fafc',
                    }}
                  >
                    <div style={{ fontWeight: 800, color: '#0f172a', fontSize: '0.9rem' }}>
                      {t.id === 'tienda-olivares-224' || t.esTiendaPropia ? '🏪 ' : '🏭 '}
                      {t.nombre}
                    </div>
                    <div style={{ fontSize: '0.75rem', color: '#475569', marginTop: 4 }}>
                      📍 {t.direccion || 'Santiago'} · SKU: <code>{t.prefijoSku || 'FRP-LOC'}</code>
                    </div>
                    <div style={{ fontSize: '0.75rem', color: '#0369a1', marginTop: 4, fontWeight: 700 }}>
                      👥 {cantUsuariosTienda} usuario(s) ERP asignado(s)
                    </div>
                    {!esSoloVisualizacion && (
                      <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          onClick={() => abrirCrearUsuarioErp(t.id, 'erp_admin')}
                        >
                          + Admin ERP
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-outline"
                          onClick={() => abrirCrearUsuarioErp(t.id, 'erp_usuario')}
                        >
                          + Usuario POS
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* MODAL CREAR / EDITAR USUARIO */}
      {mostrarModalUsuario && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.6)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1200,
            padding: 16,
          }}
        >
          <form
            onSubmit={handleGuardarUsuario}
            style={{
              background: '#ffffff',
              borderRadius: 14,
              padding: 24,
              width: '100%',
              maxWidth: 560,
              maxHeight: '90vh',
              overflowY: 'auto',
              boxShadow: '0 20px 50px rgba(0,0,0,0.25)',
            }}
          >
            <h2 style={{ margin: '0 0 14px', fontSize: '1.15rem', color: '#0f172a' }}>
              {modoModalUsuario === 'crear' ? 'Crear Nuevo Usuario con Correo y Contraseña' : 'Editar Usuario'}
            </h2>

            {/* SELECTOR DE ÁMBITO */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 14 }}>
              <button
                type="button"
                onClick={() => setFormUsuario((p) => ({ ...p, tipoAmbito: 'sistema' }))}
                style={{
                  padding: '10px',
                  borderRadius: 8,
                  border: formUsuario.tipoAmbito === 'sistema' ? '2px solid #0f172a' : '1px solid #cbd5e1',
                  background: formUsuario.tipoAmbito === 'sistema' ? '#0f172a' : '#f8fafc',
                  color: formUsuario.tipoAmbito === 'sistema' ? '#ffffff' : '#334155',
                  fontWeight: 700,
                  fontSize: '0.82rem',
                  cursor: 'pointer',
                }}
              >
                🏢 Sistema Completo (Admin / Visualizador)
              </button>
              <button
                type="button"
                onClick={() => setFormUsuario((p) => ({ ...p, tipoAmbito: 'erp' }))}
                style={{
                  padding: '10px',
                  borderRadius: 8,
                  border: formUsuario.tipoAmbito === 'erp' ? '2px solid #ea580c' : '1px solid #cbd5e1',
                  background: formUsuario.tipoAmbito === 'erp' ? '#ea580c' : '#f8fafc',
                  color: formUsuario.tipoAmbito === 'erp' ? '#ffffff' : '#334155',
                  fontWeight: 700,
                  fontSize: '0.82rem',
                  cursor: 'pointer',
                }}
              >
                🏪 Portal ERP (Tienda / Proveedor)
              </button>
            </div>

            {formUsuario.tipoAmbito === 'sistema' ? (
              <div style={{ marginBottom: 14 }}>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, marginBottom: 4 }}>
                  Nivel de Acceso en el Sistema Completo
                </label>
                <select
                  value={formUsuario.rolSistema}
                  onChange={(e) =>
                    setFormUsuario((p) => ({
                      ...p,
                      rolSistema: e.target.value as 'admin' | 'visualizador',
                    }))
                  }
                  style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                >
                  <option value="admin">🛠 Administrador del Sistema Completo (Control Total)</option>
                  <option value="visualizador">👁️ Visualizador del Sistema Completo (Solo Lectura)</option>
                </select>
              </div>
            ) : (
              <div
                style={{
                  background: '#fff7ed',
                  border: '1px solid #fed7aa',
                  borderRadius: 10,
                  padding: 12,
                  marginBottom: 14,
                }}
              >
                <div style={{ marginBottom: 10 }}>
                  <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, marginBottom: 4 }}>
                    Rol dentro de la Tienda / Proveedor ERP
                  </label>
                  <select
                    value={formUsuario.subRolErp}
                    onChange={(e) =>
                      setFormUsuario((p) => ({
                        ...p,
                        subRolErp: e.target.value as 'erp_admin' | 'erp_usuario',
                      }))
                    }
                    style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                  >
                    <option value="erp_admin">
                      🔑 Administrador de Tienda ERP (Inventario, POS, Consultas IA y Estadísticas)
                    </option>
                    <option value="erp_usuario">
                      🛒 Usuario / Vendedor de Tienda ERP (POS Mostrador, Inventario y Consultas IA)
                    </option>
                  </select>
                </div>

                <div style={{ display: 'flex', gap: 10, marginBottom: 8 }}>
                  <label style={{ fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      checked={formUsuario.modoTiendaErp === 'existente'}
                      onChange={() => setFormUsuario((p) => ({ ...p, modoTiendaErp: 'existente' }))}
                    />{' '}
                    Asignar a Tienda / Proveedor existente
                  </label>
                  <label style={{ fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      checked={formUsuario.modoTiendaErp === 'nueva'}
                      onChange={() => setFormUsuario((p) => ({ ...p, modoTiendaErp: 'nueva' }))}
                    />{' '}
                    + Crear nueva Tienda / Proveedor ERP
                  </label>
                </div>

                {formUsuario.modoTiendaErp === 'existente' ? (
                  <select
                    value={formUsuario.proveedorId}
                    onChange={(e) => setFormUsuario((p) => ({ ...p, proveedorId: e.target.value }))}
                    style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                  >
                    {tiendasErp.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.id === 'tienda-olivares-224' || t.esTiendaPropia ? '🏪 [Tienda Propia] ' : '🏭 '}
                        {t.nombre}
                      </option>
                    ))}
                  </select>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <input
                      placeholder="Nombre de la nueva Tienda o Proveedor ERP"
                      value={formUsuario.nombreTiendaErp}
                      onChange={(e) => setFormUsuario((p) => ({ ...p, nombreTiendaErp: e.target.value }))}
                      style={{ gridColumn: '1 / -1', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                      required
                    />
                    <input
                      placeholder="Dirección (ej. Av. Matta 123, Santiago)"
                      value={formUsuario.direccionTiendaErp}
                      onChange={(e) => setFormUsuario((p) => ({ ...p, direccionTiendaErp: e.target.value }))}
                      style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                    />
                    <input
                      placeholder="Prefijo SKU (ej. FRP-LOC)"
                      value={formUsuario.prefijoSkuTiendaErp}
                      onChange={(e) => setFormUsuario((p) => ({ ...p, prefijoSkuTiendaErp: e.target.value }))}
                      style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                    />
                    <label style={{ gridColumn: '1 / -1', fontSize: '0.76rem', color: '#9a3412' }}>
                      <input
                        type="checkbox"
                        checked={formUsuario.esTiendaPropia}
                        onChange={(e) => setFormUsuario((p) => ({ ...p, esTiendaPropia: e.target.checked }))}
                      />{' '}
                      Es una tienda física propia de FácilRepuestos (oculta del listado de proveedores externos)
                    </label>
                  </div>
                )}
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: 4 }}>
                  Nombre *
                </label>
                <input
                  value={formUsuario.nombre}
                  onChange={(e) => setFormUsuario((p) => ({ ...p, nombre: e.target.value }))}
                  placeholder="Ej: Juan"
                  required
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: 4 }}>
                  Apellido / Sucursal
                </label>
                <input
                  value={formUsuario.apellido}
                  onChange={(e) => setFormUsuario((p) => ({ ...p, apellido: e.target.value }))}
                  placeholder="Ej: Pérez / Olivares 224"
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: 4 }}>
                  Correo Electrónico de Ingreso *
                </label>
                <input
                  type="email"
                  value={formUsuario.email}
                  onChange={(e) => setFormUsuario((p) => ({ ...p, email: e.target.value }))}
                  placeholder="usuario@facilrepuestos.cl"
                  required
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: 4 }}>
                  {modoModalUsuario === 'crear' ? 'Contraseña (mín. 6 caracteres) *' : 'Nueva Contraseña (opcional)'}
                </label>
                <input
                  type="password"
                  value={formUsuario.password}
                  onChange={(e) => setFormUsuario((p) => ({ ...p, password: e.target.value }))}
                  placeholder="••••••••"
                  required={modoModalUsuario === 'crear'}
                  minLength={6}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 16 }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: 4 }}>
                  Teléfono (Opcional)
                </label>
                <input
                  value={formUsuario.telefono}
                  onChange={(e) => setFormUsuario((p) => ({ ...p, telefono: e.target.value }))}
                  placeholder="+569..."
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: 4 }}>
                  Cargo / Nota
                </label>
                <input
                  value={formUsuario.cargo}
                  onChange={(e) => setFormUsuario((p) => ({ ...p, cargo: e.target.value }))}
                  placeholder="Ej: Encargado Tienda Olivares 224"
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => setMostrarModalUsuario(false)}
              >
                Cancelar
              </button>
              <button type="submit" className="btn btn-primary" disabled={guardando}>
                {guardando ? 'Guardando...' : modoModalUsuario === 'crear' ? 'Crear Usuario' : 'Guardar Cambios'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL CREAR NUEVA TIENDA / PROVEEDOR ERP */}
      {mostrarModalTienda && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.6)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1200,
            padding: 16,
          }}
        >
          <form
            onSubmit={handleCrearTiendaConAdmin}
            style={{
              background: '#ffffff',
              borderRadius: 14,
              padding: 24,
              width: '100%',
              maxWidth: 500,
              boxShadow: '0 20px 50px rgba(0,0,0,0.25)',
            }}
          >
            <h2 style={{ margin: '0 0 12px', fontSize: '1.15rem', color: '#0f172a' }}>
              🏢 Crear Nueva Tienda o Proveedor del ERP
            </h2>
            <p style={{ fontSize: '0.8rem', color: '#475569', marginTop: 0 }}>
              Crea la tienda/bodega en el ERP junto con su cuenta de Administrador con correo y contraseña.
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 16 }}>
              <input
                placeholder="Nombre de la Tienda o Proveedor ERP *"
                value={formTienda.nombre}
                onChange={(e) => setFormTienda((p) => ({ ...p, nombre: e.target.value }))}
                required
                style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1' }}
              />
              <input
                type="email"
                placeholder="Correo Electrónico de Ingreso *"
                value={formTienda.emailAdmin}
                onChange={(e) => setFormTienda((p) => ({ ...p, emailAdmin: e.target.value }))}
                required
                style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1' }}
              />
              <input
                type="password"
                placeholder="Contraseña de Ingreso (mín. 6 caracteres) *"
                value={formTienda.passwordAdmin}
                onChange={(e) => setFormTienda((p) => ({ ...p, passwordAdmin: e.target.value }))}
                required
                minLength={6}
                style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1' }}
              />
              <input
                placeholder="Dirección de la Bodega / Tienda"
                value={formTienda.direccion}
                onChange={(e) => setFormTienda((p) => ({ ...p, direccion: e.target.value }))}
                style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1' }}
              />
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <input
                  placeholder="Prefijo SKU (ej. FRP-LOC)"
                  value={formTienda.prefijoSku}
                  onChange={(e) => setFormTienda((p) => ({ ...p, prefijoSku: e.target.value }))}
                  style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
                <input
                  type="number"
                  placeholder="Margen % (ej. 28)"
                  value={formTienda.margenPct}
                  onChange={(e) => setFormTienda((p) => ({ ...p, margenPct: Number(e.target.value) }))}
                  style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>
              <label style={{ fontSize: '0.8rem', color: '#0f172a', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={formTienda.esTiendaPropia}
                  onChange={(e) => setFormTienda((p) => ({ ...p, esTiendaPropia: e.target.checked }))}
                />{' '}
                Es una tienda física propia nuestra (no mostrar como proveedor externo en el sistema)
              </label>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => setMostrarModalTienda(false)}
              >
                Cancelar
              </button>
              <button type="submit" className="btn btn-primary" disabled={guardando}>
                {guardando ? 'Creando...' : 'Crear Tienda y Acceso ERP'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL CAMBIAR CONTRASEÑA */}
      {usuarioClaveModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.6)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1200,
            padding: 16,
          }}
        >
          <form
            onSubmit={handleCambiarPasswordDirecto}
            style={{
              background: '#ffffff',
              borderRadius: 14,
              padding: 24,
              width: '100%',
              maxWidth: 420,
              boxShadow: '0 20px 50px rgba(0,0,0,0.25)',
            }}
          >
            <h3 style={{ margin: '0 0 8px', color: '#0f172a' }}>
              🔑 Cambiar Contraseña
            </h3>
            <p style={{ fontSize: '0.82rem', color: '#475569', marginTop: 0 }}>
              Usuario: <strong>{usuarioClaveModal.nombre} {usuarioClaveModal.apellido}</strong> (<code>{usuarioClaveModal.email}</code>)
            </p>
            <input
              type="password"
              placeholder="Nueva contraseña (mín. 6 caracteres)"
              value={nuevaClaveModal}
              onChange={(e) => setNuevaClaveModal(e.target.value)}
              required
              minLength={6}
              autoFocus
              style={{
                width: '100%',
                padding: '9px 12px',
                borderRadius: 8,
                border: '1px solid #cbd5e1',
                marginBottom: 14,
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => setUsuarioClaveModal(null)}
              >
                Cancelar
              </button>
              <button type="submit" className="btn btn-primary" disabled={guardando}>
                {guardando ? 'Actualizando...' : 'Guardar Contraseña'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
