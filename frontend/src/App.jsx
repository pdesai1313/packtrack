import { Routes, Route, Navigate, useParams } from 'react-router-dom'
import { useAuth } from './context/AuthContext'
import ProtectedRoute from './components/ProtectedRoute'
import Layout from './components/Layout'

import Login          from './pages/Login'
import ForgotPassword from './pages/ForgotPassword'
import ResetPassword  from './pages/ResetPassword'

import Dashboard         from './pages/Dashboard'
import Shifts            from './pages/Shifts'
import LiveScan          from './pages/LiveScan'
import Exceptions        from './pages/Exceptions'
import PackManagement    from './pages/PackManagement'
import Settings          from './pages/Settings'
import Reports           from './pages/Reports'
import AuditLog          from './pages/AuditLog'
import LotteryCommission from './pages/LotteryCommission'
import DummyBarcodes     from './pages/DummyBarcodes'
import AdminStores       from './pages/AdminStores'
import AdminStore        from './pages/AdminStore'

// The old standalone commit page now lives on the scan page as a dialog.
// Keep old links and bookmarks working.
function CommitRedirect() {
  const { id } = useParams()
  return <Navigate to={`/shifts/${id}/scan?commit=1`} replace />
}

function AuthRedirect() {
  const { user, isLoading } = useAuth()
  if (isLoading) return null
  if (!user) return <Navigate to="/login" replace />
  return <Navigate to={user.role === 'SUPER_ADMIN' ? '/admin' : '/dashboard'} replace />
}

export default function App() {
  return (
    <Routes>
      {/* Public auth routes */}
      <Route path="/login"           element={<Login />} />
      {/* Public sign-up is closed — the super admin creates stores. */}
      <Route path="/signup"          element={<Navigate to="/login" replace />} />
      <Route path="/verify-email"    element={<Navigate to="/login" replace />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password"  element={<ResetPassword />} />

      {/* Root redirect */}
      <Route path="/" element={<AuthRedirect />} />

      {/* Protected app routes */}
      <Route path="/dashboard"             element={<ProtectedRoute><Layout><Dashboard /></Layout></ProtectedRoute>} />
      <Route path="/shifts"                element={<ProtectedRoute perm="shifts"><Layout><Shifts /></Layout></ProtectedRoute>} />
      <Route path="/shifts/:id/scan"       element={<ProtectedRoute perm="shifts"><Layout><LiveScan /></Layout></ProtectedRoute>} />
      <Route path="/shifts/:id/commit"     element={<CommitRedirect />} />
      <Route path="/shifts/:id/exceptions" element={<ProtectedRoute perm="shift.commit"><Layout><Exceptions /></Layout></ProtectedRoute>} />
      <Route path="/packs"                 element={<ProtectedRoute perm="packs"><Layout><PackManagement /></Layout></ProtectedRoute>} />
      <Route path="/dummy-barcodes"        element={<ProtectedRoute perm="shifts"><Layout><DummyBarcodes /></Layout></ProtectedRoute>} />
      <Route path="/settings"              element={<ProtectedRoute admin><Layout><Settings /></Layout></ProtectedRoute>} />
      <Route path="/reports"               element={<ProtectedRoute perm={['reports.sales', 'reports.activated', 'reports.settlement', 'reports.deposits']}><Layout><Reports /></Layout></ProtectedRoute>} />
      <Route path="/audit"                 element={<ProtectedRoute perm="audit"><Layout><AuditLog /></Layout></ProtectedRoute>} />
      <Route path="/lottery"               element={<ProtectedRoute perm="commission"><Layout><LotteryCommission /></Layout></ProtectedRoute>} />

      {/* Super admin: stores and their logins */}
      <Route path="/admin"            element={<ProtectedRoute superAdmin><Layout><AdminStores /></Layout></ProtectedRoute>} />
      <Route path="/admin/stores/:id" element={<ProtectedRoute superAdmin><Layout><AdminStore /></Layout></ProtectedRoute>} />

      {/* User management lives in Settings; keep old links working. */}
      <Route path="/users" element={<Navigate to="/settings" replace />} />
      <Route path="/daily" element={<Navigate to="/reports" replace />} />

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
