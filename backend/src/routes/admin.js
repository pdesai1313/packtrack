const express = require('express')
const bcrypt = require('bcryptjs')
const crypto = require('crypto')
const { z } = require('zod')
const { PrismaClient } = require('@prisma/client')
const { verifyAccessToken, requireRole, forgetUser, forgetOrg } = require('../middleware/auth')
const { publicSettings } = require('./settings')
const { effectivePermissions } = require('../lib/permissions')
const { audit } = require('../lib/audit')

const router = express.Router()
const prisma = new PrismaClient()

// All routes here require SUPER_ADMIN — no requireOrg (super admin has no orgId).
// Stores and their logins are created here; there is no public sign-up.
router.use(verifyAccessToken, requireRole('SUPER_ADMIN'))

const ROLES = ['ADMIN', 'REVIEWER', 'OPERATOR']
const USER_SELECT = { id: true, name: true, email: true, role: true, active: true, emailVerified: true, createdAt: true }

function parseId(v) {
  const n = parseInt(v, 10)
  return Number.isInteger(n) && n > 0 ? n : null
}

function toSlug(str) {
  return str.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim().replace(/\s+/g, '-').replace(/-+/g, '-').slice(0, 50) || 'store'
}

async function uniqueSlug(base) {
  const slug = toSlug(base)
  if (!(await prisma.organization.findUnique({ where: { slug } }))) return slug
  for (let i = 2; i <= 99; i++) {
    const candidate = `${slug}-${i}`
    if (!(await prisma.organization.findUnique({ where: { slug: candidate } }))) return candidate
  }
  return `${slug}-${crypto.randomBytes(3).toString('hex')}`
}

const emailField    = z.string().trim().toLowerCase().email()
const passwordField = z.string().min(8, 'Password must be at least 8 characters')

async function emailTaken(email) {
  return !!(await prisma.user.findUnique({ where: { email } }))
}

// A store must always keep at least one active admin.
async function wouldRemoveLastAdmin(user, change) {
  if (user.role !== 'ADMIN' || !user.active) return false
  const demoted = change.role && change.role !== 'ADMIN'
  if (!demoted && change.active !== false) return false
  const others = await prisma.user.count({ where: { orgId: user.orgId, role: 'ADMIN', active: true, id: { not: user.id } } })
  return others === 0
}

// GET /api/admin/stats
router.get('/stats', async (req, res) => {
  const [totalOrgs, activeOrgs, totalUsers, totalShifts] = await Promise.all([
    prisma.organization.count(),
    prisma.organization.count({ where: { status: 'ACTIVE' } }),
    prisma.user.count({ where: { role: { not: 'SUPER_ADMIN' } } }),
    prisma.shift.count(),
  ])
  res.json({ totalOrgs, activeOrgs, suspendedOrgs: totalOrgs - activeOrgs, totalUsers, totalShifts })
})

// GET /api/admin/orgs
router.get('/orgs', async (req, res) => {
  const orgs = await prisma.organization.findMany({
    include: { _count: { select: { users: true, shifts: true, packs: true } } },
    orderBy: { createdAt: 'desc' },
  })
  res.json(orgs)
})

// POST /api/admin/orgs — create a store together with its first admin login.
router.post('/orgs', async (req, res) => {
  const schema = z.object({
    name:          z.string().trim().min(1, 'Store name is required').max(100),
    adminName:     z.string().trim().min(1, 'Admin name is required'),
    adminEmail:    emailField,
    adminPassword: passwordField,
  })
  const result = schema.safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.issues[0].message })
  const { name, adminName, adminEmail, adminPassword } = result.data

  if (await emailTaken(adminEmail)) return res.status(409).json({ error: 'That email is already used by another login' })

  const slug = await uniqueSlug(name)
  const passwordHash = await bcrypt.hash(adminPassword, 10)
  const { org, admin } = await prisma.$transaction(async (tx) => {
    const org = await tx.organization.create({ data: { name, slug } })
    await tx.orgSettings.create({ data: { orgId: org.id } })
    const admin = await tx.user.create({
      data: { name: adminName, email: adminEmail, passwordHash, role: 'ADMIN', orgId: org.id, emailVerified: true },
      select: USER_SELECT,
    })
    return { org, admin }
  })
  await audit(prisma, req.user.id, org.id, 'CREATE', 'ORGANIZATION', org.id, `Super admin created store "${name}" with admin ${adminEmail}`)
  res.status(201).json({ ...org, users: [admin] })
})

// GET /api/admin/orgs/:id
router.get('/orgs/:id', async (req, res) => {
  const id = parseId(req.params.id)
  if (!id) return res.status(400).json({ error: 'Invalid store id' })
  const org = await prisma.organization.findUnique({
    where: { id },
    include: {
      users:    { select: USER_SELECT, orderBy: [{ active: 'desc' }, { name: 'asc' }] },
      settings: true,
      _count:   { select: { shifts: true, packs: true, packSales: true } },
    },
  })
  if (!org) return res.status(404).json({ error: 'Store not found' })
  // Never send a store's lottery portal password or session to the client.
  res.json({ ...org, settings: org.settings ? publicSettings(org.settings) : null })
})

// PUT /api/admin/orgs/:id — rename, suspend or reactivate a store.
router.put('/orgs/:id', async (req, res) => {
  const id = parseId(req.params.id)
  if (!id) return res.status(400).json({ error: 'Invalid store id' })
  const schema = z.object({
    name:   z.string().trim().min(1, 'Store name is required').max(100).optional(),
    status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  })
  const result = schema.safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.issues[0].message })
  const data = result.data
  if (!data.name && !data.status) return res.status(400).json({ error: 'Nothing to change' })

  const org = await prisma.organization.findUnique({ where: { id } })
  if (!org) return res.status(404).json({ error: 'Store not found' })

  const updated = await prisma.organization.update({ where: { id }, data })
  forgetOrg(id) // suspension applies on the store's next request

  const changes = []
  if (data.name && data.name !== org.name) changes.push(`renamed "${org.name}" → "${data.name}"`)
  if (data.status && data.status !== org.status) changes.push(data.status === 'SUSPENDED' ? 'suspended the store' : 'reactivated the store')
  if (changes.length) await audit(prisma, req.user.id, id, 'UPDATE', 'ORGANIZATION', id, `Super admin ${changes.join('; ')}`)
  res.json(updated)
})

// POST /api/admin/orgs/:id/users — add a login to a store.
router.post('/orgs/:id/users', async (req, res) => {
  const orgId = parseId(req.params.id)
  if (!orgId) return res.status(400).json({ error: 'Invalid store id' })
  const schema = z.object({
    name:     z.string().trim().min(1, 'Name is required'),
    email:    emailField,
    password: passwordField,
    role:     z.enum(ROLES),
  })
  const result = schema.safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.issues[0].message })
  const { name, email, password, role } = result.data

  if (!(await prisma.organization.findUnique({ where: { id: orgId } }))) return res.status(404).json({ error: 'Store not found' })
  if (await emailTaken(email)) return res.status(409).json({ error: 'That email is already used by another login' })

  const user = await prisma.user.create({
    data: { name, email, passwordHash: await bcrypt.hash(password, 10), role, orgId, emailVerified: true },
    select: USER_SELECT,
  })
  await audit(prisma, req.user.id, orgId, 'CREATE', 'USER', user.id, `Super admin created user ${name} (${role})`)
  res.status(201).json(user)
})

// PUT /api/admin/users/:id — edit, deactivate or reset the password of any store login.
router.put('/users/:id', async (req, res) => {
  const id = parseId(req.params.id)
  if (!id) return res.status(400).json({ error: 'Invalid user id' })
  const schema = z.object({
    name:     z.string().trim().min(1, 'Name is required').optional(),
    role:     z.enum(ROLES).optional(),
    active:   z.boolean().optional(),
    password: passwordField.optional(),
  })
  const result = schema.safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.issues[0].message })
  const change = result.data

  const existing = await prisma.user.findUnique({ where: { id } })
  // Super admin logins are not managed here — only store users.
  if (!existing || !existing.orgId) return res.status(404).json({ error: 'User not found' })
  if (await wouldRemoveLastAdmin(existing, change)) {
    return res.status(400).json({ error: 'A store must keep at least one active admin' })
  }

  const data = { ...change }
  if (data.password) {
    data.passwordHash = await bcrypt.hash(data.password, 10)
    delete data.password
  }
  const user = await prisma.user.update({ where: { id }, data, select: USER_SELECT })
  forgetUser(id)

  const changes = []
  if (change.name && change.name !== existing.name) changes.push(`name → ${change.name}`)
  if (change.role && change.role !== existing.role) changes.push(`role → ${change.role}`)
  if (change.active === false && existing.active) changes.push('deactivated')
  if (change.active === true && !existing.active) changes.push('activated')
  if (change.password) changes.push('password reset')
  if (changes.length) await audit(prisma, req.user.id, existing.orgId, 'UPDATE', 'USER', id, `Super admin updated user ${user.name}: ${changes.join('; ')}`)
  res.json({ ...user, permissions: effectivePermissions({ ...existing, ...data }) })
})

module.exports = router
