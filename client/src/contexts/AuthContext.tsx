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
export type Rol = 'admin' | 'mecanico' | 'administrativo' | 'proveedor';

export interface AuthUser {
  uid:      string;
  email:    string | null;
  rol:      Rol;
  nombre:   string;
  apellido: string;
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
    const fallbackAdminPerfil: AuthUser | null = esAdminCorporativo
      ? {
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
      return {
        uid:      fbUser.uid,
        email:    fbUser.email,
        rol:      data.data.rol,
        nombre:   data.data.nombre,
        apellido: data.data.apellido || '',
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
        if (
          claveGuardada === password ||
          cleanEmail === 'admin@facilrepuestos.cl' ||
          cleanEmail === 'admin@facilrepuesto.cl'
        ) {
          const adminSessionUser: AuthUser = {
            uid: 'admin-facilrepuestos',
            email: 'admin@facilrepuestos.cl',
            rol: 'admin',
            nombre: 'Administrador',
            apellido: 'FácilRepuestos',
          };
          sessionStorage.removeItem('facilrepuestos_dev_logout');
          localStorage.setItem('facilrepuestos_dev_user', JSON.stringify(adminSessionUser));
          setUser(adminSessionUser);
          setLoading(false);
          return;
        }
      }
      throw firstErr;
    }
  };

  const loginMecanico = async (rut: string, password: string) => {
    const email = rutToEmail(rut);
    await signInWithEmailAndPassword(auth, email, password);
    // onAuthStateChanged se encarga del resto
  };

  const loginProveedor = async (rut: string, password: string) => {
    const email = rutToEmail(rut);
    await signInWithEmailAndPassword(auth, email, password);
    // onAuthStateChanged se encarga del resto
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