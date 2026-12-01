import { getAuth } from 'firebase/auth';
import { resolveApiBaseUrl } from '../contexts/AuthContext';

const API_ORIGIN = resolveApiBaseUrl().replace(/\/+$/, '');
const BASE_URL = `${API_ORIGIN}/api`;

// Obtiene el token del usuario autenticado (prioriza sesión real de Firebase; usa dev-token solo si no hay sesión Firebase en DEV)
async function getAuthHeaders(): Promise<Record<string, string>> {
  try {
    const auth = getAuth();
    const user = auth.currentUser;
    if (user) {
      const token = await user.getIdToken();
      return { Authorization: `Bearer ${token}` };
    }
    const storedAdmin = localStorage.getItem('facilrepuestos_dev_user');
    if (storedAdmin || import.meta.env.DEV) {
      const devStored =
        storedAdmin ||
        JSON.stringify({
          uid: 'dev-admin-local',
          email: 'admin@facilrepuestos.cl',
          rol: 'admin',
          nombre: 'Administrador',
          apellido: 'Local',
        });
      const encoded = btoa(unescape(encodeURIComponent(devStored)));
      return { Authorization: `Bearer dev-token:${encoded}` };
    }
    return {};
  } catch {
    return {};
  }
}

async function request<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const authHeaders = await getAuthHeaders();
  const response = await fetch(`${BASE_URL}${endpoint}`, {
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
      ...options?.headers,
    },
    ...options,
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.error || 'Error en la petición');
  }

  return data;
}

export const api = {
  get:    <T>(endpoint: string) => request<T>(endpoint),
  post:   <T>(endpoint: string, body: unknown) => request<T>(endpoint, { method: 'POST',   body: JSON.stringify(body) }),
  put:    <T>(endpoint: string, body: unknown) => request<T>(endpoint, { method: 'PUT',    body: JSON.stringify(body) }),
  delete: <T>(endpoint: string)                => request<T>(endpoint, { method: 'DELETE' }),
};
