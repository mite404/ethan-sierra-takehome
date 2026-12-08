import { z } from 'zod'
import { defineTool, newTurn, toOpenAITool } from './tool'

// Stand-in tools, so this spec tests the contract and not any real feature.
// The two error messages are written out here, and not imported, so a change to one fails a test.

function makeTools() {
  const lookupRun = jest.fn(() => ({ facts: { status: 'delivered' }, plays: [{ play: 'share_tracking', hint: 'Give the link.' }] }))
  const lookup = defineTool({
    name: 'lookup_order',
    description: 'Looks up one order.',
    status: 'checking your order...',
    schema: z.strictObject({
      email: z.string().describe("The customer's email."),
      orderNumber: z.string().describe('The order number.'),
    }),
    run: lookupRun,
  })

  // Always refuses, the way the promo tool does outside its window.
  const promoRun = jest.fn(() => ({ facts: { code: null }, plays: [{ play: 'invite_back', hint: 'Give the hours.' }] }))
  const promo = defineTool({
    name: 'issue_early_risers_code',
    description: 'Issues a discount code.',
    status: 'checking the clock...',
    schema: z.strictObject({}),
    run: promoRun,
  })

  return { lookup, promo, lookupRun, promoRun }
}

const goodArgs = JSON.stringify({ email: 'jane@example.com', orderNumber: '#W002' })
const extraArg = JSON.stringify({ email: 'jane@example.com', orderNumber: '#W002', coupon: 'X' })
const wrongType = JSON.stringify({ email: 42, orderNumber: '#W002' })

const names = (turn: ReturnType<typeof newTurn>) => turn.tools().map((t) => t.name)

describe('toOpenAITool', () => {
  it('describes a tool to OpenAI as a strict function built from its zod schema', () => {
    const { lookup } = makeTools()
    expect(toOpenAITool(lookup)).toMatchObject({
      type: 'function',
      function: {
        name: 'lookup_order',
        description: 'Looks up one order.',
        strict: true,
        parameters: {
          type: 'object',
          properties: {
            email: { type: 'string', description: "The customer's email." },
            orderNumber: { type: 'string', description: 'The order number.' },
          },
          required: ['email', 'orderNumber'],
          additionalProperties: false,
        },
      },
    })
  })
})

describe('dispatching a tool call', () => {
  it('each available tool carries the status phrase shown while it runs', () => {
    const { lookup, promo } = makeTools()
    const turn = newTurn([lookup, promo])

    expect(turn.tools().map((t) => t.status)).toEqual(['checking your order...', 'checking the clock...'])
  })

  it('runs the tool with parsed arguments and returns its facts and plays as JSON', () => {
    const { lookup, promo, lookupRun } = makeTools()
    const turn = newTurn([lookup, promo])

    const result = turn.dispatch('lookup_order', goodArgs)

    expect(lookupRun).toHaveBeenCalledWith({ email: 'jane@example.com', orderNumber: '#W002' }, false, []) // not a calm turn, and nothing typed yet
    expect(JSON.parse(result)).toEqual({
      facts: { status: 'delivered' },
      plays: [{ play: 'share_tracking', hint: 'Give the link.' }],
    })
  })

  it('answers a call to a tool that does not exist without throwing', () => {
    const { lookup, lookupRun } = makeTools()
    const turn = newTurn([lookup])

    expect(turn.dispatch('refund_order', '{}')).toContain('refund_order')
    expect(lookupRun).not.toHaveBeenCalled()
  })

  it('answers arguments that are not JSON without throwing or running the tool', () => {
    const { lookup, lookupRun } = makeTools()
    const turn = newTurn([lookup])

    expect(typeof turn.dispatch('lookup_order', '{"email": ')).toBe('string')
    expect(lookupRun).not.toHaveBeenCalled()
    expect(names(turn)).toEqual(['lookup_order'])
  })
})

describe('strikes: an argument the schema does not define', () => {
  it('first strike: does not run the tool, and tells the model which argument to drop', () => {
    const { lookup, promo, lookupRun } = makeTools()
    const turn = newTurn([lookup, promo])

    expect(turn.dispatch('lookup_order', extraArg)).toBe(
      'lookup_order does not take coupon. Its arguments are email, orderNumber. Call it again with only those.',
    )
    expect(lookupRun).not.toHaveBeenCalled()
    expect(names(turn)).toEqual(['lookup_order', 'issue_early_risers_code'])
  })

  it('second strike on the same tool removes it for the rest of the turn', () => {
    const { lookup, promo, lookupRun } = makeTools()
    const turn = newTurn([lookup, promo])
    const unavailable =
      "lookup_order is unavailable for the rest of this turn. Tell the customer you couldn't complete that step and suggest they ask again."

    turn.dispatch('lookup_order', extraArg)
    expect(turn.dispatch('lookup_order', extraArg)).toBe(unavailable)
    expect(names(turn)).toEqual(['issue_early_risers_code'])

    // Even a valid call is turned away once the tool is removed.
    expect(turn.dispatch('lookup_order', goodArgs)).toBe(unavailable)
    expect(lookupRun).not.toHaveBeenCalled()
  })

  it('counts strikes per tool, so one strike on each of two tools removes neither', () => {
    const { lookup, promo } = makeTools()
    const turn = newTurn([lookup, promo])

    turn.dispatch('lookup_order', extraArg)
    turn.dispatch('issue_early_risers_code', JSON.stringify({ coupon: 'X' }))

    expect(names(turn)).toEqual(['lookup_order', 'issue_early_risers_code'])
  })

  it('a new turn starts with every tool and no strikes', () => {
    const { lookup, lookupRun } = makeTools()
    const first = newTurn([lookup])
    first.dispatch('lookup_order', extraArg)
    first.dispatch('lookup_order', extraArg)
    expect(names(first)).toEqual([])

    const second = newTurn([lookup])
    second.dispatch('lookup_order', extraArg) // one strike in the new turn, not a third
    expect(names(second)).toEqual(['lookup_order'])
    second.dispatch('lookup_order', goodArgs)
    expect(lookupRun).toHaveBeenCalledTimes(1)
  })
})

describe('what is not a strike', () => {
  it('a wrong-typed value: the tool does not run, the model is told the field, and the tool stays', () => {
    const { lookup, lookupRun } = makeTools()
    const turn = newTurn([lookup])

    const first = turn.dispatch('lookup_order', wrongType)
    turn.dispatch('lookup_order', wrongType)
    turn.dispatch('lookup_order', wrongType)

    expect(first).toContain('email')
    expect(first).not.toContain('does not take')
    expect(lookupRun).not.toHaveBeenCalled()
    expect(names(turn)).toEqual(['lookup_order'])
  })

  it('a business refusal: it is a normal result, however often it happens', () => {
    const { promo, promoRun } = makeTools()
    const turn = newTurn([promo])

    turn.dispatch('issue_early_risers_code', '{}')
    turn.dispatch('issue_early_risers_code', '{}')
    const third = turn.dispatch('issue_early_risers_code', '{}')

    expect(JSON.parse(third)).toEqual({ facts: { code: null }, plays: [{ play: 'invite_back', hint: 'Give the hours.' }] })
    expect(promoRun).toHaveBeenCalledTimes(3)
    expect(names(turn)).toEqual(['issue_early_risers_code'])
  })
})

describe('a tool whose own code fails', () => {
  // Stands in for a tool that calls a real service, which can be down.
  function makeFailingTool() {
    const run = jest.fn((): never => {
      throw new Error('order service timed out')
    })
    const tool = defineTool({ name: 'lookup_order', description: 'Looks up one order.', status: 'checking your order...', schema: z.strictObject({}), run })
    return { tool, run }
  }

  it('does not crash the turn: the model is told the tool failed, why, and what to tell the customer', () => {
    const turn = newTurn([makeFailingTool().tool])

    const text = turn.dispatch('lookup_order', '{}')

    expect(text).toMatch(/^lookup_order failed: order service timed out\./)
    expect(text).toContain("Tell the customer you couldn't complete that step and suggest they ask again.")
  })

  it('is not offered or run again for the rest of the turn, and is back on the next turn', () => {
    const { tool, run } = makeFailingTool()
    const turn = newTurn([tool])
    turn.dispatch('lookup_order', '{}')

    const again = turn.dispatch('lookup_order', '{}')

    expect(names(turn)).toEqual([])
    expect(again).toContain('lookup_order is unavailable for the rest of this turn.')
    expect(run).toHaveBeenCalledTimes(1)
    expect(names(newTurn([tool]))).toEqual(['lookup_order'])
  })
})
