const express = require('express')
const bcrypt = require('bcryptjs')
const { z } = require('zod')
const { PrismaClient } = require('@prisma/client')
const { verifyAccessToken, requireRole, requireOrg, forgetUser } = require('../middleware/auth')
const { GRANTABLE, GRANTABLE_KEYS, ADMIN_ONLY, ROLE_DEFAULTS, effectivePermissions, parseStored } = require('../lib/permissions')
const { audit } = require('../lib/audit')

const router = express.Router()
const prisma = new PrismaClient()

const createUserSchema = z.object({
  name:     z.string().min(1),
  email:    z.string().email(),
  password: z.string().min(6),
  role:     z.enum(['ADMIN', 'REVIEWER', 'OPERATOR']),
})

// Each user comes back with their effective permissions and whether they are
// on their role's defaults (customAccess = false) or a per-user selection.
router.get('/', verifyAccessToken, requireOrg, requireRole('ADMIN'), async (req, res) => {
  const users = await prisma.user.findMany({
    where:   { orgId: req.user.orgId },
    select:  { id: true, name: true, email: true, role: true, active: true, createdAt: true, permissions: true },
    orderBy: { createdAt: 'asc' },
  })
  res.json(users.map(({ permissions, ...u }) => ({ ...u, permissions: effectivePermissions({ ...u, permissions }), customAccess: parseStored(permissions) != null })))
})

// The permission catalogue, for the access editor.
router.get('/permissions', verifyAccessToken, requireOrg, requireRole('ADMIN'), (req, res) => {
  res.json({ grantable: GRANTABLE, adminOnly: ADMIN_ONLY, roleDefaults: ROLE_DEFAULTS })
})

router.post('/', verifyAccessToken, requireOrg, requireRole('ADMIN'), async (req, res) => {
  const result = createUserSchema.safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.flatten() })

  const { name, email, password, role } = result.data
  const existing = await prisma.user.findUnique({ where: { email } })
  if (existing) return res.status(409).json({ error: 'Email already registered' })

  const passwordHash = await bcrypt.hash(password, 10)
  const user = await prisma.user.create({
    data:   { name, email, passwordHash, role, orgId: req.user.orgId, emailVerified: true },
    select: { id: true, name: true, email: true, role: true, active: true, createdAt: true },
  })
  await audit(prisma, req.user.id, req.user.orgId, 'CREATE', 'USER', user.id, `Created user ${user.name} (${user.email}) — role: ${user.role}`)
  res.status(201).json(user)
})

router.put('/:id', verifyAccessToken, requireOrg, requireRole('ADMIN'), async (req, res) => {
  const id = parseInt(req.params.id, 10)

  const existing = await prisma.user.findFirst({ where: { id, orgId: req.user.orgId } })
  if (!existing) return res.status(404).json({ error: 'User not found' })

  const schema = z.object({
    name:     z.string().min(1).optional(),
    role:     z.enum(['ADMIN', 'REVIEWER', 'OPERATOR']).optional(),
    active:   z.boolean().optional(),
    password: z.string().min(6).optional(),
    // Array of grantable keys, or null to go back to the role's defaults.
    permissions: z.array(z.enum(GRANTABLE_KEYS)).nullable().optional(),
  })
  const result = schema.safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.flatten() })

  const data = { ...result.data }
  // Never leave the store without an active admin.
  if ((data.role && data.role !== 'ADMIN') || data.active === false) {
    if (existing.role === 'ADMIN') {
      const otherAdmins = await prisma.user.count({ where: { orgId: req.user.orgId, role: 'ADMIN', active: true, id: { not: id } } })
      if (otherAdmins === 0) return res.status(400).json({ error: 'There must be at least one active admin' })
    }
  }
  if (data.permissions !== undefined) data.permissions = data.permissions === null ? null : JSON.stringify([...new Set(data.permissions)])
  if (data.password) {
    data.passwordHash = await bcrypt.hash(data.password, 10)
    delete data.password
  }

  const user = await prisma.user.update({
    where:  { id },
    data,
    select: { id: true, name: true, email: true, role: true, active: true },
  })

  const changes = []
  if (result.data.role)             changes.push(`role → ${result.data.role}`)
  if (result.data.active === false) changes.push('deactivated')
  if (result.data.active === true)  changes.push('activated')
  if (result.data.name)             changes.push(`name → ${result.data.name}`)
  if (result.data.password)         changes.push('password changed')
  if (result.data.permissions !== undefined) {
    const label = (k) => (GRANTABLE.find((p) => p.key === k) || { label: k }).label
    const was = effectivePermissions(existing)
    const now = effectivePermissions({ ...existing, ...data })
    const granted = now.filter((k) => !was.includes(k)).map(label)
    const removed = was.filter((k) => !now.includes(k)).map(label)
    if (result.data.permissions === null) changes.push('access reset to role defaults')
    if (granted.length) changes.push(`granted ${granted.join(', ')}`)
    if (removed.length) changes.push(`removed ${removed.join(', ')}`)
  }
  forgetUser(id) // access changes apply on the user's next request
  await audit(prisma, req.user.id, req.user.orgId, 'UPDATE', 'USER', id, `Updated user ${user.name}${changes.length ? ': ' + changes.join('; ') : ''}`)
  const fresh = await prisma.user.findUnique({ where: { id } })
  res.json({ ...user, permissions: effectivePermissions(fresh), customAccess: parseStored(fresh.permissions) != null })
})

module.exports = router
