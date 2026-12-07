import { z } from 'zod'
import type { createAgent } from './agent'

type Model = Parameters<typeof createAgent>[0]['model']
type ModelResponse = Awaited<ReturnType<Model>>

const CHAT_COMPLETIONS_URL = 'https://api.openai.com/v1/chat/completions'
// The pause before the second try, then before the third. Three tries in all.
// ponytail: fixed pauses. A rate-limit response suggests its own wait in the Retry-After
// header, which is ignored here. Read it if rate limits become common.
const RETRY_PAUSES_MS = [500, 1500]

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
// The message is built from the response only, so it never holds the API key.
class OpenAIError extends Error {
  status: number | null
  constructor(message: string, status: number | null) {
    super(message)
    this.status = status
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
async function failureFrom(response: Response, apiKey: string): Promise<OpenAIError> {
  const said = failureSchema.safeParse(parseJson(await response.text())) // body → { error: { message } }, or not
  const words = said.success ? said.data.error.message : ''
  const safe = apiKey ? words.split(apiKey).join(`sk-****${apiKey.slice(-4)}`) : words // whole key → masked key
  const detail = safe ? `: ${safe}` : ''
  return new OpenAIError(`OpenAI ${response.status}${detail}`, response.status)
}

// A lost connection, a rate limit, and a server error may pass on their own. A bad request
// or a rejected key fails the same way every time, so trying again only delays the cause.
const mayPass = (error: unknown): error is OpenAIError => error instanceof OpenAIError && (error.status === null || error.status === 429 || error.status >= 500)

/**
 * Makes the model function the agent loop calls: one request to OpenAI's Chat Completions
 * API in, one answer out. A failure that may pass on its own is tried again, three tries in
 * all, so the caller only sees a failure that lasted.
 * @param options.fetch Sends the HTTP request. Tests pass a fake.
 * @param options.wait Pauses between tries. Tests pass a fake, so they do not really wait.
 * @param options.onRetry Called with the cause of each failed try that is tried again. The
 * last try is never reported here, because its failure is thrown.
 * @returns A function that throws an Error with a `status`: OpenAI's HTTP status, or null
 * when OpenAI could not be reached. Its message carries what OpenAI said went wrong.
 */
export function createOpenAIModel(options: { apiKey: string; fetch?: typeof fetch; wait?: (ms: number) => Promise<void>; onRetry?: (cause: string) => void }): Model {
  const send = options.fetch ?? fetch
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

  // One try: request → answer, or throws an OpenAIError
  const callOnce = async (request: Parameters<Model>[0]): Promise<ModelResponse> => {
    const response = await send(CHAT_COMPLETIONS_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${options.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    }).catch((cause: unknown) => {
      throw new OpenAIError(`OpenAI could not be reached: ${cause instanceof Error ? cause.message : String(cause)}`, null)
    })
    if (!response.ok) throw await failureFrom(response, options.apiKey)

    const answer = answerSchema.safeParse(parseJson(await response.text())) // body → the parts the loop reads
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
