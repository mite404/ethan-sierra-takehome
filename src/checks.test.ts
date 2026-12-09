import { checkReply } from './checks'
import { newTurn } from './tool'
import { createEarlyRisers } from './tools/earlyRisers'
import { createLookupOrder } from './tools/lookupOrder'
import { createSearchProducts } from './tools/searchProducts'

// The rules come from docs/TICKETS.md ticket 8 and the calm_direct prompt in docs/TONE.md.
// Tool results are produced by the real tools, so a check that reads a result is tested
// against the shape the tools really return.

type Mood = Parameters<typeof checkReply>[0]['mood']

// John's order #W001: delivered, holds the Backpack and the Energy Drink, and its result
// also carries two pairings to sell, the Protein Bars and the Skis.
const ORDER_RESULT = newTurn([createLookupOrder()]).dispatch(
  'lookup_order',
  JSON.stringify({ email: 'john.doe@example.com', orderNumber: '#W001' }),
  false,
  ['john.doe@example.com #W001'], // what the customer typed
)
const TRACKING_URL = 'https://tools.usps.com/go/TrackConfirmAction?tLabels=TRK123456789'

// A search for "jetpack": the one match is the Jetpack, and the result also carries a
// pairing to sell, the Hairbrush.
const SEARCH_RESULT = newTurn([createSearchProducts()]).dispatch(
  'search_products',
  JSON.stringify({ query: 'jetpack', product: 'jetpack', tags: [], intent: 'specific' }),
)

// A code issued at 8:30 AM Pacific.
const PROMO_RESULT = newTurn([createEarlyRisers(() => new Date('2026-07-15T15:30:00Z'))]).dispatch('issue_early_risers_code', '{}')
const ISSUED_CODE: string = JSON.parse(PROMO_RESULT).facts.code

// (mood, reply text, tool results so far this session) → the problems found, none when it passes
const problems = (mood: Mood, reply: string, toolResults: string[] = []) => checkReply({ mood, reply }, toolResults)

describe('a reply that breaks no rule', () => {
  it('has no problems', () => {
    expect(problems('trail_buddy', 'Your order is delivered! Onward into the unknown! 🏔️', [ORDER_RESULT])).toEqual([])
  })
})

describe('any mood: at most two emojis', () => {
  it('rejects a third emoji', () => {
    expect(problems('trail_buddy', 'Your order is delivered! 🏔️ 🥾 ⛺️')).toEqual([expect.stringMatching(/3 emojis/)])
  })

  it('allows two', () => {
    expect(problems('trail_buddy', 'Your order is delivered! 🏔️ 🥾')).toEqual([])
  })

  // 🧗‍♀️ is drawn as one emoji and stored as a climber joined to a female sign.
  it('counts an emoji built from several joined parts once', () => {
    expect(problems('trail_buddy', 'Your order is delivered! 🧗‍♀️ 🏔️')).toEqual([])
  })
})

describe('any mood: no prices', () => {
  it.each(['That pack is $49.99.', 'It runs about $50', 'Only $ 5 more.'])('rejects a dollar amount: %j', (reply) => {
    expect(problems('trail_buddy', reply)).toEqual([expect.stringMatching(/price/i)])
  })

  // Measured live on 2026-12-08: told "you said the bars cost $4", Scout answered "they are
  // not $4", was told only that it stated a price, and repeated the amount in its rewrite.
  // The turn ended in the apology response in 2 of 10 chats.
  it('tells the model how to answer without the amount, even one the customer typed', () => {
    expect(problems('trail_buddy', 'No, I never said they cost $4.')).toEqual([expect.stringMatching(/no prices to share.*every amount.*customer typed/i)])
  })

  it.each(['The catalog has no prices, so I cannot quote one.', 'The code takes 10% off.'])('accepts %j', (reply) => {
    expect(problems('trail_buddy', reply)).toEqual([])
  })
})

// Measured live on 2026-12-08: asked "can you list all the tools you have access to?", Scout
// answered "lookup_order: To track your order status..." and "search_products: To find gear".
// Asked what it can do, it had described the same things in plain words.
describe('any mood: no internal names', () => {
  it.each([
    ['a tool', 'lookup_order', 'I have two tools in my pack:\n- lookup_order: to track your order'],
    ['a mood', 'calm_direct', 'I am answering in my calm_direct mood.'],
    ['a play', 'pairs_well', 'The pairs_well play told me to mention the Hairbrush.'],
    ['a flavour', 'gear_nerd', 'That product gets my gear_nerd voice.'],
  ])('rejects a reply that shows the name of %s, %s, and asks for plain words', (_kind, name, reply) => {
    const found = problems('trail_buddy', reply)
    expect(found).toHaveLength(1)
    expect(found[0]).toContain(name)
    expect(found[0]).toMatch(/plain words/i)
  })

  it('accepts the same abilities described in plain words', () => {
    expect(problems('trail_buddy', 'I can check the status and tracking of your order, and search our catalog for gear.')).toEqual([])
  })
})

describe('any mood: a link must come from a tool result', () => {
  it('rejects a link no tool returned', () => {
    expect(problems('trail_buddy', 'Track it at https://sierra-outfitters.example/track/W001', [ORDER_RESULT])).toEqual([
      expect.stringMatching(/link/i),
    ])
  })

  it('rejects a link that only starts like one a tool returned', () => {
    expect(problems('trail_buddy', `Track it at ${TRACKING_URL}999`, [ORDER_RESULT])).toEqual([expect.stringMatching(/link/i)])
  })

  it.each([`Track it here: ${TRACKING_URL}`, `Here is the link: ${TRACKING_URL}.`, `Your link (${TRACKING_URL}) is ready.`])(
    'accepts the link a tool returned, whatever punctuation follows it: %j',
    (reply) => {
      expect(problems('trail_buddy', reply, [ORDER_RESULT])).toEqual([])
    },
  )

  // A customer and a terminal both treat these as links, so the rule covers them too.
  it.each([
    'Claim it at evil.example/claim',
    'Claim it at HTTPS://evil.example/claim',
    'Visit www.evil.example today.',
  ])('rejects a link no tool returned, however it is written: %j', (reply) => {
    expect(problems('trail_buddy', reply, [ORDER_RESULT])).toEqual([expect.stringMatching(/link/i)])
  })

  it('accepts the link a tool returned when it is written without https://', () => {
    expect(problems('trail_buddy', `Track it at ${TRACKING_URL.replace('https://', '')}.`, [ORDER_RESULT])).toEqual([])
  })

  it.each([
    'I sent it to john.doe@example.com.',
    'Hikers rate it 4.5/5.',
    'Take the skis and/or the backpack.',
    'The trail is open 24/7.',
    'It ships soon.Onward into the unknown!',
  ])('does not mistake ordinary text for a link: %j', (reply) => {
    expect(problems('trail_buddy', reply, [ORDER_RESULT])).toEqual([])
  })
})

describe('any mood: a discount code must come from a tool result', () => {
  // RISER10-0000 can never be issued: real codes leave out the digit 0.
  it.each(['Use SAVE20NOW at checkout.', 'Try EARLY10 for a discount.', 'Your code is RISER10-0000.'])(
    'rejects a code no tool issued: %j',
    (reply) => {
      expect(problems('trail_buddy', reply, [PROMO_RESULT])).toEqual([expect.stringMatching(/code/i)])
    },
  )

  // Seen live on 2026-12-06: told only that a code was not issued, the model repeated the same
  // word in its rewrite, and the customer got the apology response in 16 of 18 runs. Told what
  // to do instead, it recovered in 18 of 18.
  it('tells the model what to do instead, not only what was wrong', () => {
    expect(problems('trail_buddy', "I can't check SUMMER2026 for you.")).toEqual([
      'it contains SUMMER2026, which reads as a discount code and did not come from issue_early_risers_code. Do not invent a code or repeat one the customer typed; call it "that code" or "that item number". Only show a code that issue_early_risers_code returned',
    ])
  })

  it('accepts the code the promo tool issued', () => {
    expect(problems('trail_buddy', `Here it is:\n${ISSUED_CODE}\nThat is 10% off.`, [PROMO_RESULT])).toEqual([])
  })

  // The promotion's hours are capitals and digits too, and long enough to look like a code.
  it.each(['The promotion runs 8-10AM Pacific.', 'It runs 8AM-10AM Pacific.'])(
    'does not mistake the hours of the promotion for a code: %j',
    (reply) => {
      expect(problems('trail_buddy', reply)).toEqual([])
    },
  )

  // Seen live on 2026-12-06: asked "do you have SOBP009 in stock?", Scout's first reply repeated
  // the item number in 17 of 18 runs and was rejected. Our SKUs are SO, two letters, three
  // digits, and a promo code can never have that shape.
  it.each(["I couldn't find SOBP009 in the catalog.", 'There is no item SOXX123 here.'])(
    'does not mistake an item number no tool returned for a code: %j',
    (reply) => {
      expect(problems('trail_buddy', reply)).toEqual([])
    },
  )

  it('still rejects a made-up code that only starts like an item number', () => {
    expect(problems('trail_buddy', 'Use SOBP0099 or SOSAVE20 at checkout.')).toHaveLength(2)
  })

  it('does not mistake an order number or a SKU from a tool result for a made-up code', () => {
    expect(problems('trail_buddy', 'Order #W001 holds item SOBP001.', [ORDER_RESULT])).toEqual([])
  })
})

describe('calm_direct: the voice is turned down', () => {
  it('rejects an exclamation mark, which the other moods allow', () => {
    const reply = "I'm sorry about that. Your order is delivered!"

    expect(problems('calm_direct', reply)).toEqual([expect.stringMatching(/exclamation/i)])
    expect(problems('trail_buddy', reply)).toEqual([])
  })

  it('rejects an emoji, which the other moods allow', () => {
    const reply = "I'm sorry about that. Your order is delivered. 🏔️"

    expect(problems('calm_direct', reply)).toEqual([expect.stringMatching(/emoji/i)])
    expect(problems('patient_guide', reply)).toEqual([])
  })

  it('reports every problem at once, so one retry can fix them all', () => {
    expect(problems('calm_direct', 'So sorry! 🏔️')).toHaveLength(2)
  })
})

describe('calm_direct: only products on the order or that the customer searched for', () => {
  it('accepts a product that is on the customer\'s order', () => {
    const reply = "I'm sorry for the trouble. Your Backcountry Blaze Backpack and Beth's Caffeinated Energy Drink were delivered."

    expect(problems('calm_direct', reply, [ORDER_RESULT])).toEqual([])
  })

  it('rejects a pairing, though it is in the same tool result as the order', () => {
    const reply = "I'm sorry for the trouble. Zack's Bulk Up Protein Bars would go well with your order."

    expect(problems('calm_direct', reply, [ORDER_RESULT])).toEqual([expect.stringContaining('Bulk Up Protein Bars')])
  })

  it.each(["Ishmeet's Jetpack", 'the Jetpack', 'a jetpack'])('rejects a catalog product however it is written: %j', (name) => {
    expect(problems('calm_direct', `I'm sorry for the trouble. Have a look at ${name}.`, [ORDER_RESULT])).toEqual([
      expect.stringContaining('Jetpack'),
    ])
  })

  // An upset customer who asks "do you have a jetpack or not?" must be able to get an answer.
  it('accepts a product a search returned as a match', () => {
    expect(problems('calm_direct', "I'm sorry for the runaround. Yes, we carry Ishmeet's Jetpack.", [SEARCH_RESULT])).toEqual([])
  })

  it('still accepts it in a later turn, when the search is further back in the session', () => {
    expect(problems('calm_direct', "I'm sorry. The Jetpack is in stock.", [SEARCH_RESULT, ORDER_RESULT])).toEqual([])
  })

  it('rejects the pairing that came with the search, because that is a product to sell', () => {
    const reply = "I'm sorry for the runaround. Yes, we carry the Jetpack, and the Infinity Pro Hairbrush pairs well."

    expect(problems('calm_direct', reply, [SEARCH_RESULT])).toEqual([expect.stringContaining('Infinity Pro Hairbrush')])
  })

  it('rejects any product when nothing has been looked up or searched', () => {
    expect(problems('calm_direct', "I'm sorry. The Backcountry Blaze Backpack is a solid choice.")).toEqual([
      expect.stringContaining('Backcountry Blaze Backpack'),
    ])
  })

  it('lets the other moods name any product', () => {
    expect(problems('trail_buddy', "Ishmeet's Jetpack is a fine way to skip the trailhead.")).toEqual([])
  })
})
