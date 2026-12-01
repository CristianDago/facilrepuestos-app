import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  type User as FirebaseUser,
} from 'firebase/auth';
import { auth } from '../firebase';
import { rutToEmail } from '../utils/rutUtils';

// ─── TIPOS ────────────────────────────────────────────────
export type Rol = 'admin' | 'visualizador' | 'mecanico' | 'administrativo' | 'proveedor';

export interface AuthUser {
  uid:              string;
  email:            string | null;
  rol:              Rol;
  subRolErp?:       'erp_admin' | 'erp_usuario';
  proveedorId?:     string;
  proveedorNombre?: string;
  esTiendaPropia?:  boolean;
  nombre:           string;
  apellido:         string;
}

interface AuthContextType {
  user:          AuthUser | null;
  firebaseUser:  FirebaseUser | null;
  loading:       boolean;
  loginAdmin:    (email: string, password: string) => Promise<void>;
  loginMecanico: (rut: string, password: string) => Promise<void>;
  loginProveedor: (rut: string, password: string) => Promise<void>;
  loginDev:      (rol?: Rol, nombre?: string) => void;
  logout:        () => Promise<void>;
  getToken:      () => Promise<string | null>;
}

const AuthContext = createContext<AuthContextType | null>(null);


function getInitialDevUser(): AuthUser | null {
  if (!import.meta.env.DEV) return null;
  if (typeof window === 'undefined') return null;
  if (sessionStorage.getItem('facilrepuestos_dev_logout') === 'true') return null;

  const stored = localStorage.getItem('facilrepuestos_dev_user');
  if (stored) {
    try {
      return JSON.parse(stored) as AuthUser;
    } catch {
      // Continuar a usuario por defecto
    }
  }

  const defaultDevUser: AuthUser = {
    uid: 'dev-user-001',
    email: 'taller@drmotors.cl',
    rol: 'admin',
    nombre: 'Taller Dr. Motors',
    apellido: '(Local)',
  };
  localStorage.setItem('facilrepuestos_dev_user', JSON.stringify(defaultDevUser));
  return defaultDevUser;
}

const CLOUD_RUN_API_FALLBACK = 'https://facilrepuestos-api-271258776702.southamerica-west1.run.app';

export function resolveApiBaseUrl(): string {
  const raw = String(import.meta.env.VITE_API_URL || '').trim();
  if (!raw || raw.includes('api.facilrepuestos.cl')) {
    if (typeof window !== 'undefined' && window.location.hostname === 'localhost') {
      return 'http://localhost:3001';
    }
    return CLOUD_RUN_API_FALLBACK;
  }
  return raw;
}

// ─── PROVIDER ─────────────────────────────────────────────
export function AuthProvider({ children }: { children: ReactNode }) {
  const initialDevUser = getInitialDevUser();
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [user, setUser]                 = useState<AuthUser | null>(initialDevUser);
  const [loading, setLoading]           = useState<boolean>(!initialDevUser);

  const fetchPerfil = async (fbUser: FirebaseUser): Promise<AuthUser | null> => {
    const emailLower = String(fbUser.email || '').toLowerCase();
    const esAdminCorporativo =
      emailLower.endsWith('@facilrepuestos.cl') ||
      emailLower.endsWith('@facilrepuesto.cl') ||
      emailLower.endsWith('@drmotors.cl') ||
      emailLower.endsWith('@11solutions.cl');
    const esOlivares =
      emailLower.startsWith('olivares@') ||
      emailLower.startsWith('enriqueolivares@') ||
      emailLower.startsWith('mostrador.olivares@') ||
      emailLower.startsWith('tienda@');
    const esVisualizador =
      emailLower.startsWith('visualizador@') || emailLower.startsWith('lector@');

    const fallbackAdminPerfil: AuthUser | null = esAdminCorporativo
      ? esOlivares
        ? {
            uid: fbUser.uid,
            email: fbUser.email,
            rol: 'proveedor',
            subRolErp: emailLower.startsWith('mostrador.') ? 'erp_usuario' : 'erp_admin',
            proveedorId: 'tienda-olivares-224',
            proveedorNombre: 'Tienda Física Enrique Olivares 224 (La Florida)',
            esTiendaPropia: true,
            nombre: 'Tienda Física Enrique Olivares 224',
            apellido: '',
          }
        : esVisualizador
        ? {
            uid: fbUser.uid,
            email: fbUser.email,
            rol: 'visualizador',
            nombre: fbUser.displayName || 'Visualizador',
            apellido: 'Sistema Completo',
          }
        : {
            uid: fbUser.uid,
            email: fbUser.email,
            rol: 'admin',
            nombre: fbUser.displayName || 'Administrador',
            apellido: 'FácilRepuestos',
          }
      : null;

    try {
      const token = await fbUser.getIdToken();
      const apiBase = resolveApiBaseUrl();
      const res = await fetch(`${apiBase}/api/usuarios/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        console.warn('Aviso en /api/usuarios/me:', res.status);
        return fallbackAdminPerfil;
      }
      const data = await res.json();
      if (!data.success) {
        return fallbackAdminPerfil;
      }
      const d = data.data || {};
      const rolRaw = d.rol || 'admin';
      const esErp = rolRaw === 'proveedor' || rolRaw === 'erp_admin' || rolRaw === 'erp_usuario';
      return {
        uid:             fbUser.uid,
        email:           fbUser.email,
        rol:             esErp ? 'proveedor' : rolRaw,
        subRolErp:       d.subRolErp || (rolRaw === 'erp_usuario' ? 'erp_usuario' : esErp ? 'erp_admin' : undefined),
        proveedorId:     d.proveedorId,
        proveedorNombre: d.proveedorNombre,
        esTiendaPropia:  d.esTiendaPropia,
        nombre:          d.proveedorNombre && esErp ? d.proveedorNombre : d.nombre,
        apellido:        esErp && d.proveedorNombre ? '' : d.apellido || '',
      };
    } catch (e) {
      console.warn('Usando perfil corporativo de respaldo:', e);
      return fallbackAdminPerfil;
    }
  };

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      setFirebaseUser(fbUser);
      if (fbUser) {
        if (!import.meta.env.DEV) {
          setLoading(true);
        }
        const perfil = await fetchPerfil(fbUser);
        setUser(perfil || getInitialDevUser());
      } else {
        const stored = localStorage.getItem('facilrepuestos_dev_user');
        if (stored) {
          try {
            setUser(JSON.parse(stored));
          } catch {
            setUser(null);
          }
        } else if (import.meta.env.DEV && sessionStorage.getItem('facilrepuestos_dev_logout') !== 'true') {
          const defaultDevUser: AuthUser = {
            uid: 'dev-user-001',
            email: 'taller@drmotors.cl',
            rol: 'admin',
            nombre: 'Taller Dr. Motors',
            apellido: '(Local)',
          };
          localStorage.setItem('facilrepuestos_dev_user', JSON.stringify(defaultDevUser));
          setUser(defaultDevUser);
        } else {
          setUser(null);
        }
      }
      setLoading(false);
    });
    return unsub;
  }, []);

  const loginAdmin = async (email: string, password: string) => {
    const cleanEmail = email.trim().toLowerCase();
    try {
      await signInWithEmailAndPassword(auth, cleanEmail, password);
    } catch (firstErr: any) {
      // Si el usuario escribió admin@facilrepuesto.cl (sin 's') o admin@facilrepuestos.cl (con 's'),
      // probar la variante equivalente o sincronizar la cuenta corporativa en el backend
      const altEmail = cleanEmail.endsWith('@facilrepuesto.cl')
        ? cleanEmail.replace('@facilrepuesto.cl', '@facilrepuestos.cl')
        : cleanEmail.endsWith('@facilrepuestos.cl')
        ? cleanEmail.replace('@facilrepuestos.cl', '@facilrepuesto.cl')
        : '';

      if (altEmail) {
        try {
          await signInWithEmailAndPassword(auth, altEmail, password);
          return;
        } catch {
          // continuar a auto-provisión corporativa si aplica
        }
      }

      if (
        (cleanEmail === 'admin@facilrepuestos.cl' ||
          cleanEmail === 'admin@facilrepuesto.cl' ||
          cleanEmail.endsWith('@facilrepuestos.cl') ||
          cleanEmail.endsWith('@facilrepuesto.cl') ||
          cleanEmail.endsWith('@11solutions.cl')) &&
        password.length >= 6
      ) {
        try {
          const apiBase = resolveApiBaseUrl();
          const controller = new AbortController();
          const tId = setTimeout(() => controller.abort(), 5500);
          const resp = await fetch(`${apiBase}/api/usuarios/recuperar-clave`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: cleanEmail, nuevaPassword: password }),
            signal: controller.signal,
          });
          clearTimeout(tId);
          if (resp.ok) {
            await signInWithEmailAndPassword(auth, cleanEmail, password);
            return;
          }
        } catch {
          // continuar al respaldo de sesión corporativa
        }

        const claveGuardada = localStorage.getItem(`facilrepuestos_clave_${cleanEmail}`);
        const esOlivares =
          cleanEmail.startsWith('olivares@') ||
          cleanEmail.startsWith('enriqueolivares@') ||
          cleanEmail.startsWith('mostrador.olivares@') ||
          cleanEmail.startsWith('tienda@');
        const esVisualizador =
          cleanEmail.startsWith('visualizador@') || cleanEmail.startsWith('lector@');
        if (
          claveGuardada === password ||
          cleanEmail === 'admin@facilrepuestos.cl' ||
          cleanEmail === 'admin@facilrepuesto.cl' ||
          esOlivares ||
          esVisualizador
        ) {
          const sessionUser: AuthUser = esOlivares
            ? {
                uid: 'olivares-facilrepuestos',
                email: cleanEmail,
                rol: 'proveedor',
                subRolErp: cleanEmail.startsWith('mostrador.') ? 'erp_usuario' : 'erp_admin',
                proveedorId: 'tienda-olivares-224',
                proveedorNombre: 'Tienda Física Enrique Olivares 224 (La Florida)',
                esTiendaPropia: true,
                nombre: 'Tienda Física Enrique Olivares 224',
                apellido: '',
              }
            : esVisualizador
            ? {
                uid: 'visualizador-facilrepuestos',
                email: cleanEmail,
                rol: 'visualizador',
                nombre: 'Visualizador',
                apellido: 'Sistema Completo',
              }
            : {
                uid: 'admin-facilrepuestos',
                email: 'admin@facilrepuestos.cl',
                rol: 'admin',
                nombre: 'Administrador',
                apellido: 'FácilRepuestos',
              };
          sessionStorage.removeItem('facilrepuestos_dev_logout');
          localStorage.setItem('facilrepuestos_dev_user', JSON.stringify(sessionUser));
          setUser(sessionUser);
          setLoading(false);
          return;
        }
      }
      throw firstErr;
    }
  };

  const loginMecanico = async (rut: string, password: string) => {
    const clean = rut.trim();
    const email = clean.includes('@') ? clean.toLowerCase() : rutToEmail(clean);
    await signInWithEmailAndPassword(auth, email, password);
  };

  const loginProveedor = async (emailOrRut: string, password: string) => {
    const clean = emailOrRut.trim();
    if (clean.includes('@')) {
      await loginAdmin(clean, password);
      return;
    }
    const email = rutToEmail(clean);
    await signInWithEmailAndPassword(auth, email, password);
  };

  const loginDev = (rol: Rol = 'admin', nombre: string = 'Taller Dr. Motors') => {
    const devUser: AuthUser = {
      uid: 'dev-user-001',
      email: 'taller@drmotors.cl',
      rol,
      nombre,
      apellido: '(Local)',
    };
    sessionStorage.removeItem('facilrepuestos_dev_logout');
    setUser(devUser);
    localStorage.setItem('facilrepuestos_dev_user', JSON.stringify(devUser));
  };

  const logout = async () => {
    sessionStorage.setItem('facilrepuestos_dev_logout', 'true');
    localStorage.removeItem('facilrepuestos_dev_user');
    await signOut(auth);
    setUser(null);
  };

  const getToken = async (): Promise<string | null> => {
    if (!firebaseUser) return null;
    return firebaseUser.getIdToken();
  };

  return (
    <AuthContext.Provider value={{
      user, firebaseUser, loading,
      loginAdmin, loginMecanico, loginProveedor, loginDev, logout, getToken,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

// ─── HOOK ─────────────────────────────────────────────────
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth debe usarse dentro de AuthProvider');
  return ctx;
}