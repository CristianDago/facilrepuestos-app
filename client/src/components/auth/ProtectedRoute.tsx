import { Navigate } from 'react-router-dom';
import { useAuth, type Rol } from '../../contexts/AuthContext';
import styles from './ProtectedRoute.module.css';

interface Props {
  children: React.ReactNode;
  roles?: Rol[];
}

export default function ProtectedRoute({ children, roles }: Props) {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className={styles.loadingWrap}>
        <div className={styles.loadingBox}>
          <div className={styles.loadingIcon}>⚙</div>
          <div>Verificando sesión...</div>
        </div>
      </div>
    );
  }

  if (!user) return <Navigate to="/login" replace />;

  const tienePermiso =
    !roles ||
    roles.includes(user.rol) ||
    (roles.includes('admin') && user.rol === 'visualizador');

  if (!tienePermiso) {
    const rutaPorRol =
      user.rol === 'proveedor'
        ? '/proveedor'
        : user.rol === 'mecanico' || user.rol === 'administrativo'
        ? '/mecanico'
        : '/';
    return <Navigate to={rutaPorRol} replace />;
  }

  return <>{children}</>;
}