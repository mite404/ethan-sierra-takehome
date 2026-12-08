import { z } from 'zod'
import type { createAgent } from './agent'

type Model = Parameters<typeof createAgent>[0]['model']
type ModelResponse = Awaited<ReturnType<Model>>

const CHAT_COMPLETIONS_URL = 'https://api.openai.com/v1/chat/completions'
// The pause before the second try, then before the third. Three tries in all.
// ponytail: fixed pauses. A rate-limit response suggests its own wait in the Retry-After
// header, which is ignored here. Read it if rate limits become common.
const RETRY_PAUSES_MS = [500, 1500]
// How long one request may take before the client cancels it. A normal answer takes a few seconds.
const TIMEOUT_MS = 30_000

// What OpenAI sends with a failure: { error: { message } }
const failureSchema = z.object({ error: z.object({ message: z.string() }) })

// The parts of a Chat Completions answer the loop reads. Anything else OpenAI sends is dropped.
const toolCallSchema = z.object({ id: z.string(), type: z.literal('function'), function: z.object({ name: z.string(), arguments: z.string() }) })
const answerSchema = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string(),
        message: z.object({ content: z.string().nullable(), refusal: z.string().nullable().optional(), tool_calls: z.array(toolCallSchema).optional() }),
      }),
    )
    .min(1),
})

// A failed call. `status` is OpenAI's HTTP status, or null when no response arrived at all.
// `timedOut` marks a request the client cancelled at its time limit.
// The message is built from the response only, so it never holds the API key.
class OpenAIError extends Error {
  status: number | null
  timedOut: boolean
  constructor(message: string, status: number | null, timedOut = false) {
    super(message)
    this.status = status
    this.timedOut = timedOut
  }
}

// string → unknown JSON, or undefined when the text is not JSON
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

// A response that is not OK → the error to throw, in OpenAI's own words when it sent any
// OpenAI repeats a rejected key back: a long one already masked, a short one whole. The whole
// key is cut to its last four characters, enough to tell which key it was.
function failureFrom(status: number, body: string, apiKey: string): OpenAIError {
  const said = failureSchema.safeParse(parseJson(body)) // body → { error: { message } }, or not
  const words = said.success ? said.data.error.message : ''
  const safe = apiKey ? words.split(apiKey).join(`sk-****${apiKey.slice(-4)}`) : words // whole key → masked key
  const detail = safe ? `: ${safe}` : ''
  return new OpenAIError(`OpenAI ${status}${detail}`, status)
}

// A lost connection, a rate limit, and a server error may pass on their own. A bad request
// or a rejected key fails the same way every time, so trying again only delays the cause.
// A timeout is not tried again either: three would keep the customer waiting three time
// limits, so they are offered the retry after one.
const mayPass = (error: unknown): error is OpenAIError =>
  error instanceof OpenAIError && !error.timedOut && (error.status === null || error.status === 429 || error.status >= 500)

/**
 * Makes the model function the agent loop calls: one request to OpenAI's Chat Completions
 * API in, one answer out. A failure that may pass on its own is tried again, three tries in
 * all, so the caller only sees a failure that lasted. A request with no answer by the time
 * limit is cancelled and fails at once, without another try.
 * @param options.fetch Sends the HTTP request. Tests pass a fake.
 * @param options.wait Pauses between tries. Tests pass a fake, so they do not really wait.
 * @param options.timeoutMs How long one request may take. 30 seconds unless a test shortens it.
 * @param options.onRetry Called with the cause of each failed try that is tried again. The
 * last try is never reported here, because its failure is thrown.
 * @returns A function that throws an Error with a `status`: OpenAI's HTTP status, or null
 * when OpenAI could not be reached. Its message carries what OpenAI said went wrong.
 */
export function createOpenAIModel(options: {
  apiKey: string
  fetch?: typeof fetch
  wait?: (ms: number) => Promise<void>
  timeoutMs?: number
  onRetry?: (cause: string) => void
}): Model {
  const send = options.fetch ?? fetch
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

  // One try: request → answer, or throws an OpenAIError
  const callOnce = async (request: Parameters<Model>[0]): Promise<ModelResponse> => {
    const limit = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS) // cancels the request, headers or body, when time is up
    // Whatever stopped the request → the error to throw
    const unanswered = (cause: unknown): never => {
      if (limit.aborted) throw new OpenAIError('OpenAI did not answer in time', null, true)
      throw new OpenAIError(`OpenAI could not be reached: ${cause instanceof Error ? cause.message : String(cause)}`, null)
    }
    const response = await send(CHAT_COMPLETIONS_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${options.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal: limit,
    }).catch(unanswered)
    const body = await response.text().catch(unanswered)
    if (!response.ok) throw failureFrom(response.status, body, options.apiKey)

    const answer = answerSchema.safeParse(parseJson(body)) // body → the parts the loop reads
    if (!answer.success) throw new OpenAIError(`OpenAI ${response.status}: the answer was not in the shape the app reads`, response.status)
    return answer.data
  }

  return async (request) => {
    for (const pause of RETRY_PAUSES_MS) {
      try {
        return await callOnce(request)
      } catch (error) {
        if (!mayPass(error)) throw error
        options.onRetry?.(error.message)
        await wait(pause)
      }
    }
    return callOnce(request) // the last try: its failure is the one reported
  }
}
