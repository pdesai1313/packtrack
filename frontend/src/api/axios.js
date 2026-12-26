import axios from 'axios'

// In production set VITE_API_URL to your backend (e.g. https://easylotto.onrender.com/api)
// In dev (vite proxy or local backend) leave it unset to use the relative /api path
const baseURL = import.meta.env.VITE_API_URL || '/api'
const api = axios.create({ baseURL })

export function getAccessToken() { return localStorage.getItem('accessToken') }
export function setTokens(access, refresh) {
  localStorage.setItem('accessToken', access)
  localStorage.setItem('refreshToken', refresh)
}
export function clearTokens() {
  localStorage.removeItem('accessToken')
  localStorage.removeItem('refreshToken')
}

// Attach token to every request
api.interceptors.request.use((config) => {
  const token = getAccessToken()
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

let isRefreshing = false
let failedQueue = []

function processQueue(error) {
  failedQueue.forEach((p) => (error ? p.reject(error) : p.resolve()))
  failedQueue = []
}

// The super admin suspended this store: sign out and say why.
function isSuspended(error) {
  return error?.response?.status === 403 && error.response.data?.code === 'ORG_SUSPENDED'
}
function signOutSuspended() {
  clearTokens()
  window.location.href = '/login?suspended=1'
}

api.interceptors.response.use(
  (res) => res,
  async (error) => {
    const original = error.config
    if (isSuspended(error) && !original.url.startsWith('/auth/login')) {
      signOutSuspended()
      return Promise.reject(error)
    }
    if (error.response?.status === 401 && !original._retry && !original.url.startsWith('/auth/')) {
      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject })
        }).then(() => api(original)).catch((e) => Promise.reject(e))
      }

      original._retry = true
      isRefreshing = true

      try {
        const refreshToken = localStorage.getItem('refreshToken')
        const { data } = await axios.post(`${baseURL}/auth/refresh`, { refreshToken })
        setTokens(data.accessToken, data.refreshToken)
        processQueue(null)
        return api(original)
      } catch (refreshError) {
        processQueue(refreshError)
        if (isSuspended(refreshError)) { signOutSuspended(); return Promise.reject(refreshError) }
        clearTokens()
        window.location.href = '/login'
        return Promise.reject(refreshError)
      } finally {
        isRefreshing = false
      }
    }
    return Promise.reject(error)
  }
)

export default api
