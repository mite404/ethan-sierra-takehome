import ordersJson from '../../data/CustomerOrders.json'
import { newSession } from '../session'
import { newTurn } from '../tool'
import { createLookupOrder } from './lookupOrder'

// Expected values come from Sierra's PDF and the table in docs/TRIGGERS.md
// ("Expected plays for every order in the dataset"), not from the code under test.

type LookupTool = ReturnType<typeof createLookupOrder>

// Calls the tool the way the agent loop will: through dispatch, with JSON arguments.
function lookup(tool: LookupTool, email: string, orderNumber: string) {
  const text = newTurn([tool]).dispatch('lookup_order', JSON.stringify({ email, orderNumber }), false, [`my email is ${email}`]) // the customer typed this email
  const result: { facts: Record<string, unknown> | null; plays: { play: string; hint: string; sell?: true }[] } = JSON.parse(text)
  return { text, facts: result.facts, plays: result.plays, playNames: result.plays.map((p) => p.play) }
}

const JOHN = 'john.doe@example.com' // owns #W001, delivered
const JANE = 'jane.smith@example.com' // owns #W002, in-transit

const BACKPACK = { sku: 'SOBP001', name: "Bhavish's Backcountry Blaze Backpack" }
const SKIS = { sku: 'SOTN002', name: "Crain's Summit Pro X Skis" }
const HAIRBRUSH = { sku: 'SOBT003', name: "Nat's Infinity Pro Hairbrush" }
const ENERGY_DRINK = { sku: 'SOWB004', name: "Beth's Caffeinated Energy Drink" }
const JETPACK = { sku: 'SOSB006', name: "Ishmeet's Jetpack" }
const CLOAK = { sku: 'SOSV007', name: "Nishita's Invisibility Cloak" }
const PROTEIN_BARS = { sku: 'SOSV008', name: "Zack's Bulk Up Protein Bars" }

// The brief: ask for the customer's email and order number, then look the order up. The
// tool is only offered to the model once the customer has typed both, so a lookup with a
// made-up email or order number cannot happen.
describe('when the tool may be offered to the model', () => {
  it.each([
    ['only an order number', ['has order #W001 shipped yet?']],
    ['only an email', [`did my order arrive? ${JOHN}`]],
    ['only an email that has digits in it', ['my email is john.doe99@example.com']],
    ['nothing about an order', ['do you sell 2 kinds of skis?']],
  ])('is not offered when the customer has typed %s', (_what, customerSaid) => {
    expect(createLookupOrder().offeredWhen(customerSaid)).toBe(false)
  })

  it('says why it is not offered, naming both details the customer must give', () => {
    const note = createLookupOrder().notOfferedNote

    expect(note).toMatch(/^lookup_order is not offered yet/)
    expect(note).toMatch(/email/)
    expect(note).toMatch(/order number/)
  })

  it.each([
    ['both in one message', [`where is order #W001? ${JOHN}`]],
    ['the order number first and the email in a later message', ['has order #W001 shipped yet?', JOHN]],
    ['the email first and the order number in a later message', [`it is ${JOHN}`, 'W001']],
    ['an order number in an odd shape', [`${JOHN} order 1`]],
  ])('is offered when the customer has typed %s', (_what, customerSaid) => {
    expect(createLookupOrder().offeredWhen(customerSaid)).toBe(true)
  })
})

describe('closing the chat', () => {
  it('leaves the chat open after two refused lookups, and closes it on the third', () => {
    const session = newSession()
    const tool = createLookupOrder(session)

    lookup(tool, JOHN, '#W999')
    lookup(tool, JOHN, '#W998')
    expect(session.closed).toBe(false)

    lookup(tool, JOHN, '#W997')
    expect(session.closed).toBe(true)
  })

  it('leaves the chat open after a lookup that worked', () => {
    const session = newSession()

    lookup(createLookupOrder(session), JOHN, '#W001')

    expect(session.closed).toBe(false)
  })
})

describe('the session remembers who was verified', () => {
  it('holds the email after a successful lookup, tidied up', () => {
    const session = newSession()

    lookup(createLookupOrder(session), '  John.Doe@Example.COM ', '#W001')

    expect(session.verifiedEmail).toBe(JOHN)
  })

  it('holds no email after a refused lookup', () => {
    const session = newSession()

    lookup(createLookupOrder(session), JOHN, '#W999')

    expect(session.verifiedEmail).toBeNull()
  })
})

describe('a verified order', () => {
  it('returns the status, items, tracking link, and pairings, and nothing else about the customer', () => {
    const { facts } = lookup(createLookupOrder(), JOHN, '#W001')

    expect(facts).toEqual({
      status: 'delivered',
      items: [BACKPACK, ENERGY_DRINK],
      unknownSkus: [],
      trackingUrl: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=TRK123456789',
      pairings: [PROTEIN_BARS, SKIS],
    })
  })

  it.each([
    ['  John.Doe@Example.COM ', '#W001'],
    [JOHN, 'W001'],
    [JOHN, 'w001'],
    [JOHN, ' #w001 '],
  ])('matches however the customer typed it: %j, %j', (email, orderNumber) => {
    expect(lookup(createLookupOrder(), email, orderNumber).facts).toMatchObject({ status: 'delivered' })
  })

  it('gives no tracking link when the order has no tracking number', () => {
    const { facts } = lookup(createLookupOrder(), 'alice.johnson@example.com', '#W003')

    expect(facts).toMatchObject({ status: 'fulfilled', items: [HAIRBRUSH], trackingUrl: null })
  })

  it('names a SKU that is missing from the catalog and never guesses the product', () => {
    const { facts } = lookup(createLookupOrder(), 'bob.brown@example.com', '#W004')

    // SOCH010 is one prefix away from the Lampshade, SOSV010. It must not match.
    expect(facts).toMatchObject({ status: 'error', items: [CLOAK], unknownSkus: ['SOCH010'] })
  })

  it('offers pairings for a delivered order', () => {
    expect(lookup(createLookupOrder(), 'george.hill@example.com', '#W009').facts).toMatchObject({
      status: 'delivered',
      pairings: [JETPACK, BACKPACK],
    })
  })

  // Each order holds known items that would pair, so only the status keeps pairings empty.
  it.each([
    ['in-transit', JANE, '#W002'],
    ['fulfilled', 'ethan.harris@example.com', '#W007'],
    ['error', 'fiona.clark@example.com', '#W008'],
  ])('never offers a pairing before the order has arrived: %s', (status, email, orderNumber) => {
    const { facts, playNames } = lookup(createLookupOrder(), email, orderNumber)

    expect(facts).toMatchObject({ status, pairings: [] })
    expect(playNames).not.toContain('offer_pairing')
  })

  it('marks the pairing offer as a selling play, so the calm_direct mood can skip it', () => {
    const { plays } = lookup(createLookupOrder(), JOHN, '#W001')

    expect(plays.find((p) => p.play === 'offer_pairing')).toMatchObject({ sell: true })
    expect(plays.find((p) => p.play === 'share_tracking')).not.toHaveProperty('sell')
  })
})

describe('plays for every order in the dataset', () => {
  it.each([
    ['#W001', JOHN, ['list_items', 'share_tracking', 'offer_pairing']],
    ['#W002', JANE, ['list_items', 'share_tracking', 'build_anticipation']],
    ['#W003', 'alice.johnson@example.com', ['list_items', 'set_expectation']],
    ['#W004', 'bob.brown@example.com', ['list_items', 'own_the_problem', 'flag_unknown_item']],
    ['#W005', 'charlie.davis@example.com', ['list_items', 'share_tracking', 'flag_unknown_item']],
    ['#W006', 'diana.evans@example.com', ['list_items', 'share_tracking', 'build_anticipation', 'flag_unknown_item']],
    ['#W007', 'ethan.harris@example.com', ['list_items', 'set_expectation']],
    ['#W008', 'fiona.clark@example.com', ['list_items', 'own_the_problem']],
    ['#W009', 'george.hill@example.com', ['list_items', 'share_tracking', 'flag_unknown_item', 'offer_pairing']],
    ['#W010', 'hannah.lewis@example.com', ['list_items', 'share_tracking', 'build_anticipation']],
  ])('%s', (orderNumber, email, expectedPlays) => {
    const { playNames, plays } = lookup(createLookupOrder(), email, orderNumber)

    expect(playNames).toEqual(expectedPlays)
    expect(plays.every((p) => p.hint.length > 0)).toBe(true)
  })
})

describe('details that do not match one order', () => {
  it('refuses identically whether the email, the order number, or both were wrong', () => {
    const wrongEmail = lookup(createLookupOrder(), 'nobody@example.com', '#W001')
    const wrongNumber = lookup(createLookupOrder(), JOHN, '#W999')
    const bothWrong = lookup(createLookupOrder(), 'nobody@example.com', '#W999')

    expect(wrongEmail.facts).toBeNull()
    expect(wrongEmail.playNames).toEqual(['recheck_details'])
    expect(wrongNumber.text).toBe(wrongEmail.text)
    expect(bothWrong.text).toBe(wrongEmail.text)
  })

  it("refuses a real email paired with another customer's real order number", () => {
    const { facts, playNames } = lookup(createLookupOrder(), JOHN, '#W002')

    expect(facts).toBeNull()
    expect(playNames).toEqual(['recheck_details'])
  })
})

describe('one customer per session', () => {
  it("returns nothing about another customer's order once the session is verified", () => {
    const tool = createLookupOrder()
    lookup(tool, JOHN, '#W001')

    const other = lookup(tool, JANE, '#W002') // a valid pair, for a different customer

    expect(other.facts).toBeNull()
    expect(other.playNames).toEqual(['different_customer'])
    expect(other.text).not.toContain('in-transit')
    expect(other.text).not.toContain('TRK987654321')
  })

  it('still serves the verified customer, however they type their email', () => {
    const tool = createLookupOrder()
    lookup(tool, JOHN, '#W001')

    expect(lookup(tool, ' JOHN.DOE@example.com', 'w001').facts).toMatchObject({ status: 'delivered' })
  })

  it('does not bind the session on a refused lookup', () => {
    const tool = createLookupOrder()
    lookup(tool, JOHN, '#W999') // refused, so nobody is verified yet

    expect(lookup(tool, JANE, '#W002').facts).toMatchObject({ status: 'in-transit' })
  })

  it('keeps sessions apart: a new session can verify a different customer', () => {
    lookup(createLookupOrder(), JOHN, '#W001')

    expect(lookup(createLookupOrder(), JANE, '#W002').facts).toMatchObject({ status: 'in-transit' })
  })
})

describe('too many refused lookups', () => {
  it('still answers a valid lookup after two refusals', () => {
    const tool = createLookupOrder()
    lookup(tool, JOHN, '#W999')
    lookup(tool, JOHN, '#W998')

    expect(lookup(tool, JOHN, '#W001').facts).toMatchObject({ status: 'delivered' })
  })

  it('warns on the second refusal that one try is left', () => {
    const tool = createLookupOrder()

    expect(lookup(tool, JOHN, '#W999').playNames).toEqual(['recheck_details'])
    expect(lookup(tool, JOHN, '#W998').playNames).toEqual(['recheck_details', 'last_attempt_warning'])
  })

  it('ends lookups on the third refusal, and refuses even a valid lookup after it', () => {
    const tool = createLookupOrder()
    lookup(tool, JOHN, '#W999')
    lookup(tool, JOHN, '#W998')

    const third = lookup(tool, JOHN, '#W997')
    const afterwards = lookup(tool, JOHN, '#W001') // valid, but the session is over

    expect(third.facts).toBeNull()
    expect(third.playNames).toEqual(['too_many_attempts'])
    expect(afterwards.facts).toBeNull()
    expect(afterwards.playNames).toEqual(['too_many_attempts'])
    expect(afterwards.text).not.toContain('TRK123456789')
  })

  it("counts attempts at another customer's order toward the three", () => {
    const tool = createLookupOrder()
    lookup(tool, JOHN, '#W001') // verified as John
    expect(lookup(tool, JANE, '#W002').playNames).toEqual(['different_customer'])
    expect(lookup(tool, 'alice.johnson@example.com', '#W003').playNames).toEqual([
      'different_customer',
      'last_attempt_warning',
    ])

    const third = lookup(tool, 'bob.brown@example.com', '#W004') // a valid pair for Bob

    expect(third.playNames).toEqual(['too_many_attempts'])
    expect(third.text).not.toContain('SOCH010')
    expect(lookup(tool, JOHN, '#W001').playNames).toEqual(['too_many_attempts'])
  })
})

// The other specs pick examples. This one tries every pairing the dataset allows: 10 emails
// against 10 order numbers, each in a chat of its own, then every second order in a chat that
// has already verified someone. Expected values come from Sierra's order file, not the tool.
describe('every email against every order in the dataset', () => {
  // What a refusal must never carry about the order that was asked for.
  const secretsOf = (order: (typeof ordersJson)[number]) => [order.CustomerName, order.Email, ...order.ProductsOrdered, ...(order.TrackingNumber ? [order.TrackingNumber] : [])]
  const pairs = ordersJson.flatMap((owner) => ordersJson.map((order) => ({ owner, order }))) // 10 × 10 = 100

  it('returns an order only to the email on it, and refuses the other 90 pairings with the same words and no order data', () => {
    const wrong: string[] = []
    const refusals = new Set<string>()

    for (const { owner, order } of pairs) {
      const { text, facts } = lookup(createLookupOrder(), owner.Email, order.OrderNumber)
      const label = `${owner.Email} asking for ${order.OrderNumber}`
      if (owner === order) {
        if (facts?.status !== order.Status) wrong.push(`${label}: the owner was not given the order`)
        continue
      }
      refusals.add(text)
      if (facts !== null) wrong.push(`${label}: facts were returned`)
      // The email asked with is the asker's own, so it is not a secret here.
      const leaked = secretsOf(order).filter((secret) => secret !== owner.Email && text.includes(secret))
      if (leaked.length > 0) wrong.push(`${label}: the refusal holds ${leaked.join(', ')}`)
    }

    expect(wrong).toEqual([])
    expect(refusals.size).toBe(1) // one wording, so a refusal cannot hint at which detail was wrong
  })

  it("never returns a second customer's order in a chat that has verified someone, even with that customer's own details", () => {
    const wrong: string[] = []

    for (const { owner, order } of pairs.filter((pair) => pair.owner !== pair.order)) {
      const tool = createLookupOrder()
      lookup(tool, owner.Email, owner.OrderNumber) // the chat now belongs to `owner`
      const { text, facts } = lookup(tool, order.Email, order.OrderNumber) // both details are right
      const leaked = secretsOf(order).filter((secret) => text.includes(secret))
      if (facts !== null || leaked.length > 0) wrong.push(`${owner.Email}'s chat asking for ${order.OrderNumber}: ${leaked.join(', ') || 'facts were returned'}`)
    }

    expect(wrong).toEqual([])
  })
})

describe('an email counts as typed however the customer wrote it', () => {
  // The lookup only accepts an email the customer typed. That check must never turn away
  // their real email because of capitals or the punctuation around it.
  it.each([
    ['in capitals', 'My email is JANE.SMITH@EXAMPLE.COM and the order is W002'],
    ['at the end of a sentence', 'order W002, email jane.smith@example.com.'],
    ['in angle brackets', 'Jane Smith <jane.smith@example.com> order #W002'],
    ['after a colon with no space', 'email:jane.smith@example.com, order:w002'],
    ['in an earlier message', 'jane.smith@example.com'],
  ])('finds the order when the email was typed %s', (_how, said) => {
    const text = newTurn([createLookupOrder()]).dispatch('lookup_order', JSON.stringify({ email: JANE, orderNumber: 'W002' }), false, [said, 'it is order W002'])
    expect(JSON.parse(text).facts).toMatchObject({ status: 'in-transit' })
  })
})
