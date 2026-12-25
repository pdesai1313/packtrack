const { publicSettings } = require('../routes/settings')

const row = {
  id: 1, orgId: 3, toleranceTickets: 2, ticketOrder: 'DESCENDING', dummyBooks: '[]',
  lotteryUsername: 'store', lotteryPasswordEnc: 'enc', lotteryToken: 'tok', lotteryTokenExpiresAt: new Date(), updatedAt: new Date(),
}

describe('publicSettings', () => {
  test('lottery password and session token never leave the server', () => {
    const out = publicSettings(row)
    expect(out).not.toHaveProperty('lotteryPasswordEnc')
    expect(out).not.toHaveProperty('lotteryToken')
    expect(out).not.toHaveProperty('lotteryTokenExpiresAt')
  })
  test('everyone still gets the non-secret settings', () => {
    expect(publicSettings(row)).toMatchObject({ toleranceTickets: 2, ticketOrder: 'DESCENDING', dummyBooks: '[]', lotteryUsername: 'store' })
  })
})
