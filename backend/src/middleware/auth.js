const jwt = require('jsonwebtoken')

function verifyAccessToken(req, res, next) {
  const header = req.headers.authorization
  if (!header?.startsWith('Bearer ')) return res.status(401).json({ error: 'Not authenticated' })
  const token = header.slice(7)
  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET)
    next()
  } catch {
    return res.status(401).json({ error: 'Token expired or invalid' })
  }
}

function requireRole(...roles) {
  const allowed = roles.flat()
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated' })
    if (!allowed.includes(req.user.role)) {
      return res.status(403).json({ error: `Requires role: ${allowed.join(' or ')}` })
    }
    next()
  }
}

// Permission checks read the user's current access from the database (cached
// briefly), so changes an Admin makes apply on the next request — no re-login.
const { PrismaClient } = require('@prisma/client')
const { effectivePermissions } = require('../lib/permissions')
const prisma = new PrismaClient()
const CACHE_MS = 15000
const cache = new Map() // userId → { at, user }
const orgCache = new Map() // orgId → { at, active }

const SUSPENDED = { error: 'This store’s account is suspended. Contact PackTrack support.', code: 'ORG_SUSPENDED' }

// Whether a store may use the app. A suspended store is locked out within
// CACHE_MS of the super admin suspending it.
async function orgActive(orgId) {
  const hit = orgCache.get(orgId)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.active
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { status: true } })
  const active = !!org && org.status === 'ACTIVE'
  orgCache.set(orgId, { at: Date.now(), active })
  return active
}
function forgetOrg(id) { orgCache.delete(id) }

// Ensures the user belongs to an active org — blocks SUPER_ADMIN from
// org-scoped routes, and everyone in a suspended store.
async function requireOrg(req, res, next) {
  if (!req.user?.orgId) return res.status(403).json({ error: 'Organization context required' })
  try {
    if (!(await orgActive(req.user.orgId))) return res.status(403).json(SUSPENDED)
    next()
  } catch (e) { next(e) }
}

async function currentUser(id) {
  const hit = cache.get(id)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.user
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, role: true, active: true, permissions: true, orgId: true } })
  cache.set(id, { at: Date.now(), user })
  return user
}
function forgetUser(id) { cache.delete(id) }

// requirePermission('a', 'b') — allowed if the user has ANY of the keys.
// Also requires a store: SUPER_ADMIN (no orgId) is refused like requireOrg.
function requirePermission(...keys) {
  const wanted = keys.flat()
  return async (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated' })
    if (!req.user.orgId) return res.status(403).json({ error: 'Organization context required' })
    try {
      if (!(await orgActive(req.user.orgId))) return res.status(403).json(SUSPENDED)
      const user = await currentUser(req.user.id)
      if (!user || !user.active || user.orgId !== req.user.orgId) return res.status(401).json({ error: 'User not found' })
      const perms = effectivePermissions(user)
      if (!wanted.some((k) => perms.includes(k))) return res.status(403).json({ error: 'You don’t have access to this. Ask an admin.' })
      req.perms = perms
      next()
    } catch (e) { next(e) }
  }
}

module.exports = { verifyAccessToken, requireRole, requireOrg, requirePermission, forgetUser, forgetOrg, orgActive, SUSPENDED }
