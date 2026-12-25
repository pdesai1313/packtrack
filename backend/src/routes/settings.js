const express = require('express')
const { z } = require('zod')
const { PrismaClient } = require('@prisma/client')
const { verifyAccessToken, requireRole, requireOrg } = require('../middleware/auth')
const { DUMMY_BARCODES } = require('../lib/barcode')

const router = express.Router()
const prisma = new PrismaClient()

// Every role can read settings, so secrets are stripped here. The Mass
// Lottery password and session token never leave the server through this
// route (the Commission module has its own endpoints).
function publicSettings(s) {
  // eslint-disable-next-line no-unused-vars
  const { lotteryPasswordEnc, lotteryToken, lotteryTokenExpiresAt, ...rest } = s
  return rest
}

router.get('/', verifyAccessToken, requireOrg, async (req, res) => {
  const settings = await prisma.orgSettings.upsert({
    where:  { orgId: req.user.orgId },
    update: {},
    create: { orgId: req.user.orgId, toleranceTickets: 2 },
  })
  res.json(publicSettings(settings))
})

// Empty-bin dummies: the four printable game-000 cards plus any registered in
// Settings. Readable by every role — Live Scan tags dummy scans with it.
router.get('/dummies', verifyAccessToken, requireOrg, async (req, res) => {
  const row = await prisma.orgSettings.findUnique({ where: { orgId: req.user.orgId }, select: { dummyBooks: true } })
  let registered = []
  try { registered = JSON.parse(row?.dummyBooks || '[]') } catch { registered = [] }
  res.json({ builtIn: DUMMY_BARCODES, registered })
})

router.put('/', verifyAccessToken, requireOrg, requireRole('ADMIN'), async (req, res) => {
  const schema = z.object({
    toleranceTickets: z.number().int().min(0).max(100).optional(),
    ticketOrder:      z.enum(['DESCENDING', 'ASCENDING']).optional(),
    dummyBooks: z.array(z.object({
      key:   z.string().regex(/^\d{10}$/),
      label: z.string().trim().max(60).optional().default(''),
    })).max(50).optional(),
  })
  const result = schema.safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.flatten() })

  const data = { ...result.data }
  if (data.dummyBooks) data.dummyBooks = JSON.stringify(data.dummyBooks)
  const settings = await prisma.orgSettings.upsert({
    where:  { orgId: req.user.orgId },
    update: data,
    create: { orgId: req.user.orgId, toleranceTickets: 2, ...data },
  })
  res.json(publicSettings(settings))
})

module.exports = router
module.exports.publicSettings = publicSettings
