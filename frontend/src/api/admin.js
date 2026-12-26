import api from './axios'

// Super admin only: stores and their logins.
export const getAdminStats   = ()           => api.get('/admin/stats').then((r) => r.data)
export const getStores       = ()           => api.get('/admin/orgs').then((r) => r.data)
export const getStore        = (id)         => api.get(`/admin/orgs/${id}`).then((r) => r.data)
export const createStore     = (data)       => api.post('/admin/orgs', data).then((r) => r.data)
export const updateStore     = (id, data)   => api.put(`/admin/orgs/${id}`, data).then((r) => r.data)
export const createStoreUser = (orgId, data) => api.post(`/admin/orgs/${orgId}/users`, data).then((r) => r.data)
export const updateStoreUser = (id, data)   => api.put(`/admin/users/${id}`, data).then((r) => r.data)
