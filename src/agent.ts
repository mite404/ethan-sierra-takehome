import { z } from 'zod'
import { newTurn, toOpenAITool } from './tool'

const MODEL = 'gpt-4.1-mini'
const MAX_MODEL_CALLS = 8 // per turn, never per session (ADR 24)
const MAX_BAD_REPLIES = 2 // the first is retried once, the second ends the turn (ADR 20)
// Copied from docs/SYSTEM_PROMPT.md section 4. Plain on purpose.
const FIXED_LINE = 'Sorry, I hit a snag putting that answer together. Could you ask me once more?'

// What the model must answer with when it is not calling a tool. `mood` comes first so the
// model picks it before it writes.
const replySchema = z.strictObject({
  mood: z.enum(['trail_buddy', 'patient_guide', 'calm_direct']),
  reply: z.string(),
})
const RESPONSE_FORMAT = {
  type: 'json_schema' as const,
  json_schema: { name: 'scout_reply', strict: true as const, schema: z.toJSONSchema(replySchema) }, // zod schema → JSON Schema
}

// The parts of OpenAI's Chat Completions request and response this loop uses (PRD section 5).
type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } }
type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }
type ModelRequest = {
  model: string
  messages: Message[]
  tools?: ReturnType<typeof toOpenAITool>[]
  parallel_tool_calls?: false
  response_format: typeof RESPONSE_FORMAT
}
type Choice = { finish_reason: string; message: { content: string | null; refusal?: string | null; tool_calls?: ToolCall[] } }
type ModelResponse = { choices: Choice[] }

// What one turn hands back. `mood` is null only for the fixed line.
type TurnResult = { mood: z.infer<typeof replySchema>['mood'] | null; reply: string }

// Choice → the reply, or null when it cannot be used: a refusal, output cut off at the
// token limit, text that is not JSON, or JSON that does not match the schema.
function usableReply(choice: Choice): z.infer<typeof replySchema> | null {
  const { content, refusal } = choice.message
  if (refusal || choice.finish_reason === 'length' || content === null) return null
  try {
    const parsed = replySchema.safeParse(JSON.parse(content)) // string → unknown → Reply
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/**
 * Makes Scout for one session. The agent keeps the conversation and resends all of it on
 * every model call.
 * @param options.model Sends one request to the model and returns its response. The CLI
 * passes one that calls OpenAI; tests pass a fake.
 * @param options.tools The session's tools. Each turn starts with all of them.
 */
export function createAgent(options: {
  model: (request: ModelRequest) => Promise<ModelResponse>
  tools: Parameters<typeof newTurn>[0]
  systemPrompt: string
}) {
  const system: Message = { role: 'system', content: options.systemPrompt }
  const history: Message[] = [] // everything after the system prompt, across turns

  return {
    /**
     * Runs one turn: one customer message in, one reply out. Tool calls the model asks for
     * are run in between. A turn the model cannot finish returns the fixed line.
     * @throws Whatever `options.model` throws, such as a network failure.
     */
    async turn(customerMessage: string): Promise<TurnResult> {
      const turn = newTurn(options.tools) // strikes start at zero each turn
      history.push({ role: 'user', content: customerMessage })
      const afterCustomerMessage = history.length
      let badReplies = 0

      for (let modelCalls = 0; modelCalls < MAX_MODEL_CALLS && badReplies < MAX_BAD_REPLIES; modelCalls++) {
        const offered = turn.tools().map(toOpenAITool) // Tool[] → OpenAI function tools
        const response = await options.model({
          model: MODEL,
          messages: [system, ...history],
          // OpenAI rejects an empty tool list, so both fields are left out when every tool is removed.
          ...(offered.length > 0 ? { tools: offered, parallel_tool_calls: false as const } : {}),
          response_format: RESPONSE_FORMAT,
        })
        const choice = response.choices[0]

        // A tool call always wins: any text sent alongside it is dropped (ADR 31).
        const call = choice.message.tool_calls?.[0]
        if (call) {
          const result = turn.dispatch(call.function.name, call.function.arguments) // call → { facts, plays } JSON, or a correction
          history.push({ role: 'assistant', content: null, tool_calls: [call] }, { role: 'tool', tool_call_id: call.id, content: result })
          continue
        }

        const reply = usableReply(choice) // Choice → Reply | null
        if (reply) {
          history.push({ role: 'assistant', content: choice.message.content })
          return reply
        }
        badReplies += 1 // the next pass asks the model once more
      }

      // The turn did not reach a reply. Keep the customer's message and drop this turn's
      // tool calls, so the next turn starts clean.
      history.length = afterCustomerMessage
      return { mood: null, reply: FIXED_LINE }
    },
  }
}
