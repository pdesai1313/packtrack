import { useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { getStore, updateStore, createStoreUser, updateStoreUser } from '../api/admin'

const th = 'px-3 py-2 text-xs font-semibold uppercase tracking-wide'
const td = 'px-3 py-2'
const ROLES = ['ADMIN', 'REVIEWER', 'OPERATOR']
const ROLE_LABEL = { ADMIN: 'Admin', REVIEWER: 'Reviewer', OPERATOR: 'Operator' }

function errorText(err) {
  return err?.response?.data?.error || 'Something went wrong. Try again.'
}

function StoreHeader({ store }) {
  const qc = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(store.name)
  const save = useMutation({
    mutationFn: (data) => updateStore(store.id, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['admin'] }); setEditing(false) },
  })
  const suspended = store.status !== 'ACTIVE'

  function toggleStatus() {
    const msg = suspended
      ? `Reactivate ${store.name}? Its users will be able to sign in again.`
      : `Suspend ${store.name}? Everyone in this store will be signed out and blocked until you reactivate it. Their data is kept.`
    if (window.confirm(msg)) save.mutate({ status: suspended ? 'ACTIVE' : 'SUSPENDED' })
  }

  return (
    <div className="card space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        {editing ? (
          <form className="flex gap-2 flex-1 min-w-[16rem]" onSubmit={(e) => { e.preventDefault(); save.mutate({ name }) }}>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
            <button className="btn-primary btn-sm" disabled={save.isPending}>Save</button>
            <button type="button" className="btn-secondary btn-sm" onClick={() => { setEditing(false); setName(store.name) }}>Cancel</button>
          </form>
        ) : (
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-bold text-gray-900">{store.name}</h1>
              {suspended ? <span className="badge-red">Suspended</span> : <span className="badge-green">Active</span>}
            </div>
            <p className="text-xs text-gray-500">
              Created {new Date(store.createdAt).toLocaleDateString()} · {store._count.packs} packs · {store._count.shifts} shifts
            </p>
          </div>
        )}
        {!editing && (
          <div className="flex gap-2">
            <button className="btn-secondary btn-sm" onClick={() => setEditing(true)}>Rename</button>
            <button className={suspended ? 'btn-primary btn-sm' : 'btn-danger btn-sm'} onClick={toggleStatus} disabled={save.isPending}>
              {suspended ? 'Reactivate store' : 'Suspend store'}
            </button>
          </div>
        )}
      </div>
      {save.isError && <p className="text-xs text-red-600">{errorText(save.error)}</p>}
    </div>
  )
}

const EMPTY_USER = { name: '', email: '', password: '', role: 'OPERATOR' }

function AddUserForm({ storeId, onClose }) {
  const qc = useQueryClient()
  const [form, setForm] = useState(EMPTY_USER)
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const add = useMutation({
    mutationFn: (data) => createStoreUser(storeId, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['admin'] }); onClose() },
  })
  return (
    <form className="border-t border-gray-100 p-4 space-y-3 bg-gray-50" onSubmit={(e) => { e.preventDefault(); add.mutate(form) }}>
      <div className="grid sm:grid-cols-4 gap-3">
        <div>
          <label className="label">Name</label>
          <input className="input" value={form.name} onChange={set('name')} required />
        </div>
        <div>
          <label className="label">Email (login)</label>
          <input className="input" type="email" value={form.email} onChange={set('email')} required />
        </div>
        <div>
          <label className="label">Temporary password</label>
          <input className="input" type="text" autoComplete="new-password" minLength={8} value={form.password} onChange={set('password')} placeholder="At least 8 characters" required />
        </div>
        <div>
          <label className="label">Role</label>
          <select className="input" value={form.role} onChange={set('role')}>
            {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </select>
        </div>
      </div>
      {add.isError && <p className="text-xs text-red-600">{errorText(add.error)}</p>}
      <div className="flex gap-2">
        <button className="btn-primary btn-sm" disabled={add.isPending}>{add.isPending ? 'Adding…' : 'Add user'}</button>
        <button type="button" className="btn-secondary btn-sm" onClick={onClose}>Cancel</button>
      </div>
    </form>
  )
}

function UserRow({ user }) {
  const qc = useQueryClient()
  const [resetting, setResetting] = useState(false)
  const [password, setPassword] = useState('')
  const [notice, setNotice] = useState('')
  const save = useMutation({
    mutationFn: (data) => updateStoreUser(user.id, data),
    onSuccess: (_, data) => {
      qc.invalidateQueries({ queryKey: ['admin'] })
      if (data.password) { setResetting(false); setPassword(''); setNotice('Password reset') }
    },
  })

  return (
    <>
      <tr className={user.active ? '' : 'text-gray-400'}>
        <td className={td}>
          <p className="font-medium">{user.name}</p>
          <p className="text-xs text-gray-500">{user.email}</p>
        </td>
        <td className={td}>
          <select
            className="input py-1 w-32"
            value={user.role}
            disabled={save.isPending}
            onChange={(e) => save.mutate({ role: e.target.value })}
          >
            {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </select>
        </td>
        <td className={td}>{user.active ? <span className="badge-green">Active</span> : <span className="badge-gray">Deactivated</span>}</td>
        <td className={`${td} text-right whitespace-nowrap`}>
          <div className="flex justify-end gap-2">
            <button className="btn-secondary btn-sm" onClick={() => { setResetting((v) => !v); setNotice('') }}>Reset password</button>
            <button
              className="btn-secondary btn-sm"
              disabled={save.isPending}
              onClick={() => save.mutate({ active: !user.active })}
            >
              {user.active ? 'Deactivate' : 'Activate'}
            </button>
          </div>
        </td>
      </tr>
      {(resetting || save.isError || notice) && (
        <tr>
          <td colSpan={4} className="px-3 pb-3">
            {resetting && (
              <form className="flex flex-wrap gap-2 items-center" onSubmit={(e) => { e.preventDefault(); save.mutate({ password }) }}>
                <input className="input w-64" type="text" autoComplete="new-password" minLength={8} required placeholder="New temporary password (8+ characters)" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
                <button className="btn-primary btn-sm" disabled={save.isPending}>Set password</button>
                <button type="button" className="btn-secondary btn-sm" onClick={() => { setResetting(false); setPassword('') }}>Cancel</button>
              </form>
            )}
            {save.isError && <p className="text-xs text-red-600 mt-1">{errorText(save.error)}</p>}
            {notice && !resetting && <p className="text-xs text-green-600">{notice} — share the new password with {user.name}.</p>}
          </td>
        </tr>
      )}
    </>
  )
}

export default function AdminStore() {
  const { id } = useParams()
  const location = useLocation()
  const [adding, setAdding] = useState(false)
  const store = useQuery({ queryKey: ['admin', 'store', id], queryFn: () => getStore(id) })

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <Link to="/admin" className="text-xs text-blue-600 hover:underline">← All stores</Link>

      {store.isLoading ? (
        <p className="text-sm text-gray-400">Loading…</p>
      ) : store.isError ? (
        <p className="text-sm text-red-600">{errorText(store.error)}</p>
      ) : (
        <>
          {location.state?.created && (
            <div className="bg-green-50 border border-green-200 rounded-lg px-3 py-2.5 text-xs text-green-700">
              Store created. Share the admin’s email and temporary password with them — they sign in at this site and can add their own staff in Settings.
            </div>
          )}
          <StoreHeader key={store.data.updatedAt} store={store.data} />

          <div className="card p-0 overflow-x-auto">
            <div className="flex items-center justify-between p-4">
              <div>
                <h2 className="font-semibold text-gray-900">Users</h2>
                <p className="text-xs text-gray-500">Logins for this store. A store always keeps at least one active admin.</p>
              </div>
              {!adding && <button className="btn-primary btn-sm" onClick={() => setAdding(true)}>+ Add user</button>}
            </div>
            {adding && <AddUserForm storeId={store.data.id} onClose={() => setAdding(false)} />}
            <table className="w-full text-sm">
              <thead className="bg-gray-50 border-y border-gray-200 text-gray-600">
                <tr>
                  <th className={`${th} text-left`}>User</th>
                  <th className={`${th} text-left`}>Role</th>
                  <th className={`${th} text-left`}>Status</th>
                  <th className={`${th} text-right`}></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {store.data.users.map((u) => <UserRow key={u.id} user={u} />)}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}
