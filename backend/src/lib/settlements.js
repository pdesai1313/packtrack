const { getSession, fetchSettledPacks, latestWeekEnding, addDays, LotteryError } = require('./lottery')
const { parseTicketBarcode, isDummy } = require('./barcode')

// Instant settlements, built 2026-12-05.
//
// The portal publishes each week's settled books on the Sunday after the week
// (Sun–Sat) ends. We store every book once — settled is permanent — and track
// which weeks were fetched. A week counts as final once it was fetched on the
// Monday after it ended or later; until then it is re-fetched (throttled), so
// data that appears during Sunday is picked up.

const BACKFILL_WEEKS = 12
const AUTO_GAP_MS = 30 * 60 * 1000

// Per store: the in-flight sync and when the last automatic one started.
const running = new Map()   // orgId → Promise
const lastAuto = new Map()  // orgId → ms

const keyOf = (game, pack) => `${game}${pack}`
const isFinal = (weekEnd, fetchedAt) => new Date(fetchedAt).getTime() >= Date.parse(`${addDays(weekEnd, 2)}T00:00:00Z`)

async function withSession(prisma, orgId, fn) {
  let session = await getSession(prisma, orgId)
  try {
    return await fn(session)
  } catch (e) {
    if (!(e instanceof LotteryError) || e.status !== 401) throw e
    session = await getSession(prisma, orgId, { forceRefresh: true })
    return fn(session)
  }
}

async function storeWeek(prisma, orgId, weekEnd, rows) {
  await prisma.$transaction(async (tx) => {
    for (const r of rows) {
      await tx.settledPack.upsert({
        where: { orgId_gameNumber_packNumber: { orgId, gameNumber: r.gameNumber, packNumber: r.packNumber } },
        update: { ...r, weekEnd, fetchedAt: new Date() },
        create: { ...r, orgId, weekEnd },
      })
    }
    await tx.settlementWeek.upsert({
      where: { orgId_weekEnd: { orgId, weekEnd } },
      update: { count: rows.length, fetchedAt: new Date() },
      create: { orgId, weekEnd, count: rows.length, fetchedAt: new Date() },
    })
  }, { timeout: 60000 })
}

// Fetch any week in the last BACKFILL_WEEKS that is missing or not final.
// force: also re-fetch the two latest weeks (the Refresh button).
// Automatic calls are throttled; concurrent calls share one run.
async function syncSettlements(prisma, orgId, { force = false } = {}) {
  if (running.has(orgId)) return running.get(orgId)
  if (!force && Date.now() - (lastAuto.get(orgId) || 0) < AUTO_GAP_MS) return { skipped: true }
  lastAuto.set(orgId, Date.now())

  const run = (async () => {
    const latest = latestWeekEnding()
    const weeks = Array.from({ length: BACKFILL_WEEKS }, (_, i) => addDays(latest, -7 * i))
    const known = Object.fromEntries((await prisma.settlementWeek.findMany({ where: { orgId, weekEnd: { in: weeks } } })).map((w) => [w.weekEnd, w]))
    const due = weeks.filter((w, i) => !known[w] || !isFinal(w, known[w].fetchedAt) || (force && i < 2))
    if (!due.length) return { weeks: 0, books: 0 }

    let books = 0
    await withSession(prisma, orgId, async (session) => {
      for (const w of due) {
        const rows = await fetchSettledPacks(session, w)
        await storeWeek(prisma, orgId, w, rows)
        books += rows.length
      }
    })
    return { weeks: due.length, books }
  })().finally(() => { running.delete(orgId) })

  running.set(orgId, run)
  return run
}

// Settlement rows for a list of { gameNumber, bookNumber } — keyed "GGGBBBBBBB".
async function settlementsFor(prisma, orgId, books) {
  const valid = books.filter((b) => b && b.gameNumber && b.bookNumber && b.gameNumber !== '000')
  if (!valid.length) return {}
  const rows = await prisma.settledPack.findMany({
    where: { orgId, gameNumber: { in: [...new Set(valid.map((b) => b.gameNumber))] }, packNumber: { in: [...new Set(valid.map((b) => b.bookNumber))] } },
  })
  return Object.fromEntries(rows.map((r) => [keyOf(r.gameNumber, r.packNumber), r]))
}

// Where each settled book is now, from shift scans and whole-book sales:
//   in_bin    — still the latest book scanned in its bin; remaining = ticket + 1
//               (the scanned ticket is the next one to sell; tickets count down to 0)
//   sold_out  — its bin has since been scanned with a different book
//   sold_whole— recorded as an Outstanding Sold Book
//   untracked — never scanned (before barcodes were stored, or never in a bin)
async function locateBooks(prisma, orgId, settled) {
  const scans = await prisma.packState.findMany({
    where: { orgId, rawBarcode: { not: null } },
    select: { id: true, packId: true, rawBarcode: true, pack: { select: { packId: true } }, shift: { select: { id: true, date: true, createdAt: true, shiftTag: true, status: true } } },
  })
  const row = await prisma.orgSettings.findUnique({ where: { orgId }, select: { dummyBooks: true } })
  let registered = []
  try { registered = JSON.parse(row?.dummyBooks || '[]').map((d) => d.key) } catch { registered = [] }
  scans.sort((a, b) => a.shift.date.localeCompare(b.shift.date) || (a.shift.createdAt - b.shift.createdAt) || (a.id - b.id))

  const lastOfBook = new Map()
  const lastInBin = new Map()
  for (const sc of scans) {
    const bc = parseTicketBarcode(sc.rawBarcode)
    if (!bc || isDummy(bc, registered)) { lastInBin.set(sc.packId, { dummy: true, sc }); continue }
    const k = keyOf(bc.gameNumber, bc.bookNumber)
    const entry = { sc, bc, key: k }
    lastOfBook.set(k, entry)
    lastInBin.set(sc.packId, entry)
  }
  const wholeSales = await prisma.shiftBookSale.findMany({
    where: { orgId, bookNumber: { not: null } },
    select: { gameNumber: true, bookNumber: true, shift: { select: { date: true } } },
  })
  const soldWhole = new Map(wholeSales.map((w) => [keyOf(w.gameNumber, w.bookNumber), w.shift.date]))

  return settled.map((s) => {
    const k = keyOf(s.gameNumber, s.packNumber)
    if (soldWhole.has(k)) return { ...s, location: { status: 'sold_whole', date: soldWhole.get(k) } }
    const last = lastOfBook.get(k)
    if (!last) return { ...s, location: { status: 'untracked' } }
    const bin = last.sc.pack.packId
    const current = lastInBin.get(last.sc.packId)
    const base = { bin, lastScanDate: last.sc.shift.date, lastTicket: last.bc.ticketNumber }
    if (current && current.key === k) {
      const remaining = (last.bc.ticketNumber ?? -1) + 1
      return { ...s, location: { status: 'in_bin', ...base, remaining, remainingValue: Math.round(remaining * s.pricePoint * 100) / 100 } }
    }
    return { ...s, location: { status: 'sold_out', ...base } }
  })
}

module.exports = { syncSettlements, settlementsFor, locateBooks, keyOf, BACKFILL_WEEKS }
