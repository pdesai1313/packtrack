import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { getAdminStats, getStores, createStore } from '../api/admin'

const th = 'px-3 py-2 text-xs font-semibold uppercase tracking-wide'
const td = 'px-3 py-2'

function errorText(err) {
  return err?.response?.data?.error || 'Something went wrong. Try again.'
}

function Stat({ label, value }) {
  return (
    <div className="card">
      <p className="text-xs text-gray-500">{label}</p>
      <p className="text-2xl font-bold text-gray-900 mt-1">{value ?? '—'}</p>
    </div>
  )
}

function StatusBadge({ status }) {
  return status === 'ACTIVE'
    ? <span className="badge-green">Active</span>
    : <span className="badge-red">Suspended</span>
}

const EMPTY = { name: '', adminName: '', adminEmail: '', adminPassword: '' }

function NewStoreForm({ onClose }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [form, setForm] = useState(EMPTY)
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const create = useMutation({
    mutationFn: createStore,
    onSuccess: (store) => {
      qc.invalidateQueries({ queryKey: ['admin'] })
      navigate(`/admin/stores/${store.id}`, { state: { created: true } })
    },
  })

  return (
    <form
      className="card space-y-4"
      onSubmit={(e) => { e.preventDefault(); create.mutate(form) }}
    >
      <div>
        <h2 className="font-semibold text-gray-900">New store</h2>
        <p className="text-xs text-gray-500">Creates the store and its first admin login. Share the email and password with the store owner — they can add their own staff in Settings.</p>
      </div>
      <div className="grid sm:grid-cols-2 gap-4">
        <div className="sm:col-span-2">
          <label className="label">Store name</label>
          <input className="input" value={form.name} onChange={set('name')} placeholder="Main Street Market" required />
        </div>
        <div>
          <label className="label">Admin name</label>
          <input className="input" value={form.adminName} onChange={set('adminName')} placeholder="Store owner" required />
        </div>
        <div>
          <label className="label">Admin email (their login)</label>
          <input className="input" type="email" value={form.adminEmail} onChange={set('adminEmail')} placeholder="owner@example.com" required />
        </div>
        <div>
          <label className="label">Temporary password</label>
          <input className="input" type="text" autoComplete="new-password" value={form.adminPassword} onChange={set('adminPassword')} minLength={8} placeholder="At least 8 characters" required />
        </div>
      </div>
      {create.isError && <p className="text-xs text-red-600">{errorText(create.error)}</p>}
      <div className="flex gap-2">
        <button type="submit" className="btn-primary" disabled={create.isPending}>
          {create.isPending ? 'Creating…' : 'Create store'}
        </button>
        <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
      </div>
    </form>
  )
}

export default function AdminStores() {
  const [adding, setAdding] = useState(false)
  const stats  = useQuery({ queryKey: ['admin', 'stats'],  queryFn: getAdminStats })
  const stores = useQuery({ queryKey: ['admin', 'stores'], queryFn: getStores })

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold text-gray-900">Stores</h1>
          <p className="text-xs text-gray-500">Every store using PackTrack and its logins.</p>
        </div>
        {!adding && <button className="btn-primary" onClick={() => setAdding(true)}>+ New store</button>}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Stat label="Stores"    value={stats.data?.totalOrgs} />
        <Stat label="Active"    value={stats.data?.activeOrgs} />
        <Stat label="Suspended" value={stats.data?.suspendedOrgs} />
        <Stat label="Users"     value={stats.data?.totalUsers} />
      </div>

      {adding && <NewStoreForm onClose={() => setAdding(false)} />}

      <div className="card p-0 overflow-x-auto">
        {stores.isLoading ? (
          <p className="p-4 text-sm text-gray-400">Loading…</p>
        ) : stores.isError ? (
          <p className="p-4 text-sm text-red-600">{errorText(stores.error)}</p>
        ) : stores.data.length === 0 ? (
          <p className="p-4 text-sm text-gray-500">No stores yet. Create the first one.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b border-gray-200 text-gray-600">
              <tr>
                <th className={`${th} text-left`}>Store</th>
                <th className={`${th} text-left`}>Status</th>
                <th className={`${th} text-right`}>Users</th>
                <th className={`${th} text-right`}>Packs</th>
                <th className={`${th} text-right`}>Shifts</th>
                <th className={`${th} text-left`}>Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {stores.data.map((s) => (
                <tr key={s.id} className="hover:bg-gray-50">
                  <td className={td}>
                    <Link to={`/admin/stores/${s.id}`} className="font-medium text-blue-600 hover:underline">{s.name}</Link>
                  </td>
                  <td className={td}><StatusBadge status={s.status} /></td>
                  <td className={`${td} text-right tabular-nums`}>{s._count.users}</td>
                  <td className={`${td} text-right tabular-nums`}>{s._count.packs}</td>
                  <td className={`${td} text-right tabular-nums`}>{s._count.shifts}</td>
                  <td className={`${td} text-gray-500`}>{new Date(s.createdAt).toLocaleDateString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
