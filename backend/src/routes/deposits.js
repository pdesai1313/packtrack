const express = require('express')
const { z } = require('zod')
const { PrismaClient } = require('@prisma/client')
const { verifyAccessToken, requirePermission } = require('../middleware/auth')
const { applyDayDeltas } = require('./reports')
const { audit } = require('../lib/audit')

// Bank deposits (Reports → Bank Deposits), lottery only:
//   • Weeks run Sunday–Saturday; deposits are scheduled on Saturday and made
//     the following week.
//   • Lottery deposit = lottery Actual COH, Sunday–Saturday (the Sales &
//     Reconciliation tab's figure, same math) − ATM money set aside that week.
//   • ATM money belongs to the week containing the date the admin picks.
//   • Deposits are marked by hand with the date deposited.

const router = express.Router()
const prisma = new PrismaClient()
const admin = [verifyAccessToken, requirePermission('reports.deposits')]

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const MAX_WEEKS = 52

function shiftDate(date, days) {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}
const weekStartOf = (date) => shiftDate(date, -new Date(`${date}T00:00:00Z`).getUTCDay())
const r2 = (n) => Math.round(n * 100) / 100

async function weekFigures(orgId, weekStart) {
  const weekEnd = shiftDate(weekStart, 6)

  // Committed shifts, day deltas applied exactly as Reports does.
  const shifts = applyDayDeltas(await prisma.shift.findMany({
    where: { orgId, date: { gte: weekStart, lte: weekEnd }, status: 'CLOSED' },
    orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, date: true, createdAt: true, onlineSale: true, onlineCash: true, instantCash: true, atm: true, actualCashOnHand: true },
  }))
  const lotteryCOH = r2(shifts.reduce((t, s) => t + (s.actualCashOnHand ?? 0), 0))
  const lotteryDays = new Set(shifts.filter((s) => s.actualCashOnHand != null).map((s) => s.date)).size

  const atm = await prisma.atmFeed.findMany({ where: { orgId, weekStart }, orderBy: [{ date: 'asc' }, { id: 'asc' }] })
  const atmTotal = r2(atm.reduce((t, a) => t + a.amount, 0))

  return {
    weekStart, weekEnd,
    lottery: { amount: r2(lotteryCOH - atmTotal), cashOnHand: lotteryCOH, atmTotal, daysWithData: lotteryDays },
    atm,
  }
}

// GET /api/deposits?today=YYYY-MM-DD → weeks from the store's first shift
// (at most MAX_WEEKS back) to the week containing `today`, newest first.
router.get('/', ...admin, async (req, res) => {
  const { orgId } = req.user
  const today = DATE.safeParse(req.query.today).success ? req.query.today : new Date().toISOString().slice(0, 10)
  const current = weekStartOf(today)
  const first = await prisma.shift.findFirst({ where: { orgId }, orderBy: { date: 'asc' }, select: { date: true } })
  const floor = shiftDate(current, -7 * (MAX_WEEKS - 1))
  const firstWeek = first ? weekStartOf(first.date) : current
  const from = firstWeek > floor ? firstWeek : floor
  const starts = []
  for (let w = current; w >= from; w = shiftDate(w, -7)) starts.push(w)

  const marks = await prisma.bankDeposit.findMany({ where: { orgId, weekStart: { in: starts }, kind: 'LOTTERY' } })
  const weeks = []
  for (const w of starts) {
    const f = await weekFigures(orgId, w)
    weeks.push({
      ...f,
      complete: today >= f.weekEnd, // Saturday reached — deposit can be scheduled
      lottery: { ...f.lottery, deposit: marks.find((m) => m.weekStart === w) || null },
    })
  }
  res.json({ today, weeks })
})

// ── ATM money ────────────────────────────────────────────────────────────────

async function ownFeed(orgId, id) {
  return prisma.atmFeed.findFirst({ where: { id, orgId } })
}

router.post('/atm', ...admin, async (req, res) => {
  const { orgId } = req.user
  const r = z.object({ date: DATE, amount: z.number().positive().max(100000) }).safeParse(req.body)
  if (!r.success) return res.status(400).json({ error: r.error.flatten() })
  const feed = await prisma.atmFeed.create({
    data: { orgId, date: r.data.date, weekStart: weekStartOf(r.data.date), amount: r2(r.data.amount), createdById: req.user.id },
  })
  await audit(prisma, req.user.id, orgId, 'CREATE', 'DEPOSIT', feed.id, `ATM money $${feed.amount.toFixed(2)} set aside ${feed.date} (week of ${feed.weekStart})`)
  res.status(201).json(feed)
})

router.put('/atm/:id', ...admin, async (req, res) => {
  const { orgId } = req.user
  const id = parseInt(req.params.id, 10)
  const r = z.object({ fedDate: DATE.nullable().optional(), amount: z.number().positive().max(100000).optional(), date: DATE.optional() }).safeParse(req.body)
  if (!r.success) return res.status(400).json({ error: r.error.flatten() })
  if (!(await ownFeed(orgId, id))) return res.status(404).json({ error: 'ATM entry not found' })
  const data = { ...r.data }
  if (data.date) data.weekStart = weekStartOf(data.date)
  if (data.amount) data.amount = r2(data.amount)
  const feed = await prisma.atmFeed.update({ where: { id }, data })
  const what = r.data.fedDate ? `marked fed ${r.data.fedDate}` : r.data.fedDate === null ? 'fed date cleared' : 'updated'
  await audit(prisma, req.user.id, orgId, 'UPDATE', 'DEPOSIT', id, `ATM money $${feed.amount.toFixed(2)} (${feed.date}) ${what}`)
  res.json(feed)
})

router.delete('/atm/:id', ...admin, async (req, res) => {
  const { orgId } = req.user
  const id = parseInt(req.params.id, 10)
  const feed = await ownFeed(orgId, id)
  if (!feed) return res.status(404).json({ error: 'ATM entry not found' })
  await prisma.atmFeed.delete({ where: { id } })
  await audit(prisma, req.user.id, orgId, 'DELETE', 'DEPOSIT', id, `Removed ATM money $${feed.amount.toFixed(2)} (${feed.date})`)
  res.json({ status: 'ok' })
})

// ── Deposit marks ────────────────────────────────────────────────────────────

router.post('/mark', ...admin, async (req, res) => {
  const { orgId } = req.user
  const r = z.object({ weekStart: DATE, kind: z.literal('LOTTERY').default('LOTTERY'), depositedOn: DATE }).safeParse(req.body)
  if (!r.success) return res.status(400).json({ error: r.error.flatten() })
  const { weekStart, kind, depositedOn } = r.data
  if (weekStartOf(weekStart) !== weekStart) return res.status(400).json({ error: 'weekStart must be a Sunday' })
  const f = await weekFigures(orgId, weekStart)
  const amountAtMark = f.lottery.amount
  const mark = await prisma.bankDeposit.upsert({
    where: { orgId_weekStart_kind: { orgId, weekStart, kind } },
    update: { depositedOn, amountAtMark, markedById: req.user.id },
    create: { orgId, weekStart, kind, depositedOn, amountAtMark, markedById: req.user.id },
  })
  await audit(prisma, req.user.id, orgId, 'UPDATE', 'DEPOSIT', mark.id,
    `Lottery deposit for week of ${weekStart} marked deposited ${depositedOn} ($${amountAtMark.toFixed(2)})`)
  res.json(mark)
})

router.delete('/mark/:id', ...admin, async (req, res) => {
  const { orgId } = req.user
  const id = parseInt(req.params.id, 10)
  const mark = await prisma.bankDeposit.findFirst({ where: { id, orgId } })
  if (!mark) return res.status(404).json({ error: 'Deposit mark not found' })
  await prisma.bankDeposit.delete({ where: { id } })
  await audit(prisma, req.user.id, orgId, 'UPDATE', 'DEPOSIT', id, `Undid lottery deposit mark for week of ${mark.weekStart}`)
  res.json({ status: 'ok' })
})

module.exports = router
module.exports.weekStartOf = weekStartOf
