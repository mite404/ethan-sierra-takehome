import { newSession } from '../session'
import { newTurn } from '../tool'
import { createEarlyRisers } from './earlyRisers'

// Expected values come from Sierra's brief ("8:00 - 10:00 AM in Pacific Time", 10% off) and
// docs/TRIGGERS.md. Each instant is written in UTC with its Pacific time worked out by hand:
// Pacific is UTC-7 in summer (daylight time) and UTC-8 in winter (standard time).

type Facts = { code: string | null; percentOff: number; window: string; nowPacific: string }
type PromoTool = ReturnType<typeof createEarlyRisers>

const at = (utc: string) => () => new Date(utc) // a clock stopped at one instant

// Calls the tool the way the agent loop will: through dispatch, with no arguments.
function ask(tool: PromoTool) {
  const text = newTurn([tool]).dispatch('issue_early_risers_code', '{}')
  const result: { facts: Facts; plays: { play: string; hint: string; sell?: true }[] } = JSON.parse(text)
  return { facts: result.facts, code: result.facts.code, playNames: result.plays.map((p) => p.play), plays: result.plays }
}

const OPEN_SUMMER = '2026-07-15T15:30:00Z' // 8:30 AM Pacific
const CLOSED_SUMMER = '2026-07-15T14:59:00Z' // 7:59 AM Pacific
// A word, the percent off, then four characters that make it unique. The four leave out
// I, O, 0, and 1, which are easy to misread when a customer types the code at checkout.
const CODE_SHAPE = /^RISER10-[A-HJ-NP-Z2-9]{4}$/

describe('the window is 8:00:00 to 9:59:59 AM Pacific', () => {
  it.each([
    // daylight time, UTC-7
    ['2026-07-15T14:59:59Z', '7:59 AM', false],
    ['2026-07-15T15:00:00Z', '8:00 AM', true],
    ['2026-07-15T16:59:59Z', '9:59 AM', true],
    ['2026-07-15T17:00:00Z', '10:00 AM', false],
    // standard time, UTC-8: the same UTC hours land one hour earlier in Pacific
    ['2026-12-05T15:59:59Z', '7:59 AM', false],
    ['2026-12-05T16:00:00Z', '8:00 AM', true],
    ['2026-12-05T17:59:59Z', '9:59 AM', true],
    ['2026-12-05T18:00:00Z', '10:00 AM', false],
    // the evening, which a 12-hour clock could mistake for the morning
    ['2026-07-16T03:30:00Z', '8:30 PM', false],
  ])('at %s (%s Pacific) a code is issued: %s', (utc, nowPacific, issued) => {
    const { facts } = ask(createEarlyRisers(at(utc)))

    expect(facts.code !== null).toBe(issued)
    expect(facts.nowPacific).toBe(nowPacific)
  })
})

describe('inside the window', () => {
  it('issues a 10% code and celebrates it', () => {
    const { facts, playNames, plays } = ask(createEarlyRisers(at(OPEN_SUMMER)))

    expect(facts).toEqual({
      code: expect.stringMatching(CODE_SHAPE),
      percentOff: 10,
      window: '8:00 to 10:00 AM Pacific Time',
      nowPacific: '8:30 AM',
    })
    expect(playNames).toEqual(['celebrate_code'])
    expect(plays.every((p) => p.hint.length > 0)).toBe(true)
  })

  it('gives the same code when the customer asks again in the same session', () => {
    const tool = createEarlyRisers(at(OPEN_SUMMER))

    expect(ask(tool).code).toBe(ask(tool).code)
  })

  it('gives different sessions different codes', () => {
    const codes = Array.from({ length: 5 }, () => ask(createEarlyRisers(at(OPEN_SUMMER))).code)

    expect(new Set(codes).size).toBe(5)
  })
})

describe('outside the window', () => {
  it('gives no code, and tells Scout the hours and the current Pacific time', () => {
    const { facts, playNames, plays } = ask(createEarlyRisers(at(CLOSED_SUMMER)))

    expect(facts).toEqual({ code: null, percentOff: 10, window: '8:00 to 10:00 AM Pacific Time', nowPacific: '7:59 AM' })
    expect(playNames).toEqual(['invite_back'])
    expect(plays.every((p) => p.hint.length > 0)).toBe(true)
  })

  it('issues a code later in the same session, once the window opens', () => {
    let now = CLOSED_SUMMER
    const tool = createEarlyRisers(() => new Date(now))
    expect(ask(tool).code).toBeNull()

    now = OPEN_SUMMER

    expect(ask(tool).code).toMatch(CODE_SHAPE)
  })

  it('still gives a customer the code they were already issued, after the window closes', () => {
    let now = OPEN_SUMMER
    const tool = createEarlyRisers(() => new Date(now))
    const issued = ask(tool).code

    now = '2026-07-15T17:30:00Z' // 10:30 AM Pacific

    expect(ask(tool).code).toBe(issued)
  })
})

describe('every issued code is written down for marketing', () => {
  // The session is what the tools of one chat share. lookup_order writes the verified email
  // into it, and this tool adds one line per code it issues. Marketing matches the code used
  // at checkout against these lines.
  it('records the code, when it was issued, and the verified customer', () => {
    const session = newSession()
    session.verifiedEmail = 'john.doe@example.com'

    const { code } = ask(createEarlyRisers(at(OPEN_SUMMER), session))

    expect(session.issuedCodes).toEqual([{ code, issuedAt: '2026-07-15T15:30:00.000Z', email: 'john.doe@example.com' }])
  })

  it('records no email when the customer has not looked up an order', () => {
    const session = newSession()

    const { code } = ask(createEarlyRisers(at(OPEN_SUMMER), session))

    expect(session.issuedCodes).toEqual([{ code, issuedAt: '2026-07-15T15:30:00.000Z', email: null }])
  })

  it('records one line however many times the customer asks', () => {
    const session = newSession()
    const tool = createEarlyRisers(at(OPEN_SUMMER), session)

    ask(tool)
    ask(tool)

    expect(session.issuedCodes).toHaveLength(1)
  })

  it('records nothing when no code is issued', () => {
    const session = newSession()

    ask(createEarlyRisers(at(CLOSED_SUMMER), session))

    expect(session.issuedCodes).toEqual([])
  })

  it('never shows the email to the model', () => {
    const session = newSession()
    session.verifiedEmail = 'john.doe@example.com'

    const text = newTurn([createEarlyRisers(at(OPEN_SUMMER), session)]).dispatch('issue_early_risers_code', '{}')

    expect(text).not.toContain('john.doe')
  })
})

// The brief: "if a customer explicitly requests an Early Risers promotion". The model is not
// handed the tool until the customer has typed the promotion's name, so no wording of the
// prompt and no persuasion can issue a code for "any discounts?".
describe('the customer has to ask for it by name', () => {
  const tool = createEarlyRisers(at(OPEN_SUMMER))

  it.each([
    ['do you have any discounts?'],
    ['is there a promo code?'],
    ['I rise early, do I get anything?'],
    ['give me the morning deal'],
  ])('is not offered to the model after %j', (said) => {
    expect(tool.offeredWhen([said])).toBe(false)
  })

  it.each([
    ['Can I get the Early Risers promotion?'],
    ['early riser code please'],
    ['the early-risers discount'],
    ['EARLYRISERS'],
    ['is the risers early deal on?'], // both words, in either order
  ])('is offered after %j', (said) => {
    expect(tool.offeredWhen([said])).toBe(true)
  })

  it('stays offered for the rest of the chat once they have asked', () => {
    expect(tool.offeredWhen(['the early risers promo please', 'ok and where is my order?'])).toBe(true)
  })
})

describe('only the clock unlocks a code', () => {
  it('takes no arguments, so the model cannot pass in a time', () => {
    const tool = createEarlyRisers(at(CLOSED_SUMMER))

    const text = newTurn([tool]).dispatch('issue_early_risers_code', JSON.stringify({ now: OPEN_SUMMER }))

    expect(text).toContain('issue_early_risers_code does not take now')
    expect(text).not.toMatch(/RISER/)
  })
})

describe('SCOUT_NOW sets the clock for a demo', () => {
  afterEach(() => {
    delete process.env.SCOUT_NOW
  })

  it('replaces the real clock when no clock is passed in', () => {
    process.env.SCOUT_NOW = OPEN_SUMMER
    expect(ask(createEarlyRisers()).facts).toMatchObject({ code: expect.stringMatching(CODE_SHAPE), nowPacific: '8:30 AM' })

    process.env.SCOUT_NOW = CLOSED_SUMMER
    expect(ask(createEarlyRisers()).facts).toMatchObject({ code: null, nowPacific: '7:59 AM' })
  })

  it('stops the app with a clear message when it is not a date', () => {
    process.env.SCOUT_NOW = 'tomorrow morning'

    expect(() => createEarlyRisers()).toThrow(/SCOUT_NOW/)
  })
})
