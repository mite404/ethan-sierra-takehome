import { createAgent } from './agent'
import { createOpenAIModel } from './openai'

// The client is tested offline with a fake `fetch` that plays scripted answers and keeps every
// call, and a fake `wait` that records how long the client asked to pause. Error bodies have
// the shape OpenAI sends: { error: { message } }.

type Model = Parameters<typeof createAgent>[0]['model']
type ModelRequest = Parameters<Model>[0]
type ModelResponse = Awaited<ReturnType<Model>>

const API_KEY = 'sk-test-not-a-real-key'
const REPLY: ModelResponse = { choices: [{ finish_reason: 'stop', message: { content: '{"feeling":"fine","mood":"trail_buddy","reply":"Hi!"}' } }] }

const ok = () => new Response(JSON.stringify(REPLY), { status: 200 })
const fails = (status: number, message: string) => new Response(JSON.stringify({ error: { message } }), { status })
const dropped = () => new TypeError('fetch failed') // what fetch throws when the connection is lost

// A request exactly as the loop builds it, caught by a stand-in model.
async function aRealRequest(): Promise<ModelRequest> {
  let caught: ModelRequest | undefined
  const agent = createAgent({
    systemPrompt: 'You are Scout.',
    tools: [],
    model: (request) => {
      caught = request
      return Promise.resolve(REPLY)
    },
  })
  await agent.turn('Do you sell skis?')
  if (!caught) throw new Error('the loop never called the model')
  return caught
}

// Builds a client whose fetch plays `script` in order: a Response is returned, an Error is thrown.
function setup(...script: (Response | Error)[]) {
  const calls: { url: unknown; init: RequestInit }[] = []
  const waits: number[] = []
  const retries: string[] = [] // the cause of each failed try that was tried again
  const model = createOpenAIModel({
    apiKey: API_KEY,
    onRetry: (cause) => retries.push(cause),
    fetch: (url, init) => {
      calls.push({ url, init: init ?? {} })
      const next = script[calls.length - 1]
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
    },
    wait: (ms) => {
      waits.push(ms)
      return Promise.resolve()
    },
  })
  return { model, calls, waits, retries }
}

// The exact pauses are the client's to tune. What must hold: one pause per retry, never zero,
// and each longer than the one before.
function expectGrowingPauses(waits: number[], count: number) {
  expect(waits).toHaveLength(count)
  expect(waits[0]).toBeGreaterThan(0)
  waits.slice(1).forEach((ms, i) => expect(ms).toBeGreaterThan(waits[i]))
}

describe('a call that works', () => {
  it('posts the request to Chat Completions with the key, and returns the answer', async () => {
    const { model, calls, waits } = setup(ok())
    const request = await aRealRequest()

    const response = await model(request)

    expect(response).toEqual(REPLY)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.openai.com/v1/chat/completions')
    expect(calls[0].init.method).toBe('POST')
    expect(calls[0].init.headers).toEqual({ Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' })
    const body = calls[0].init.body
    if (typeof body !== 'string') throw new Error('the body was not sent as a JSON string')
    expect(JSON.parse(body)).toEqual(JSON.parse(JSON.stringify(request)))
    expect(waits).toEqual([])
  })
})

describe('a failure that will not go away', () => {
  // Our bug, such as a tool schema OpenAI does not accept. Trying again gives the same answer,
  // so the cause is reported at once, in OpenAI's own words.
  it('reports a bad request with the status and what OpenAI said, without trying again', async () => {
    const { model, calls, waits } = setup(fails(400, "Invalid schema for function 'search_products': 'tags' is missing."), ok())

    await expect(model(await aRealRequest())).rejects.toThrow("OpenAI 400: Invalid schema for function 'search_products': 'tags' is missing.")
    expect(calls).toHaveLength(1)
    expect(waits).toEqual([])
  })

  it('reports a rejected key with its status, so the app can stop, without trying again', async () => {
    const { model, calls } = setup(fails(401, 'Incorrect API key provided.'), ok())

    await expect(model(await aRealRequest())).rejects.toMatchObject({ status: 401, message: 'OpenAI 401: Incorrect API key provided.' })
    expect(calls).toHaveLength(1)
  })
})

describe('a failure that may pass', () => {
  it.each([
    ['a rate limit', () => fails(429, 'Rate limit reached.')],
    ['a server error', () => fails(503, 'The server is overloaded.')],
    ['a lost connection', dropped],
  ])('tries again after %s, and the caller only sees the answer', async (_name, failure) => {
    const { model, calls, waits } = setup(failure(), ok())

    await expect(model(await aRealRequest())).resolves.toEqual(REPLY)
    expect(calls).toHaveLength(2)
    expectGrowingPauses(waits, 1)
  })

  it('waits longer before the third try', async () => {
    const { model, calls, waits } = setup(fails(429, 'Rate limit reached.'), dropped(), ok())

    await expect(model(await aRealRequest())).resolves.toEqual(REPLY)
    expect(calls).toHaveLength(3)
    expectGrowingPauses(waits, 2)
  })

  it('gives up after three tries and reports the last failure', async () => {
    const { model, calls, waits } = setup(dropped(), fails(503, 'The server is overloaded.'), fails(429, 'Rate limit reached.'), ok())

    await expect(model(await aRealRequest())).rejects.toThrow('OpenAI 429: Rate limit reached.')
    expect(calls).toHaveLength(3)
    expectGrowingPauses(waits, 2)
  })

  it('reports a lost connection in plain words when every try fails', async () => {
    const { model } = setup(dropped(), dropped(), dropped())

    await expect(model(await aRealRequest())).rejects.toThrow('OpenAI could not be reached: fetch failed')
  })
})

describe('a request that gets no answer', () => {
  // A fetch that never answers. It gives up only when the client cancels it, as the real one does.
  function setupHanging() {
    let calls = 0
    const model = createOpenAIModel({
      apiKey: API_KEY,
      timeoutMs: 20, // the real limit is 30 seconds, too long for a test to wait
      wait: () => Promise.resolve(),
      fetch: (_url, init) => {
        calls += 1
        const signal = init?.signal
        if (!signal) return Promise.reject(new Error('the client set no time limit'))
        return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error)))
      },
    })
    return { model, calls: () => calls }
  }

  it('gives up at the time limit and says so in plain words', async () => {
    const { model } = setupHanging()

    await expect(model(await aRealRequest())).rejects.toMatchObject({ status: null, message: 'OpenAI did not answer in time' })
  })

  it('does not try again, so the customer waits for one time limit and not three', async () => {
    const { model, calls } = setupHanging()

    await expect(model(await aRealRequest())).rejects.toThrow()
    expect(calls()).toBe(1)
  })
})

describe('what an error says', () => {
  it('falls back to the status when the body is not the JSON OpenAI sends', async () => {
    const { model } = setup(new Response('<html>Bad Gateway</html>', { status: 502 }), new Response('', { status: 502 }), new Response('', { status: 502 }))

    await expect(model(await aRealRequest())).rejects.toThrow(/^OpenAI 502$/)
  })

  // Seen live on 2026-12-07: OpenAI's "rejected key" message repeats the key back. A long key
  // comes masked to its start and last four characters, which says which key is bad without
  // giving it away, so it stays. A short key comes back whole, so the client masks it itself.
  const KEY_HELP = 'You can find your API key at https://platform.openai.com/account/api-keys.'

  it('keeps the masked key OpenAI sends, so the log says which key was rejected', async () => {
    const said = `Incorrect API key provided: sk-proj-********************WXYZ. ${KEY_HELP}`
    const { model } = setup(fails(401, said))

    await expect(model(await aRealRequest())).rejects.toMatchObject({ status: 401, message: `OpenAI 401: ${said}` })
  })

  it('masks the key down to its last four characters when OpenAI repeats it whole', async () => {
    const { model } = setup(fails(401, `Incorrect API key provided: ${API_KEY}. ${KEY_HELP}`))

    await expect(model(await aRealRequest())).rejects.toMatchObject({
      status: 401,
      message: `OpenAI 401: Incorrect API key provided: sk-****-key. ${KEY_HELP}`,
    })
  })

  // A 200 whose body is not a Chat Completions answer, such as a proxy's error page.
  it.each(['<html>Service page</html>', '{"choices":[]}'])('reports an answer it cannot read, without trying again: %j', async (body) => {
    const { model, calls } = setup(new Response(body, { status: 200 }), ok())

    await expect(model(await aRealRequest())).rejects.toThrow('OpenAI 200: the answer was not in the shape the app reads')
    expect(calls).toHaveLength(1)
  })

  it('never holds the API key', async () => {
    const { model } = setup(fails(400, 'Bad request.'))

    const error: unknown = await model(await aRealRequest()).catch((e: unknown) => e)

    expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(API_KEY)
  })
})

// --trace prints each retry, so a slow reply can be told apart from a slow model.
describe('what the client reports about its retries', () => {
  it('reports the cause of each failed try it tries again, in order', async () => {
    const { model, retries } = setup(fails(503, 'The server is overloaded.'), dropped(), ok())

    await model(await aRealRequest())

    expect(retries).toEqual(['OpenAI 503: The server is overloaded.', 'OpenAI could not be reached: fetch failed'])
  })

  it('reports nothing for a failure it does not try again', async () => {
    const { model, retries } = setup(fails(401, 'Incorrect API key provided.'))

    await expect(model(await aRealRequest())).rejects.toThrow('OpenAI 401')

    expect(retries).toEqual([])
  })

  it('does not report the last try, whose failure is thrown instead', async () => {
    const { model, retries } = setup(fails(503, 'one'), fails(503, 'two'), fails(503, 'three'))

    await expect(model(await aRealRequest())).rejects.toThrow('OpenAI 503: three')

    expect(retries).toEqual(['OpenAI 503: one', 'OpenAI 503: two'])
  })
})
