import { z } from 'zod'
import { createAgent } from './agent'
import { goodbye, runChat } from './chat'
import { newSession } from './session'
import { defineTool } from './tool'

// The chat is tested offline with three fakes: typed lines stand in for the keyboard, an
// array stands in for the screen, and a scripted model stands in for OpenAI. Scout itself is
// real, so these cases cover the path from a typed line to a printed reply.

type Model = Parameters<typeof createAgent>[0]['model']
type ModelRequest = Parameters<Model>[0]

const GREETING = "Scout here, from Sierra Outfitters. 🏔️ Ask me about an order or our gear. Type 'quit' when you're done."
const GOODBYE = 'Happy trails! 🌲' // the goodbye these chats draw: `setup` fixes the draw at 0
const PROMPT = 'You: '
const RETRY_OFFER = 'Scout: Sorry, I lost my connection for a moment. Would you like me to retry? (y/n)'

// A failure as the OpenAI client throws it: OpenAI's words in the message, its HTTP status beside it.
const fails = (status: number, message: string) => Object.assign(new Error(message), { status })

// What the model answers, in the { feeling, mood, reply } shape the loop reads.
const says = (reply: string, mood = 'trail_buddy') => ({
  choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ feeling: 'fine', mood, reply }), refusal: null } }],
})
// What the model answers to a frustrated customer.
const saysCalmly = (reply: string) => says(reply, 'calm_direct')

// What the model answers when it asks for the stand-in order lookup instead of replying.
const CALLS_LOOKUP = {
  choices: [
    {
      finish_reason: 'tool_calls',
      message: { content: null, refusal: null, tool_calls: [{ id: 'call_1', type: 'function' as const, function: { name: 'lookup_order', arguments: '{}' } }] },
    },
  ],
}
const lookup = defineTool({
  name: 'lookup_order',
  description: 'Looks up one order.',
  status: 'checking your order...',
  schema: z.strictObject({}),
  run: () => ({ facts: { status: 'delivered' }, plays: [] }),
})

// Starts a chat where the customer types `typed`, one line per prompt, then presses Ctrl+D.
// The model answers with `replies` in order. An Error in the list is a call that failed,
// and CALLS_LOOKUP is the model asking for the order lookup. `trace` stands in for --trace.
// `typedAt` is the clock: the time in milliseconds at which each line is typed, all 0 when left out.
function setup(typed: string[], replies: (string | Error | typeof CALLS_LOOKUP | ReturnType<typeof says>)[] = [], closesOnCall = 0, trace = false, typedAt: number[] = []) {
  const screen: string[] = [] // every line printed
  const log: string[] = [] // every line written for whoever runs the app, not for the customer
  const timeline: string[] = [] // printed lines and status changes together, in the order they happened
  const prompts: string[] = [] // every prompt shown before a line is typed
  const requests: ModelRequest[] = []
  const session = newSession()
  const model: Model = (request) => {
    requests.push(structuredClone(request))
    if (closesOnCall === requests.length) session.closed = true // stands in for lookup_order closing the chat
    const reply = replies[requests.length - 1]
    if (reply instanceof Error) return Promise.reject(reply)
    return Promise.resolve(typeof reply === 'string' ? says(reply) : reply)
  }
  const lines = [...typed]

  const chat = runChat({
    agent: createAgent({ model, tools: [lookup], systemPrompt: 'You are Scout.' }),
    session,
    trace,
    now: () => typedAt[prompts.length - 1] ?? 0, // the time the latest line was typed
    random: () => 0, // the draw for the goodbye, fixed so every chat here ends the same way
    print: (line) => {
      screen.push(line)
      timeline.push(`print: ${line}`)
    },
    showStatus: (text) => timeline.push(text === null ? 'status erased' : `status: ${text}`),
    log: (line) => log.push(line),
    // A typed line, or null once the customer has pressed Ctrl+D
    ask: (prompt) => {
      prompts.push(prompt)
      return Promise.resolve(lines.shift() ?? null)
    },
  })
  return { chat, screen, log, timeline, prompts, requests, session }
}

describe('the chat', () => {
  it('greets the customer before asking for anything', async () => {
    const { chat, screen } = setup([])

    await chat

    expect(screen[0]).toBe(GREETING)
  })

  it("prints Scout's reply to each line the customer types", async () => {
    const { chat, screen, prompts } = setup(['do you ship to Canada?', 'thanks'], ['We do!', 'Any time.'])

    await chat

    expect(screen).toEqual([GREETING, 'Scout: We do!', '', 'Scout: Any time.', '', GOODBYE])
    expect(prompts).toEqual([PROMPT, PROMPT, PROMPT]) // two lines typed, then Ctrl+D
  })

  it('does not send an empty line to the model', async () => {
    const { chat, requests } = setup(['', '   ', 'hello'], ['Howdy!'])

    await chat

    expect(requests).toHaveLength(1)
  })
})

describe('a message that is too long', () => {
  const TOO_LONG = 'Scout: That one is too long for me to read. Could you send it again in 2,000 characters or fewer?'

  it('is refused in one plain line without a model call, and the chat carries on', async () => {
    const { chat, screen, requests } = setup(['a'.repeat(2001), 'hello'], ['Howdy!'])

    await chat

    expect(screen).toEqual([GREETING, TOO_LONG, '', 'Scout: Howdy!', '', GOODBYE])
    expect(requests).toHaveLength(1) // only 'hello' reached the model
  })

  it('is still sent at exactly 2,000 characters', async () => {
    const { chat, screen, requests } = setup(['a'.repeat(2000)], ['Got it.'])

    await chat

    expect(screen).toEqual([GREETING, 'Scout: Got it.', '', GOODBYE])
    expect(requests).toHaveLength(1)
  })
})

describe('messages sent too fast', () => {
  const SLOW_DOWN = 'Scout: My forearms are absolutely pumped! 🥵... Give me a moment to recuperate, then send that again.'
  const TEN = Array.from({ length: 10 }, (_, i) => `message ${i + 1}`)
  const TEN_REPLIES = TEN.map((_, i) => `reply ${i + 1}`)

  it('answers ten in a row, and asks for a moment on the eleventh without a model call', async () => {
    const { chat, screen, requests } = setup([...TEN, 'one more'], TEN_REPLIES)

    await chat

    expect(screen.slice(-5)).toEqual(['Scout: reply 10', '', SLOW_DOWN, '', GOODBYE])
    expect(requests).toHaveLength(10)
  })

  it('answers again once 30 seconds have passed since the first of the ten, and not a moment sooner', async () => {
    const typedAt = [...TEN.map(() => 0), 29_999, 30_000]
    const { chat, screen, requests } = setup([...TEN, 'too soon', 'now?'], [...TEN_REPLIES, 'Back with you.'], 0, false, typedAt)

    await chat

    expect(screen.slice(-5)).toEqual([SLOW_DOWN, '', 'Scout: Back with you.', '', GOODBYE])
    expect(screen.filter((line) => line === SLOW_DOWN)).toHaveLength(1)
    expect(requests).toHaveLength(11)
  })

  it('keeps a retry offer open when the "y" that answers it is asked to wait, so the next "y" still retries', async () => {
    const typedAt = [...TEN.map(() => 0), 0, 30_000]
    const replies = [...TEN_REPLIES.slice(0, 9), fails(503, 'OpenAI 503: overloaded'), 'Found it.']
    const { chat, screen, requests } = setup([...TEN, 'y', 'y'], replies, 0, false, typedAt)

    await chat

    expect(screen.slice(-7)).toEqual([RETRY_OFFER, '', SLOW_DOWN, '', 'Scout: Found it.', '', GOODBYE])
    const lastAsked = requests[10].messages.flatMap((m) => (m.role === 'user' ? [m.content] : []))
    expect(lastAsked.at(-1)).toBe('message 10') // the message the offer was for, and never the "y"
  })
})

// The calm mood allows no emoji and no exclamation mark, and a line printed by code must
// not undo that for a frustrated customer.
describe('after a calm reply', () => {
  const CALM_GOODBYE = 'Take care.'
  const CALM_SLOW_DOWN = 'Scout: I need a moment to catch up. Please send that again shortly.'

  it('says a plain goodbye', async () => {
    const { chat, screen } = setup(['my order is late and I am fed up'], [saysCalmly('I am sorry. It ships tomorrow.')])

    await chat

    expect(screen).toEqual([GREETING, 'Scout: I am sorry. It ships tomorrow.', '', CALM_GOODBYE])
  })

  it('goes back to the usual goodbye once a later reply is cheerful', async () => {
    const { chat, screen } = setup(['my order is late', 'oh great, thanks'], [saysCalmly('I am sorry. It ships tomorrow.'), 'Glad that helps!'])

    await chat

    expect(screen.slice(-3)).toEqual(['Scout: Glad that helps!', '', GOODBYE])
  })

  it('asks for a moment in plain words', async () => {
    const ten = Array.from({ length: 10 }, (_, i) => `message ${i + 1}`)
    const { chat, screen } = setup([...ten, 'one more'], ten.map((_, i) => saysCalmly(`reply ${i + 1}`)))

    await chat

    expect(screen.slice(-5)).toEqual(['Scout: reply 10', '', CALM_SLOW_DOWN, '', CALM_GOODBYE])
  })
})

describe('leaving the chat', () => {
  it('picks one of two goodbyes, half of the draws each', () => {
    expect([0, 0.49, 0.5, 0.99].map((draw) => goodbye(() => draw))).toEqual(['Happy trails! 🌲', 'Happy trails! 🌲', 'Send it! ⛰️', 'Send it! ⛰️'])
  })

  it.each(['quit', 'Quit', '  quit  '])('says goodbye and stops when the customer types %j, without asking the model', async (word) => {
    const { chat, screen, requests } = setup([word, 'are you still there?'])

    await chat

    expect(screen).toEqual([GREETING, GOODBYE])
    expect(requests).toHaveLength(0)
  })

  it('says goodbye and stops when the customer presses Ctrl+D', async () => {
    const { chat, screen } = setup([])

    await chat

    expect(screen).toEqual([GREETING, GOODBYE])
  })
})

// The client has already tried three times before a failure reaches the chat (src/openai.ts).
describe('a model call that still fails after its retries', () => {
  const RATE_LIMITED = fails(429, 'OpenAI 429: Rate limit reached.')
  // The customer's messages in one request to the model
  const asked = (request: ModelRequest) => request.messages.flatMap((m) => (m.role === 'user' ? [m.content] : []))

  it('offers to retry in one plain line, and logs the cause', async () => {
    const { chat, screen, log } = setup(['do you ship to Canada?'], [RATE_LIMITED])

    await chat

    expect(screen).toEqual([GREETING, RETRY_OFFER, '', GOODBYE])
    expect(log).toEqual(['OpenAI 429: Rate limit reached.'])
  })

  it.each(['y', 'Y', 'yes', '  y  '])('sends the same message again when the customer answers %j, without making them retype it', async (yes) => {
    const { chat, screen, requests } = setup(['do you ship to Canada?', yes], [RATE_LIMITED, 'We do!'])

    await chat

    expect(screen).toEqual([GREETING, RETRY_OFFER, '', 'Scout: We do!', '', GOODBYE])
    expect(asked(requests[1])).toEqual(['do you ship to Canada?']) // once, and the "y" is not a message
  })

  it.each(['n', 'No'])('does not retry when the customer answers %j, and waits for their next message', async (no) => {
    const { chat, screen, requests } = setup(['do you ship to Canada?', no, 'what are your hours?'], [RATE_LIMITED, 'Dawn to dusk.'])

    await chat

    expect(screen).toEqual([GREETING, RETRY_OFFER, '', 'Scout: Dawn to dusk.', '', GOODBYE])
    expect(asked(requests[1])).toEqual(['what are your hours?'])
  })

  it('treats anything else typed after the offer as a new message', async () => {
    const { chat, screen, requests } = setup(['do you ship to Canada?', 'what are your hours?'], [RATE_LIMITED, 'Dawn to dusk.'])

    await chat

    expect(screen).toEqual([GREETING, RETRY_OFFER, '', 'Scout: Dawn to dusk.', '', GOODBYE])
    expect(asked(requests[1])).toEqual(['what are your hours?'])
  })

  it('offers again when the retry fails too', async () => {
    const { chat, screen, log } = setup(['do you ship to Canada?', 'y', 'y'], [RATE_LIMITED, RATE_LIMITED, 'We do!'])

    await chat

    expect(screen).toEqual([GREETING, RETRY_OFFER, '', RETRY_OFFER, '', 'Scout: We do!', '', GOODBYE])
    expect(log).toHaveLength(2)
  })

  it('logs nothing when no call fails', async () => {
    const { chat, log } = setup(['hello'], ['Howdy!'])

    await chat

    expect(log).toEqual([])
  })

  // A rejected key fails the same way on every message, so carrying on would only repeat it.
  it('ends the chat with the failure when the API key was rejected, without asking for another line', async () => {
    const { chat, screen, prompts } = setup(['hello', 'anyone there?'], [fails(401, 'OpenAI 401: Incorrect API key provided: sk-****WXYZ.')])

    await expect(chat).rejects.toMatchObject({ status: 401, message: 'OpenAI 401: Incorrect API key provided: sk-****WXYZ.' })

    expect(screen).toEqual([GREETING])
    expect(prompts).toHaveLength(1)
  })
})

// Each thing Scout says is followed by a blank line, so the two sides of the chat stand apart.
describe('a chat that a tool has closed', () => {
  it("prints Scout's reply, which says why, then stops without asking for another line", async () => {
    const { chat, screen, prompts } = setup(['try #W009 then', 'hello?'], ['That was the third try, so I am closing this chat.'], 1)

    await chat

    expect(screen).toEqual([GREETING, 'Scout: That was the third try, so I am closing this chat.', ''])
    expect(prompts).toHaveLength(1)
  })
})

// One line that says what Scout is doing while the customer waits. Code writes it, never
// the model (ADR 32).
describe('the status line', () => {
  it('reads "thinking..." during a model call and the tool\'s own phrase during a tool call, and is erased before the reply prints', async () => {
    const { chat, timeline } = setup(['where is my order?'], [CALLS_LOOKUP, 'Delivered!'])

    await chat

    expect(timeline).toEqual([
      `print: ${GREETING}`,
      'status: thinking...',
      'status: checking your order...',
      'status: thinking...',
      'status erased',
      'print: Scout: Delivered!',
      'print: ',
      `print: ${GOODBYE}`,
    ])
  })

  it('is erased before the retry offer when the model call fails', async () => {
    const { chat, timeline } = setup(['hello'], [fails(429, 'OpenAI 429: Rate limit reached.')])

    await chat

    expect(timeline).toEqual([`print: ${GREETING}`, 'status: thinking...', 'status erased', `print: ${RETRY_OFFER}`, 'print: ', `print: ${GOODBYE}`])
  })
})

// --trace shows what happened inside each turn, for whoever runs the app. It goes where the
// failure causes go, never to the customer's screen.
describe('the trace', () => {
  it('writes each tool call with its arguments and result, then the mood of the reply', async () => {
    const { chat, log, screen } = setup(['where is my order?'], [CALLS_LOOKUP, 'Delivered!'], 0, true)

    await chat

    expect(log).toEqual(['[trace] lookup_order({}) -> {"facts":{"status":"delivered"},"plays":[]}', '[trace] mood: trail_buddy', '[trace] issued codes: []'])
    expect(screen).toEqual([GREETING, 'Scout: Delivered!', '', GOODBYE])
  })

  it('writes a rejected reply with what the model was told', async () => {
    const { chat, log } = setup(['how much is it?'], ['That pack is $49.99!', 'I have no prices to share, but that pack is a good one!'], 0, true)

    await chat

    expect(log).toEqual([
      expect.stringMatching(/^\[trace\] rejected: .*That pack is \$49\.99!.* \| told: That reply was not sent\. Problem: .*price.*$/),
      '[trace] mood: trail_buddy',
      '[trace] issued codes: []',
    ])
  })

  // Marketing matches these lines against checkout, so the trace shows them whole (ADR 36).
  it('writes every promo code the session issued when the chat ends', async () => {
    const { chat, log, session } = setup(['quit'], [], 0, true)
    const issued = { code: 'EARLY-ABC123', issuedAt: '2026-07-15T15:30:00.000Z', email: null }
    session.issuedCodes.push(issued)

    await chat

    expect(log).toEqual([`[trace] issued codes: ${JSON.stringify([issued])}`])
  })

  it('writes the issued codes when a tool closed the chat, too', async () => {
    const { chat, log } = setup(['try #W009 then'], ['That was the third try, so I am closing this chat.'], 1, true)

    await chat

    expect(log.at(-1)).toBe('[trace] issued codes: []')
  })

  it('writes nothing when tracing is off', async () => {
    const { chat, log } = setup(['where is my order?'], [CALLS_LOOKUP, 'Delivered!'])

    await chat

    expect(log).toEqual([])
  })
})
