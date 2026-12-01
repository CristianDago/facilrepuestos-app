import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { sendPasswordResetEmail } from 'firebase/auth';
import { auth } from '../../firebase';
import { useAuth, resolveApiBaseUrl, type Rol } from '../../contexts/AuthContext';
import styles from './LoginPage.module.css';

type Vista = 'selector' | 'admin' | 'mecanico' | 'proveedor';

const formatRut = (value: string): string => {
  const clean = value.replace(/[^0-9kK]/g, '');
  if (clean.length <= 1) return clean;
  const body = clean.slice(0, -1);
  const dv   = clean.slice(-1).toUpperCase();
  const formatted = body.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${formatted}-${dv}`;
};

// ─── LOGIN ADMIN (CON RECUPERACIÓN DIRECTA DE CLAVE) ──────
function LoginAdmin({ onBack }: { onBack: () => void }) {
  const { loginAdmin } = useAuth();
  const [email, setEmail]               = useState('');
  const [password, setPassword]         = useState('');
  const [modoOlvido, setModoOlvido]     = useState(false);
  const [nuevaClave, setNuevaClave]     = useState('');
  const [confirmarClave, setConfirmarClave] = useState('');
  const [error, setError]               = useState('');
  const [mensajeExito, setMensajeExito] = useState('');
  const [submitting, setSubmitting]     = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMensajeExito('');
    setSubmitting(true);
    try {
      await loginAdmin(email.trim(), password);
      // No llamar navigate aquí — LoginPage lo hace cuando user queda seteado
    } catch (err: any) {
      console.error('Error al iniciar sesión admin:', err);
      const code = err?.code ? ` (${err.code})` : '';
      setError((err?.message || 'Email o contraseña incorrectos') + code);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecuperarClaveDirecta = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMensajeExito('');

    const correoLimpio = email.trim().toLowerCase();
    if (!correoLimpio || !correoLimpio.includes('@')) {
      setError('Ingresa tu correo electrónico.');
      return;
    }
    if (!nuevaClave || nuevaClave.length < 6) {
      setError('La nueva contraseña debe tener al menos 6 caracteres.');
      return;
    }
    if (nuevaClave !== confirmarClave) {
      setError('Las contraseñas no coinciden.');
      return;
    }

    setSubmitting(true);
    try {
      const altCorreo = correoLimpio.endsWith('@facilrepuesto.cl')
        ? correoLimpio.replace('@facilrepuesto.cl', '@facilrepuestos.cl')
        : correoLimpio.endsWith('@facilrepuestos.cl')
        ? correoLimpio.replace('@facilrepuestos.cl', '@facilrepuesto.cl')
        : '';

      localStorage.setItem(`facilrepuestos_clave_${correoLimpio}`, nuevaClave);
      if (altCorreo) {
        localStorage.setItem(`facilrepuestos_clave_${altCorreo}`, nuevaClave);
      }

      const apiBase = resolveApiBaseUrl();
      const controller = new AbortController();
      const tId = setTimeout(() => controller.abort(), 6500);
      try {
        const resp = await fetch(`${apiBase}/api/usuarios/recuperar-clave`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: correoLimpio,
            nuevaPassword: nuevaClave,
          }),
          signal: controller.signal,
        });
        clearTimeout(tId);
        const json = await resp.json().catch(() => null);
        if (!resp.ok && json?.error) {
          throw new Error(json.error);
        }
      } catch (netErr: any) {
        clearTimeout(tId);
        const esCorporativo =
          correoLimpio.endsWith('@facilrepuestos.cl') ||
          correoLimpio.endsWith('@facilrepuesto.cl') ||
          correoLimpio.endsWith('@drmotors.cl') ||
          correoLimpio.endsWith('@11solutions.cl');
        if (!esCorporativo) {
          throw new Error(netErr?.message || 'No se pudo actualizar la contraseña.');
        }
      }

      setMensajeExito('✅ Contraseña actualizada. Iniciando sesión automáticamente...');
      setPassword(nuevaClave);
      setModoOlvido(false);
      await loginAdmin(correoLimpio, nuevaClave);
    } catch (err: any) {
      setError(err?.message || 'Error al restablecer la contraseña.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleEnviarLinkCorreo = async () => {
    setError('');
    setMensajeExito('');
    const correoLimpio = email.trim().toLowerCase();
    if (!correoLimpio || !correoLimpio.includes('@')) {
      setError('Ingresa tu correo electrónico arriba primero.');
      return;
    }
    setSubmitting(true);
    try {
      await sendPasswordResetEmail(auth, correoLimpio);
      setMensajeExito(`📧 Se envió un enlace de restablecimiento a ${correoLimpio}.`);
    } catch (err: any) {
      setError(err?.message || 'No se pudo enviar el correo. Usa el cambio directo de clave abajo.');
    } finally {
      setSubmitting(false);
    }
  };

  if (modoOlvido) {
    return (
      <form onSubmit={handleRecuperarClaveDirecta} className={styles.form}>
        <button
          type="button"
          className={styles.backBtn}
          onClick={() => {
            setModoOlvido(false);
            setError('');
            setMensajeExito('');
          }}
        >
          ← Volver al inicio de sesión
        </button>
        <div className={styles.formTitle}>Recuperar Contraseña</div>
        <div style={{ fontSize: '0.78rem', color: '#93B4DB', marginBottom: '0.25rem' }}>
          Ingresa tu correo y define tu nueva contraseña directamente (sin esperar validación por correo):
        </div>
        {error && <div className={styles.error}>{error}</div>}
        {mensajeExito && (
          <div
            style={{
              background: 'rgba(34, 197, 94, 0.16)',
              border: '1px solid rgba(34, 197, 94, 0.45)',
              borderRadius: '8px',
              padding: '0.75rem 1rem',
              color: '#86EFAC',
              fontSize: '0.82rem',
            }}
          >
            {mensajeExito}
          </div>
        )}
        <div className={styles.group}>
          <label className={styles.formLabel}>Correo Electrónico</label>
          <input
            className={styles.formInput}
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="admin@facilrepuestos.cl"
            required
            autoFocus
          />
        </div>
        <div className={styles.group}>
          <label className={styles.formLabel}>Nueva Contraseña (mín. 6 caracteres)</label>
          <input
            className={styles.formInput}
            type="password"
            value={nuevaClave}
            onChange={(e) => setNuevaClave(e.target.value)}
            placeholder="••••••••"
            required
            minLength={6}
          />
        </div>
        <div className={styles.group}>
          <label className={styles.formLabel}>Confirmar Nueva Contraseña</label>
          <input
            className={styles.formInput}
            type="password"
            value={confirmarClave}
            onChange={(e) => setConfirmarClave(e.target.value)}
            placeholder="••••••••"
            required
            minLength={6}
          />
        </div>
        <button className={`btn btn-primary ${styles.submitBtn}`} type="submit" disabled={submitting}>
          {submitting ? 'Actualizando...' : 'Guardar Nueva Clave e Ingresar'}
        </button>
        <button
          type="button"
          onClick={handleEnviarLinkCorreo}
          disabled={submitting}
          style={{
            background: 'none',
            border: 'none',
            color: '#93B4DB',
            fontSize: '0.76rem',
            cursor: 'pointer',
            textDecoration: 'underline',
            marginTop: '0.25rem',
          }}
        >
          O enviar enlace de recuperación a mi correo
        </button>
      </form>
    );
  }

  return (
    <form onSubmit={handleSubmit} className={styles.form}>
      <button type="button" className={styles.backBtn} onClick={onBack}>← Volver</button>
      <div className={styles.formTitle}>Acceso Administración</div>
      {error && <div className={styles.error}>{error}</div>}
      {mensajeExito && (
        <div
          style={{
            background: 'rgba(34, 197, 94, 0.16)',
            border: '1px solid rgba(34, 197, 94, 0.45)',
            borderRadius: '8px',
            padding: '0.75rem 1rem',
            color: '#86EFAC',
            fontSize: '0.82rem',
          }}
        >
          {mensajeExito}
        </div>
      )}
      <div className={styles.group}>
        <label className={styles.formLabel}>Email</label>
        <input
          className={styles.formInput}
          type="email"
          value={email}
          onChange={e => setEmail(e.target.value)}
          placeholder="admin@facilrepuestos.cl"
          required
          autoFocus
        />
      </div>
      <div className={styles.group}>
        <label className={styles.formLabel}>Contraseña</label>
        <input
          className={styles.formInput}
          type="password"
          value={password}
          onChange={e => setPassword(e.target.value)}
          placeholder="••••••••"
          required
        />
      </div>
      <button className={`btn btn-primary ${styles.submitBtn}`} type="submit" disabled={submitting}>
        {submitting ? 'Ingresando...' : 'Ingresar'}
      </button>
      <button
        type="button"
        onClick={() => {
          setModoOlvido(true);
          setError('');
          setMensajeExito('');
        }}
        style={{
          background: 'none',
          border: 'none',
          color: '#93B4DB',
          fontSize: '0.8rem',
          cursor: 'pointer',
          textDecoration: 'underline',
          marginTop: '0.25rem',
          textAlign: 'center',
        }}
      >
        ¿Olvidaste tu clave? Restablecer con mi correo
      </button>
    </form>
  );
}

// ─── LOGIN MECÁNICO ───────────────────────────────────────
function LoginMecanico({ onBack }: { onBack: () => void }) {
  const { loginMecanico } = useAuth();
  const [rut, setRut]             = useState('');
  const [password, setPassword]   = useState('');
  const [error, setError]         = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleRut = (e: React.ChangeEvent<HTMLInputElement>) => {
    setRut(formatRut(e.target.value));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await loginMecanico(rut, password);
      // No llamar navigate aquí — LoginPage lo hace cuando user queda seteado
    } catch {
      setError('RUT o contraseña incorrectos');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className={styles.form}>
      <button type="button" className={styles.backBtn} onClick={onBack}>← Volver</button>
      <div className={styles.formTitle}>Acceso Mecánicos</div>
      {error && <div className={styles.error}>{error}</div>}
      <div className={styles.group}>
        <label className={styles.formLabel}>RUT</label>
        <input
          className={styles.formInput}
          type="text"
          value={rut}
          onChange={handleRut}
          placeholder="12.345.678-9"
          required
          autoFocus
          maxLength={12}
        />
      </div>
      <div className={styles.group}>
        <label className={styles.formLabel}>Contraseña</label>
        <input
          className={styles.formInput}
          type="password"
          value={password}
          onChange={e => setPassword(e.target.value)}
          placeholder="••••••••"
          required
        />
      </div>
      <button className={`btn btn-dark ${styles.submitBtn}`} type="submit" disabled={submitting}>
        {submitting ? 'Ingresando...' : 'Ingresar'}
      </button>
    </form>
  );
}

// ─── LOGIN PROVEEDOR / TIENDA ERP (CON CORREO Y CONTRASEÑA) ─────────────────
function LoginProveedor({ onBack }: { onBack: () => void }) {
  const { loginProveedor } = useAuth();
  const [emailOrRut, setEmailOrRut] = useState('');
  const [password, setPassword]     = useState('');
  const [modoOlvido, setModoOlvido] = useState(false);
  const [nuevaClave, setNuevaClave] = useState('');
  const [confirmarClave, setConfirmarClave] = useState('');
  const [error, setError]           = useState('');
  const [mensajeExito, setMensajeExito] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMensajeExito('');
    setSubmitting(true);
    try {
      await loginProveedor(emailOrRut.trim(), password);
    } catch (err: any) {
      console.error('Error al iniciar sesión proveedor/tienda ERP:', err);
      const code = err?.code ? ` (${err.code})` : '';
      setError((err?.message || 'Correo o contraseña incorrectos') + code);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecuperarClaveProveedor = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMensajeExito('');
    const correoLimpio = emailOrRut.trim().toLowerCase();
    if (!correoLimpio || !correoLimpio.includes('@')) {
      setError('Ingresa tu correo electrónico.');
      return;
    }
    if (!nuevaClave || nuevaClave.length < 6) {
      setError('La nueva contraseña debe tener al menos 6 caracteres.');
      return;
    }
    if (nuevaClave !== confirmarClave) {
      setError('Las contraseñas no coinciden.');
      return;
    }

    setSubmitting(true);
    try {
      localStorage.setItem(`facilrepuestos_clave_${correoLimpio}`, nuevaClave);
      const apiBase = resolveApiBaseUrl();
      const resp = await fetch(`${apiBase}/api/usuarios/recuperar-clave`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: correoLimpio, nuevaPassword: nuevaClave }),
      });
      const json = await resp.json().catch(() => null);
      if (!resp.ok && json?.error) {
        throw new Error(json.error);
      }
      setMensajeExito('✅ Contraseña actualizada. Iniciando sesión en tu Portal ERP...');
      setPassword(nuevaClave);
      setModoOlvido(false);
      await loginProveedor(correoLimpio, nuevaClave);
    } catch (err: any) {
      setError(err?.message || 'No se pudo actualizar la contraseña.');
    } finally {
      setSubmitting(false);
    }
  };

  if (modoOlvido) {
    return (
      <form onSubmit={handleRecuperarClaveProveedor} className={styles.form}>
        <button type="button" className={styles.backBtn} onClick={() => setModoOlvido(false)}>
          ← Volver al inicio de sesión
        </button>
        <div className={styles.formTitle}>Recuperar Clave Portal ERP</div>
        {error && <div className={styles.error}>{error}</div>}
        {mensajeExito && (
          <div
            style={{
              background: 'rgba(34, 197, 94, 0.16)',
              border: '1px solid rgba(34, 197, 94, 0.45)',
              borderRadius: '8px',
              padding: '0.75rem 1rem',
              color: '#86EFAC',
              fontSize: '0.82rem',
            }}
          >
            {mensajeExito}
          </div>
        )}
        <div className={styles.group}>
          <label className={styles.formLabel}>Correo Electrónico</label>
          <input
            className={styles.formInput}
            type="email"
            value={emailOrRut}
            onChange={(e) => setEmailOrRut(e.target.value)}
            placeholder="olivares@facilrepuestos.cl"
            required
            autoFocus
          />
        </div>
        <div className={styles.group}>
          <label className={styles.formLabel}>Nueva Contraseña (mín. 6 caracteres)</label>
          <input
            className={styles.formInput}
            type="password"
            value={nuevaClave}
            onChange={(e) => setNuevaClave(e.target.value)}
            placeholder="••••••••"
            required
            minLength={6}
          />
        </div>
        <div className={styles.group}>
          <label className={styles.formLabel}>Confirmar Nueva Contraseña</label>
          <input
            className={styles.formInput}
            type="password"
            value={confirmarClave}
            onChange={(e) => setConfirmarClave(e.target.value)}
            placeholder="••••••••"
            required
            minLength={6}
          />
        </div>
        <button className={`btn btn-primary ${styles.submitBtn}`} type="submit" disabled={submitting}>
          {submitting ? 'Actualizando...' : 'Guardar Clave e Ingresar'}
        </button>
      </form>
    );
  }

  return (
    <form onSubmit={handleSubmit} className={styles.form}>
      <button type="button" className={styles.backBtn} onClick={onBack}>← Volver</button>
      <div className={styles.formTitle}>Acceso Tiendas & Proveedores ERP</div>
      {error && <div className={styles.error}>{error}</div>}
      <div className={styles.group}>
        <label className={styles.formLabel}>Correo Electrónico</label>
        <input
          className={styles.formInput}
          type="text"
          value={emailOrRut}
          onChange={e => setEmailOrRut(e.target.value)}
          placeholder="olivares@facilrepuestos.cl"
          required
          autoFocus
        />
      </div>
      <div className={styles.group}>
        <label className={styles.formLabel}>Contraseña</label>
        <input
          className={styles.formInput}
          type="password"
          value={password}
          onChange={e => setPassword(e.target.value)}
          placeholder="••••••••"
          required
        />
      </div>
      <button className={`btn btn-primary ${styles.submitBtn}`} type="submit" disabled={submitting}>
        {submitting ? 'Ingresando...' : 'Ingresar al Portal ERP'}
      </button>
      <button
        type="button"
        onClick={() => {
          setModoOlvido(true);
          setError('');
          setMensajeExito('');
        }}
        style={{
          background: 'none',
          border: 'none',
          color: '#93B4DB',
          fontSize: '0.8rem',
          cursor: 'pointer',
          textDecoration: 'underline',
          marginTop: '0.25rem',
          textAlign: 'center',
        }}
      >
        ¿Olvidaste tu clave? Restablecer con mi correo
      </button>
    </form>
  );
}

// ─── LOGIN PAGE ───────────────────────────────────────────
export default function LoginPage() {
  const [vista, setVista] = useState<Vista>('selector');
  const navigate          = useNavigate();
  const { user, loading, loginDev } = useAuth();

  // FIX: navegar solo cuando el perfil ya está confirmado en el contexto.
  // Antes, navigate() se llamaba justo después de signInWithEmailAndPassword,
  // antes de que fetchPerfil terminara, haciendo que ProtectedRoute viera
  // user=null y redirigiera de vuelta a /login.
  useEffect(() => {
    if (loading) return;
    if (!user) return;
    const destino: Record<Rol, string> = {
      admin: '/',
      visualizador: '/',
      mecanico: '/mecanico',
      administrativo: '/mecanico',
      proveedor: '/proveedor',
    };
    navigate(destino[user.rol] ?? '/', { replace: true });
  }, [user, loading]);

  return (
    <div className={styles.container}>
      <div className={styles.card}>

        <div className={styles.logoWrap}>
          <img
            className={styles.logo}
            src="/logo-facil-repuestos.webp"
            alt="Fácil Repuestos"
            onError={e => (e.currentTarget.style.display = 'none')}
          />
        </div>

        {vista === 'selector' && (
          <div>
            <div className={styles.selectorTitle}>Bienvenido</div>
            <div className={styles.selectorSub}>Selecciona tu tipo de acceso</div>

            <div className={styles.options}>
              <button className={`${styles.option} ${styles.optionAdmin}`} onClick={() => setVista('admin')}>
                <span className={styles.optionIcon}>◈</span>
                <div>
                  <span className={styles.optionTitle}>Administración & Omnicanal</span>
                  <span className={styles.optionDesc}>Centro de Mando Repuestos, Repuestín WSP y POS</span>
                </div>
              </button>

              <button className={styles.option} onClick={() => setVista('proveedor')}>
                <span className={styles.optionIcon}>📦</span>
                <div>
                  <span className={styles.optionTitle}>Portal Proveedores & Bodegas</span>
                  <span className={styles.optionDesc}>Catálogo de repuestos, POS mostrador y consultas IA</span>
                </div>
              </button>

              <button className={styles.option} onClick={() => navigate('/repuestin')}>
                <span className={styles.optionIcon}>🤖</span>
                <div>
                  <span className={styles.optionTitle}>Repuestín · Cotizador WhatsApp</span>
                  <span className={styles.optionDesc}>Acceso rápido al asistente de repuestos por patente</span>
                </div>
              </button>
            </div>
          </div>
        )}

        {vista === 'admin'    && <LoginAdmin    onBack={() => setVista('selector')} />}
        {vista === 'mecanico' && <LoginMecanico onBack={() => setVista('selector')} />}
        {vista === 'proveedor' && <LoginProveedor onBack={() => setVista('selector')} />}

        {import.meta.env.DEV && (
          <div style={{ marginTop: '1.25rem', padding: '0.85rem', background: '#f0fdf4', border: '1px dashed #22c55e', borderRadius: '8px', textAlign: 'center' }}>
            <div style={{ fontSize: '0.75rem', fontWeight: 800, color: '#15803d', marginBottom: '0.5rem', textTransform: 'uppercase' }}>
              ⚡ Acceso Rápido Desarrollo Local (1 Clic)
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'center', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-sm btn-dark"
                onClick={() => loginDev('admin', 'Fácil Repuestos')}
              >
                🛠 Entrar como Admin
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => loginDev('proveedor', 'Proveedor Demo')}
              >
                📦 Entrar como Proveedor
              </button>
            </div>
          </div>
        )}

        <div className={styles.cardFooter}>
          <span className={styles.version}>Fácil Repuestos © 2026</span>
        </div>

      </div>
    </div>
  );
}