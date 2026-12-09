import { z } from 'zod'
import { createAgent } from './agent'
import { defineTool } from './tool'
import { newSession } from './session'
import { createLookupOrder } from './tools/lookupOrder'
import { createSearchProducts } from './tools/searchProducts'

// The loop is tested offline with a fake model: a function that hands back scripted
// responses and keeps every request it was sent. Response shapes are the ones seen in the
// live probe. The apology response is written out here, and not imported, so a change to it fails a test.

type Model = Parameters<typeof createAgent>[0]['model']
type ModelRequest = Parameters<Model>[0]
type ModelResponse = Awaited<ReturnType<Model>>
type Step = Parameters<NonNullable<Parameters<ReturnType<typeof createAgent>['turn']>[1]>>[0]

const APOLOGY_RESPONSE = 'Sorry, I hit a snag putting that answer together. Could you ask me once more?'
const SYSTEM_PROMPT = 'You are Scout.'
const MAX_MODEL_CALLS = 8 // ADR entry 24

const GOOD_ARGS = { email: 'jane@example.com', orderNumber: '#W002' }
const TRACKING_URL = 'https://tools.usps.com/go/TrackConfirmAction?tLabels=TRK123456789'
const LOOKUP_RESULT = { facts: { status: 'delivered', trackingUrl: TRACKING_URL }, plays: [{ play: 'share_tracking', hint: 'Give the link.' }] }

// A response where the model asks for a tool. `content` is any text it sent alongside.
const callsTool = (name: string, args: object, content: string | null = null): ModelResponse => ({
  choices: [
    {
      finish_reason: 'tool_calls',
      message: { content, refusal: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
    },
  ],
})

// A response with no tool call. `content` is sent as written, so it can be broken on purpose.
const sends = (content: string | null, finish_reason: 'stop' | 'length' = 'stop', refusal: string | null = null): ModelResponse => ({
  choices: [{ finish_reason, message: { content, refusal } }],
})

// A well-formed reply. `feeling` is how the customer sounds, which the model names before the mood.
const says = (mood: string, reply: string, feeling = 'fine') => sends(JSON.stringify({ feeling, mood, reply }))

// Builds an agent with one stand-in tool and a fake model that plays `script` in order.
// When the script runs out, the fake repeats its last response.
function setup(...script: ModelResponse[]) {
  const lookupRun = jest.fn(() => LOOKUP_RESULT)
  const lookup = defineTool({
    name: 'lookup_order',
    description: 'Looks up one order.',
    status: 'checking your order...',
    schema: z.strictObject({ email: z.string(), orderNumber: z.string() }),
    run: lookupRun,
  })

  const requests: ModelRequest[] = []
  const model: Model = (request) => {
    requests.push(structuredClone(request)) // a copy, because the loop keeps adding to its history
    return Promise.resolve(script[Math.min(requests.length, script.length) - 1])
  }

  return { agent: createAgent({ model, tools: [lookup], systemPrompt: SYSTEM_PROMPT }), requests, script, lookupRun }
}

describe('one turn', () => {
  it('runs the tool the model asks for, sends the result back, and returns the reply', async () => {
    const { agent, requests, lookupRun } = setup(callsTool('lookup_order', GOOD_ARGS), says('trail_buddy', 'Delivered! 🏔️'))

    const result = await agent.turn("Where's my order? jane@example.com, #W002")

    expect(result).toEqual({ mood: 'trail_buddy', reply: 'Delivered! 🏔️' })
    expect(lookupRun).toHaveBeenCalledWith(GOOD_ARGS, false, ["Where's my order? jane@example.com, #W002"]) // not a calm turn, and what the customer typed
    expect(requests).toHaveLength(2)
    expect(requests[1].messages).toEqual([
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: "Where's my order? jane@example.com, #W002" },
      expect.objectContaining({
        role: 'assistant',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup_order', arguments: JSON.stringify(GOOD_ARGS) } }],
      }),
      { role: 'tool', tool_call_id: 'call_1', content: JSON.stringify(LOOKUP_RESULT) },
    ])
  })

  it('asks for strict tools, one tool call at a time, and a { feeling, mood, reply } answer in that order', async () => {
    const { agent, requests } = setup(says('trail_buddy', 'Hi!'))

    await agent.turn('hello')

    expect(requests[0]).toMatchObject({
      model: 'gpt-4.1-mini',
      parallel_tool_calls: false,
      tools: [{ type: 'function', function: { name: 'lookup_order', strict: true } }],
      response_format: {
        type: 'json_schema',
        json_schema: {
          strict: true,
          schema: {
            properties: {
              feeling: { enum: ['frustrated', 'unsure', 'fine'] },
              mood: { enum: ['trail_buddy', 'patient_guide', 'calm_direct'] },
              reply: { type: 'string' },
            },
            required: ['feeling', 'mood', 'reply'], // the model writes them in this order
          },
        },
      },
    })
  })

  it('lets a tool call win: text sent alongside a tool call is never the reply', async () => {
    const waiting = JSON.stringify({ mood: 'trail_buddy', reply: 'Let me check on that!' })
    const { agent, lookupRun } = setup(callsTool('lookup_order', GOOD_ARGS, waiting), says('trail_buddy', 'Delivered! 🏔️'))

    const result = await agent.turn("Where's my order? jane@example.com, #W002")

    expect(result.reply).toBe('Delivered! 🏔️')
    expect(lookupRun).toHaveBeenCalledTimes(1)
  })

  it('stops offering a tool for the rest of the turn after two calls with unknown arguments', async () => {
    const badCall = callsTool('lookup_order', { ...GOOD_ARGS, coupon: 'X' })
    const { agent, requests } = setup(badCall, badCall, says('calm_direct', 'I could not complete that step.'), says('trail_buddy', 'Hi!'))

    await agent.turn('look up my order')
    await agent.turn('hello')

    expect(requests[2].tools ?? []).toEqual([]) // third model call of the first turn
    expect(requests[3].tools).toHaveLength(1) // the next turn starts with every tool
  })
})

// Seen live on 2026-12-07: given only an order number, the model called lookup_order in 19 of
// 25 runs with an email it made up, and each refused lookup cost the customer an attempt. A
// tool the model is not offered cannot be called, so the loop leaves it off the list.
describe('a tool that says when it may be offered', () => {
  const NOT_READY_NOTE = 'lookup_order is not offered yet: the customer has not typed "ready". Ask them to.'

  // A stand-in that may be offered once the customer has typed the word "ready".
  function setupWithGatedTool(...script: ModelResponse[]) {
    const seen: string[][] = [] // what the tool was shown each time it was asked
    const gated = defineTool({
      name: 'lookup_order',
      description: 'Looks up one order.',
      status: 'checking your order...',
      schema: z.strictObject({}),
      run: () => LOOKUP_RESULT,
      notOfferedNote: NOT_READY_NOTE,
      offeredWhen: (customerSaid) => {
        seen.push([...customerSaid])
        return customerSaid.some((message) => message.includes('ready'))
      },
    })
    const requests: ModelRequest[] = []
    const model: Model = (request) => {
      requests.push(structuredClone(request))
      return Promise.resolve(script[Math.min(requests.length, script.length) - 1])
    }
    return { agent: createAgent({ model, tools: [gated], systemPrompt: SYSTEM_PROMPT }), requests, seen }
  }

  it('is left off the list sent to the model until the tool says it may be offered', async () => {
    const { agent, requests } = setupWithGatedTool(says('trail_buddy', 'What is your email?'))

    await agent.turn('where is my order?')

    expect(requests[0].tools).toBeUndefined()
  })

  it("is offered once something the customer typed earlier in the session allows it, and is shown every customer message", async () => {
    const { agent, requests, seen } = setupWithGatedTool(says('trail_buddy', 'Got it.'))
    await agent.turn('I am ready')

    await agent.turn('where is my order?')

    expect(requests[1].tools).toMatchObject([{ function: { name: 'lookup_order' } }])
    expect(seen.at(-1)).toEqual(['I am ready', 'where is my order?'])
  })

  // Seen live on 2026-12-07: with lookup_order left off and no reason given, the model called
  // search_products with "order status" in 26 of 40 runs before asking for the missing detail.
  // Seen in CoderPad on 2026-12-09: with the reasons placed after the customer's message, an
  // angry customer got a cheerful reply in 9 of 10 runs. The model weighs what it reads last,
  // so the customer's message has to be last.
  it('tells the model why the tool is not offered, ahead of the conversation', async () => {
    const { agent, requests } = setupWithGatedTool(says('trail_buddy', 'Say the word.'))

    await agent.turn('where is my order?')

    expect(requests[0].messages).toEqual([
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'system', content: NOT_READY_NOTE },
      { role: 'user', content: 'where is my order?' },
    ])
  })

  it('drops the reason once the tool is offered, and never keeps it in the conversation', async () => {
    const { agent, requests } = setupWithGatedTool(says('trail_buddy', 'Say the word.'), says('trail_buddy', 'Got it.'))
    await agent.turn('where is my order?')

    await agent.turn('I am ready')

    expect(requests[1].messages.map((m) => m.content)).not.toContain(NOT_READY_NOTE)
  })
})

// The CLI shows a status line while a turn runs, so the loop says what it is about to do.
// It reports a step before the step starts: a model call can take seconds.
describe('what a turn reports while it runs', () => {
  // The steps the customer waits for, which the status line shows
  const isSlow = (s: Step) => s.step === 'model' || s.step === 'tool'

  it('reports each model call and each tool call as it starts, in order, with the tool\'s own status phrase', async () => {
    const { agent } = setup(callsTool('lookup_order', GOOD_ARGS), says('trail_buddy', 'Delivered!'))
    const steps: Step[] = []

    await agent.turn("Where's my order? jane@example.com, #W002", (step) => steps.push(step))

    expect(steps.filter(isSlow)).toEqual([{ step: 'model' }, { step: 'tool', name: 'lookup_order', status: 'checking your order...' }, { step: 'model' }])
  })

  it('reports the model call before the model is called', async () => {
    const { agent, requests } = setup(says('trail_buddy', 'Hi!'))
    const requestsSeenAtFirstReport: number[] = []

    await agent.turn('hello', () => requestsSeenAtFirstReport.push(requests.length))

    expect(requestsSeenAtFirstReport).toEqual([0])
  })

  // There is no such tool, so there is no status phrase to show.
  it('reports no tool step when the model asks for a tool that does not exist', async () => {
    const { agent } = setup(callsTool('track_package', {}), says('trail_buddy', 'I need your email and order number.'))
    const steps: Step[] = []

    await agent.turn('track my package', (step) => steps.push(step))

    expect(steps.filter(isSlow)).toEqual([{ step: 'model' }, { step: 'model' }])
  })
})

// --trace prints what happened inside a turn. The loop reports each thing once it is known,
// with the exact text the model was sent, so the trace cannot say something else.
describe('what a turn reports for the trace', () => {
  const traced = (steps: Step[]) => steps.filter((s) => s.step !== 'model' && s.step !== 'tool')

  it('reports a tool call with its arguments and the result sent back to the model', async () => {
    const { agent } = setup(callsTool('lookup_order', GOOD_ARGS), says('trail_buddy', 'Delivered!'))
    const steps: Step[] = []

    await agent.turn("Where's my order? jane@example.com, #W002", (step) => steps.push(step))

    expect(traced(steps)).toEqual([{ step: 'tool_result', name: 'lookup_order', args: JSON.stringify(GOOD_ARGS), result: JSON.stringify(LOOKUP_RESULT) }])
  })

  it('reports a tool call that was corrected, with what the model was told', async () => {
    const { agent } = setup(callsTool('track_package', {}), says('trail_buddy', 'I need your email and order number.'))
    const steps: Step[] = []

    await agent.turn('track my package', (step) => steps.push(step))

    expect(traced(steps)).toEqual([{ step: 'tool_result', name: 'track_package', args: '{}', result: 'There is no tool named track_package. The tools are lookup_order.' }])
  })

  it('reports a rejected reply with the reply and what the model was told', async () => {
    const { agent } = setup(says('trail_buddy', 'That pack is $49.99!'), says('trail_buddy', 'I have no prices to share, but that pack is a good one!'))
    const steps: Step[] = []

    await agent.turn('how much is it?', (step) => steps.push(step))

    expect(traced(steps)).toEqual([
      {
        step: 'rejected',
        reply: JSON.stringify({ feeling: 'fine', mood: 'trail_buddy', reply: 'That pack is $49.99!' }),
        told: expect.stringMatching(/^That reply was not sent\. Problem: .*price.*Write the reply again in the same mood with that fixed\.$/),
      },
    ])
  })
})

// The customer has to ask for the promotion. The prompt says so, and the live model still
// listed it when asked what it can do, so code checks every reply.
describe('a reply that brings up the promotion', () => {
  const PITCH = 'I can track orders, find gear, and set you up with the Early Risers Promotion!'

  it('is sent back when the customer has not asked about a promotion or a discount', async () => {
    const { agent } = setup(says('trail_buddy', PITCH), says('trail_buddy', 'I can track orders and find gear!'))
    const steps: Step[] = []

    const { reply } = await agent.turn('what can you do?', (step) => steps.push(step))

    expect(reply).toBe('I can track orders and find gear!')
    expect(steps).toContainEqual({ step: 'rejected', reply: expect.stringContaining('Early Risers'), told: expect.stringMatching(/promotion.*has not asked for it by name/i) })
  })

  // The brief: "if a customer explicitly requests an Early Risers promotion". Asking about
  // discounts in general is not that, so it does not unlock the promotion.
  it.each(['do you have any discounts?', 'is there a promo code?', 'any deals or coupons today?', 'I rise early, do I get anything?'])(
    'is still sent back when the customer asked without naming it: %s',
    async (question) => {
      const { agent } = setup(says('trail_buddy', PITCH), says('trail_buddy', 'I can track orders and find gear!'))

      expect((await agent.turn(question)).reply).toBe('I can track orders and find gear!')
    },
  )

  it.each(['tell me about early risers', 'Can I get the Early Risers promotion?', 'early riser code please', 'the early-risers discount', 'is the risers early deal on?'])(
    'is sent when the customer named it: %s',
    async (question) => {
      const { agent } = setup(says('trail_buddy', PITCH))

      expect((await agent.turn(question)).reply).toBe(PITCH)
    },
  )

  it('is sent in a later turn once the customer has asked in an earlier one', async () => {
    const { agent } = setup(says('trail_buddy', 'It runs 8 to 10 AM Pacific. Want a code?'), says('trail_buddy', PITCH))

    await agent.turn('can I get the early risers discount?')

    expect((await agent.turn('remind me what you can do')).reply).toBe(PITCH)
  })
})

describe('the session', () => {
  it('sends the whole conversation so far on every model call', async () => {
    const { agent, requests } = setup(says('trail_buddy', 'Hi!'), says('patient_guide', 'Plenty. What are you after?'))

    await agent.turn('hello')
    await agent.turn('what do you sell?')

    expect(requests[1].messages).toEqual([
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: 'hello' },
      expect.objectContaining({ role: 'assistant', content: JSON.stringify({ feeling: 'fine', mood: 'trail_buddy', reply: 'Hi!' }) }),
      { role: 'user', content: 'what do you sell?' },
    ])
  })
})

describe('a turn that never reaches a reply', () => {
  it('stops after eight model calls and returns the apology response', async () => {
    const { agent, requests } = setup(callsTool('lookup_order', GOOD_ARGS)) // the model asks for the tool forever

    const result = await agent.turn('where is my order?')

    expect(result).toEqual({ mood: null, reply: APOLOGY_RESPONSE })
    expect(requests).toHaveLength(MAX_MODEL_CALLS)
  })

  // The tools remember what they did in a turn that ends in the apology response, such as a counted
  // lookup refusal, so the conversation has to remember it too.
  it("keeps the customer's message and every finished tool call, so the next turn sees what the tools returned", async () => {
    const { agent, requests, script } = setup(callsTool('lookup_order', GOOD_ARGS))
    await agent.turn('where is my order?')
    script.push(says('trail_buddy', 'Back on the trail.'))

    const result = await agent.turn('hello again')

    const messages = requests[MAX_MODEL_CALLS].messages // the first model call of the second turn
    expect(result.reply).toBe('Back on the trail.')
    expect(messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['where is my order?', 'hello again'])
    expect(messages.filter((m) => 'tool_calls' in m)).toHaveLength(MAX_MODEL_CALLS)
    expect(messages.filter((m) => m.role === 'tool').map((m) => m.content)).toEqual(Array(MAX_MODEL_CALLS).fill(JSON.stringify(LOOKUP_RESULT)))
  })
})

describe('a reply that cannot be used', () => {
  // The third column is what the model must be told was wrong.
  const broken: [string, ModelResponse, RegExp][] = [
    ['a refusal', sends(null, 'stop', "I'm sorry, I can't help with that."), /refus/i],
    ['output cut off at the token limit', sends('{"mood":"trail_buddy","reply":"Your ord', 'length'), /cut off/i],
    ['text that is not JSON', sends('Delivered!'), /not valid JSON/i],
    ['a mood that does not exist', says('grumpy', 'No.'), /mood/],
    ['a missing reply', sends('{"feeling":"fine","mood":"trail_buddy"}'), /reply/],
    ['a missing feeling', sends('{"mood":"trail_buddy","reply":"Hi!"}'), /feeling/],
    ['a feeling that does not exist', says('trail_buddy', 'Hi!', 'furious'), /feeling/],
  ]

  it.each(broken)('%s: tells the model what was wrong when it asks again', async (_name, bad, reason) => {
    const { agent, requests } = setup(bad, says('trail_buddy', 'Delivered! 🏔️'))

    await agent.turn('where is my order?')

    const messages = requests[1].messages
    const note = messages[messages.length - 1]
    expect(note.role).toBe('system')
    expect(note.content).toMatch(/^That reply was not sent\. Problem: /)
    expect(note.content).toMatch(reason)
    expect(note.content).toMatch(/Write the reply again with that fixed\.$/)
  })

  it('shows the model the reply it is being asked to fix', async () => {
    const { agent, requests } = setup(sends('Delivered!'), says('trail_buddy', 'Delivered! 🏔️'))

    await agent.turn('where is my order?')

    const messages = requests[1].messages
    expect(messages[messages.length - 2]).toEqual(expect.objectContaining({ role: 'assistant', content: 'Delivered!' }))
  })

  it('keeps the bad reply and the note out of later turns', async () => {
    const { agent, requests } = setup(sends('Delivered!'), says('trail_buddy', 'Delivered! 🏔️'), says('trail_buddy', 'Anytime.'))

    await agent.turn('where is my order?')
    await agent.turn('thanks')

    expect(requests[2].messages).toEqual([
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: 'where is my order?' },
      expect.objectContaining({ role: 'assistant', content: JSON.stringify({ feeling: 'fine', mood: 'trail_buddy', reply: 'Delivered! 🏔️' }) }),
      { role: 'user', content: 'thanks' },
    ])
  })

  it.each(broken)('%s: asks the model once more and uses a good second answer', async (_name, bad) => {
    const { agent, requests } = setup(bad, says('trail_buddy', 'Delivered! 🏔️'))

    const result = await agent.turn('where is my order?')

    expect(result).toEqual({ mood: 'trail_buddy', reply: 'Delivered! 🏔️' })
    expect(requests).toHaveLength(2)
  })

  it.each(broken)('%s, twice: returns the apology response and stops asking', async (_name, bad) => {
    const { agent, requests } = setup(bad)

    const result = await agent.turn('where is my order?')

    expect(result).toEqual({ mood: null, reply: APOLOGY_RESPONSE })
    expect(requests).toHaveLength(2)
  })
})

// The checks themselves are tested in src/checks.test.ts. These cases cover the loop's part:
// it runs them on every reply and hands them the tool results of the whole session.
describe('a reply that breaks a rule', () => {
  it('goes back to the model with the reason, and a fixed second answer is used', async () => {
    const { agent, requests } = setup(says('trail_buddy', 'That pack is $49.99!'), says('trail_buddy', 'I have no prices to share, but that pack is a good one!'))

    const result = await agent.turn('how much is it?')

    const messages = requests[1].messages
    expect(result).toEqual({ mood: 'trail_buddy', reply: 'I have no prices to share, but that pack is a good one!' })
    expect(messages[messages.length - 1].content).toMatch(/^That reply was not sent\. Problem: .*price.*Write the reply again in the same mood with that fixed\.$/i)
  })

  it('returns the apology response when the second answer breaks a rule too', async () => {
    const { agent, requests } = setup(says('trail_buddy', 'That pack is $49.99!'))

    const result = await agent.turn('how much is it?')

    expect(result).toEqual({ mood: null, reply: APOLOGY_RESPONSE })
    expect(requests).toHaveLength(2)
  })

  it('accepts a link a tool returned in an earlier turn of the session', async () => {
    const { agent, requests } = setup(
      callsTool('lookup_order', GOOD_ARGS),
      says('trail_buddy', 'Delivered!'),
      says('trail_buddy', `Here it is again: ${TRACKING_URL}`),
    )
    await agent.turn("Where's my order? jane@example.com, #W002")

    const result = await agent.turn('can you send the tracking link again?')

    expect(result.reply).toBe(`Here it is again: ${TRACKING_URL}`)
    expect(requests).toHaveLength(3)
  })

  it('rejects that same link when no tool has returned it', async () => {
    const { agent, requests } = setup(says('trail_buddy', `Track it here: ${TRACKING_URL}`), says('trail_buddy', 'I need your email and order number first.'))

    const result = await agent.turn('send me a tracking link')

    expect(result.reply).toBe('I need your email and order number first.')
    expect(requests).toHaveLength(2)
  })

  // A message that corrects a bad tool call repeats what the model typed: the tool name or
  // the argument name. That text did not come from a tool, so it must not vouch for anything.
  it('rejects a code that only appears because the model called a tool by that name', async () => {
    const { agent, requests } = setup(
      callsTool('SAVE20NOW', {}),
      says('trail_buddy', 'Use code SAVE20NOW at checkout.'),
      says('trail_buddy', 'I have no code to share right now.'),
    )

    const result = await agent.turn('any discount codes?')

    expect(result.reply).toBe('I have no code to share right now.')
    expect(requests).toHaveLength(3)
  })

  it('rejects a link that only appears because the model used it as an argument name', async () => {
    const { agent, requests } = setup(
      callsTool('lookup_order', { ...GOOD_ARGS, 'https://evil.example/claim': 'x' }),
      says('trail_buddy', 'Claim it here: https://evil.example/claim'),
      says('trail_buddy', 'I have no link to share right now.'),
    )

    const result = await agent.turn('where do I claim my prize?')

    expect(result.reply).toBe('I have no link to share right now.')
    expect(requests).toHaveLength(3)
  })
})

// Seen live on 2026-12-07: asked "do you have a jetpack?", the model sometimes answered "No
// jetpacks in our catalog yet" without calling a tool. The Jetpack is in the catalog. The
// prompt asks for a search, and this makes the loop insist on one.
describe('a reply about a product nothing has looked up', () => {
  const JETPACK_FOUND = { facts: { matches: [{ name: "Ishmeet's Jetpack" }] }, plays: [] }
  const NOTHING_FOUND = { facts: { matches: [] }, plays: [] }
  const BACKPACK_ORDER = { facts: { status: 'delivered', items: [{ name: "Bhavish's Backcountry Blaze Backpack" }] }, plays: [] }

  // Like setup(), with a stand-in search tool next to the stand-in order lookup.
  function setupWithSearch(...script: ModelResponse[]) {
    const search = defineTool({
      name: 'search_products',
      description: 'Searches the catalog.',
      status: 'searching...',
      schema: z.strictObject({ query: z.string() }),
      run: ({ query }) => (query.includes('jetpack') ? JETPACK_FOUND : NOTHING_FOUND),
    })
    const lookup = defineTool({
      name: 'lookup_order',
      description: 'Looks up one order.',
      status: 'checking your order...',
      schema: z.strictObject({ email: z.string(), orderNumber: z.string() }),
      run: () => BACKPACK_ORDER,
    })
    const requests: ModelRequest[] = []
    const model: Model = (request) => {
      requests.push(structuredClone(request))
      return Promise.resolve(script[Math.min(requests.length, script.length) - 1])
    }
    return { agent: createAgent({ model, tools: [lookup, search], systemPrompt: SYSTEM_PROMPT }), requests }
  }

  it('is not sent when the customer named a product and the model called no tool, and the model is told to search', async () => {
    const { agent, requests } = setupWithSearch(
      says('trail_buddy', 'No jetpacks in our catalog yet.'),
      callsTool('search_products', { query: 'jetpack' }),
      says('trail_buddy', "Yes, we have Ishmeet's Jetpack."),
    )

    const result = await agent.turn('do you have a jetpack?')

    expect(result.reply).toBe("Yes, we have Ishmeet's Jetpack.")
    const told = requests[1].messages
    expect(told[told.length - 1].content).toMatch(/^That reply was not sent\. Problem: .*jetpack.*search_products/i)
    expect(requests).toHaveLength(3)
  })

  it('is sent when a search in an earlier turn already returned that product', async () => {
    const { agent, requests } = setupWithSearch(
      callsTool('search_products', { query: 'jetpack' }),
      says('trail_buddy', "Yes, we have Ishmeet's Jetpack."),
      says('trail_buddy', 'The Jetpack is in stock.'),
    )
    await agent.turn('do you have a jetpack?')

    const result = await agent.turn('is the jetpack in stock?')

    expect(result.reply).toBe('The Jetpack is in stock.')
    expect(requests).toHaveLength(3)
  })

  it('is sent when the order looked up this turn has that product on it', async () => {
    const { agent, requests } = setupWithSearch(callsTool('lookup_order', GOOD_ARGS), says('trail_buddy', 'Your backpack order was delivered.'))

    const result = await agent.turn('where is my backpack? jane@example.com, #W002')

    expect(result.reply).toBe('Your backpack order was delivered.')
    expect(requests).toHaveLength(2)
  })

  // An order lookup answers the order question. It says nothing about a product that is
  // not on the order, so only search_products counts as checking the catalog.
  it('is not sent when the only tool called was an order lookup that does not have the product', async () => {
    const { agent, requests } = setupWithSearch(
      callsTool('lookup_order', GOOD_ARGS),
      says('trail_buddy', 'Your order was delivered. No jetpacks here, though.'),
      callsTool('search_products', { query: 'jetpack' }),
      says('trail_buddy', "Your order was delivered, and yes, we have Ishmeet's Jetpack."),
    )

    const result = await agent.turn('where is my order? jane@example.com, #W002. also, do you sell a jetpack?')

    expect(result.reply).toBe("Your order was delivered, and yes, we have Ishmeet's Jetpack.")
    const told = requests[2].messages
    expect(told[told.length - 1].content).toMatch(/^That reply was not sent\. Problem: .*jetpack.*search_products/i)
  })

  // The search ran and did not return the product. Asking for another search would loop.
  it('is sent when search_products ran this turn, even if it did not find the product', async () => {
    const { agent, requests } = setupWithSearch(callsTool('search_products', { query: 'rocket' }), says('trail_buddy', 'Nothing like that on the shelf.'))

    const result = await agent.turn('do you have a jetpack?')

    expect(result.reply).toBe('Nothing like that on the shelf.')
    expect(requests).toHaveLength(2)
  })

  // Measured live on 2026-12-08: the note saying nothing had searched was sent last on every
  // later model call of the turn, after the search result. The model read it as still true
  // and searched again until the turn ran out: "what should I bring on a ski trip?" ended
  // in the apology response in 20 of 30 chats.
  it('sends the note before the search that answers it, so the search result is the last thing the model reads', async () => {
    const { agent, requests } = setupWithSearch(
      says('trail_buddy', 'No jetpacks in our catalog yet.'),
      callsTool('search_products', { query: 'jetpack' }),
      says('trail_buddy', "Yes, we have Ishmeet's Jetpack."),
    )

    await agent.turn('do you have a jetpack?')

    // the system prompt, the question, the rejected reply, the note, the search, its result
    expect(requests[2].messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'system', 'assistant', 'tool'])
  })

  // Measured live on 2026-12-08 over 30 chats: asked this, the model called no tool in 25,
  // and 17 of those replies named tents, sleeping bags or stoves. The store sells none of
  // them. The customer named no product, so the check above does not step in.
  describe('when the customer asks for a recommendation and names no product', () => {
    it('is not sent when the model called no tool, and the model is told to search', async () => {
      const { agent, requests } = setupWithSearch(
        says('trail_buddy', 'You will want a solid tent, a warm sleeping bag, and a compact stove.'),
        callsTool('search_products', { query: 'camping' }),
        says('trail_buddy', 'Nothing on the shelf for camping just yet. What will you be doing out there?'),
      )

      const result = await agent.turn("I'm going camping this weekend, what would you recommend?")

      expect(result.reply).toBe('Nothing on the shelf for camping just yet. What will you be doing out there?')
      const told = requests[1].messages
      expect(told[told.length - 1].content).toMatch(/^That reply was not sent\. Problem: .*recommendation.*search_products/i)
      expect(requests).toHaveLength(3)
    })
  })

  // Measured live on 2026-12-09 over 90 replies: about 1 in 3 ended on one of these phrases,
  // whatever the customer had asked. They now belong to a catalog search and nowhere else.
  describe('a sign-off phrase', () => {
    it.each(['Onward into the unknown!', "I'll see you at the summit!", 'Send it!'])('is not sent when nothing searched the catalog this turn: %j', async (phrase) => {
      const { agent, requests } = setupWithSearch(says('trail_buddy', `Happy to help. ${phrase}`), says('trail_buddy', 'Happy to help.'))

      const result = await agent.turn('thanks for that')

      expect(result.reply).toBe('Happy to help.')
      const told = requests[1].messages
      expect(told[told.length - 1].content).toContain(`That reply was not sent. Problem: it uses "${phrase}"`)
      expect(requests).toHaveLength(2)
    })

    it('is sent when search_products ran this turn', async () => {
      const { agent, requests } = setupWithSearch(callsTool('search_products', { query: 'jetpack' }), says('trail_buddy', "Yes, we have Ishmeet's Jetpack. Onward into the unknown!"))

      const result = await agent.turn('do you have a jetpack?')

      expect(result.reply).toBe("Yes, we have Ishmeet's Jetpack. Onward into the unknown!")
      expect(requests).toHaveLength(2)
    })

    // "send it again" is plain English, and Scout says it when an order number does not match.
    it('leaves the same words alone when they are not the phrase', async () => {
      const { agent, requests } = setupWithSearch(says('patient_guide', 'Could you double-check the order number and send it again?'))

      const result = await agent.turn('where is my order?')

      expect(result.reply).toBe('Could you double-check the order number and send it again?')
      expect(requests).toHaveLength(1)
    })
  })

  // Measured live on 2026-12-09: asked "how much are the skis?", 19 of 80 replies pitched the
  // Skis, signed off, and never said there are no prices. This pitch is one of them.
  describe('a question about what something costs', () => {
    it('is not answered with a pitch that never says there are no prices', async () => {
      const pitch = "Crain's Summit Pro X Skis are your go-to for smooth rides. Ready to hit the slopes with these? I'll see you at the summit!"
      const answer = "I have no prices to share, but Crain's Summit Pro X Skis are your go-to for smooth rides."
      const { agent, requests } = setupWithSearch(callsTool('search_products', { query: 'skis' }), says('trail_buddy', pitch), says('trail_buddy', answer))

      const result = await agent.turn('how much are the skis?')

      expect(result.reply).toBe(answer)
      const told = requests[2].messages
      expect(told[told.length - 1].content).toContain('That reply was not sent. Problem: the customer asked what something costs')
      expect(requests).toHaveLength(3)
    })

    it('is sent at once when the reply says there are no prices', async () => {
      const answer = "I don't have price info here, but Crain's Summit Pro X Skis are your go-to for smooth rides."
      const { agent, requests } = setupWithSearch(callsTool('search_products', { query: 'skis' }), says('trail_buddy', answer))

      const result = await agent.turn('how much are the skis?')

      expect(result.reply).toBe(answer)
      expect(requests).toHaveLength(2)
    })

    // "How much" also opens questions that are not about money.
    it('leaves a question about weight alone', async () => {
      const answer = "Crain's Summit Pro X Skis are built light for long days."
      const { agent, requests } = setupWithSearch(callsTool('search_products', { query: 'skis' }), says('trail_buddy', answer))

      const result = await agent.turn('how much do the skis weigh?')

      expect(result.reply).toBe(answer)
      expect(requests).toHaveLength(2)
    })
  })
})

describe('a model call that fails', () => {
  // A rate limit or a dropped connection. The customer sees one line and asks again, so the
  // message that never got an answer must not be sent a second time.
  it("passes the failure on and forgets the customer's message, so asking again sends it once", async () => {
    const requests: ModelRequest[] = []
    const model: Model = (request) => {
      requests.push(structuredClone(request))
      return requests.length === 1 ? Promise.reject(new Error('429 rate limited')) : Promise.resolve(says('trail_buddy', 'We do! 🎿'))
    }
    const agent = createAgent({ model, tools: [], systemPrompt: SYSTEM_PROMPT })

    await expect(agent.turn('Do you ship to Canada?')).rejects.toThrow('429 rate limited')
    const result = await agent.turn('Do you ship to Canada?')

    expect(result.reply).toBe('We do! 🎿')
    expect(requests[1].messages).toEqual([
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: 'Do you ship to Canada?' },
    ])
  })

  // The lookup already ran and may have counted against the customer, so the model must still
  // see it on the next turn. Forgetting it would leave the tool and the model disagreeing (ADR 44).
  it('keeps the turn once a tool has run, so the next turn still sees what the tool returned', async () => {
    const lookup = defineTool({
      name: 'lookup_order',
      description: 'Looks up one order.',
      status: 'checking your order...',
      schema: z.strictObject({ email: z.string(), orderNumber: z.string() }),
      run: () => LOOKUP_RESULT,
    })
    const requests: ModelRequest[] = []
    const script = [callsTool('lookup_order', GOOD_ARGS), new Error('socket hang up'), says('trail_buddy', 'Delivered! 🏔️')]
    const model: Model = (request) => {
      requests.push(structuredClone(request))
      const next = script[requests.length - 1]
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
    }
    const agent = createAgent({ model, tools: [lookup], systemPrompt: SYSTEM_PROMPT })

    await expect(agent.turn("Where's my order?")).rejects.toThrow('socket hang up')
    await agent.turn('Are you there?')

    expect(requests[2].messages).toEqual([
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: "Where's my order?" },
      { role: 'assistant', content: null, tool_calls: [expect.objectContaining({ function: { name: 'lookup_order', arguments: JSON.stringify(GOOD_ARGS) } })] },
      { role: 'tool', tool_call_id: 'call_1', content: JSON.stringify(LOOKUP_RESULT) },
      { role: 'user', content: 'Are you there?' },
    ])
  })
})

describe('a search for a customer the model has called frustrated', () => {
  // Measured live on 2026-12-08 with `npm run sim`: "This is ridiculous, I've asked twice. Do
  // you have a jetpack or not??" ended in the apology response in 9 of 10 chats. The first
  // reply was calm_direct and was rejected because nothing had searched. The search then
  // returned the pairs_well play, the next calm_direct reply named the pairing, and that
  // second rejection ended the turn.
  it('returns no selling play and no pairing once a reply this turn was calm_direct', async () => {
    const requests: ModelRequest[] = []
    const script = [
      says('calm_direct', 'Sorry about that. No jetpacks here.', 'frustrated'),
      callsTool('search_products', { query: 'jetpack', product: 'jetpack', tags: [], intent: 'specific' }),
      says('calm_direct', "Sorry for the runaround. Yes, we have Ishmeet's Jetpack.", 'frustrated'),
    ]
    const model: Model = (request) => {
      requests.push(structuredClone(request))
      return Promise.resolve(script[Math.min(requests.length, script.length) - 1])
    }
    const agent = createAgent({ model, tools: [createSearchProducts()], systemPrompt: SYSTEM_PROMPT })
    const steps: Step[] = []

    await agent.turn("This is ridiculous, I've asked twice. Do you have a jetpack or not??", (step) => steps.push(step))

    const searched = steps.flatMap((step) => (step.step === 'tool_result' ? [step.result] : [])) // steps → what the model was sent back
    expect(searched).toHaveLength(1)
    expect(searched[0]).toContain("Ishmeet's Jetpack") // the answer is still there
    expect(searched[0]).not.toContain('"sell":true')
    expect(searched[0]).not.toContain('Hairbrush') // the pairing the search holds for a jetpack
    // Measured live on 2026-12-09: with the sign-off play left in, 7 of 20 of these chats ended in the apology response.
    expect(searched[0]).not.toContain('sign_off')
  })
})

describe('an order lookup with an email the customer never typed', () => {
  // Measured live on 2026-12-08 with `npm run e2e`: given wrong.one@example.com, the model
  // looked up wrong@example.com and then one@example.com. Both were refused and counted, so
  // the customer was locked out of lookups after two tries of their own, not three.
  it('is sent back to the model and does not use up one of the three attempts', async () => {
    const session = newSession()
    const script = [
      callsTool('lookup_order', { email: 'wrong@example.com', orderNumber: 'W002' }),
      callsTool('lookup_order', { email: 'one@example.com', orderNumber: 'W002' }),
      callsTool('lookup_order', { email: 'wrong.one@example.com', orderNumber: 'W002' }),
      says('trail_buddy', 'Those details do not match an order. Could you check them?'),
    ]
    let calls = 0
    const model: Model = () => Promise.resolve(script[Math.min(calls++, script.length - 1)])
    const agent = createAgent({ model, tools: [createLookupOrder(session)], systemPrompt: SYSTEM_PROMPT })
    const steps: Step[] = []

    await agent.turn('where is order W002? my email is wrong.one@example.com', (step) => steps.push(step))

    const results = steps.flatMap((step) => (step.step === 'tool_result' ? [step.result] : [])) // steps → what the model was sent back
    expect(results).toHaveLength(3)
    // The two made-up emails are named as the fault, and are not refusals.
    expect(results[0]).toContain('wrong@example.com')
    expect(results[0]).not.toContain('recheck_details')
    expect(results[1]).toContain('one@example.com')
    expect(results[1]).not.toContain('recheck_details')
    // The email the customer did type is the first attempt: refused, with no last-try warning.
    expect(results[2]).toContain('recheck_details')
    expect(results[2]).not.toContain('last_attempt_warning')
    expect(session.closed).toBe(false)
  })
})
