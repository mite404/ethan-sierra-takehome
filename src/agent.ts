import { z } from 'zod'
import { checkReply, priceNotAnswered, productsNotLookedUp, promotionNotAskedFor, recommendationNotSearched, signOffWithoutSearch } from './checks'
import { replySchema } from './prompts'
import { newTurn, toOpenAITool } from './tool'

const MODEL = 'gpt-4.1-mini'
const MAX_MODEL_CALLS = 8 // per turn, never per session (ADR 24)
const MAX_BAD_REPLIES = 2 // the first is retried once, the second ends the turn (ADR 20)
// Plain on purpose.
const APOLOGY_RESPONSE = 'Sorry, I hit a snag putting that answer together. Could you ask me once more?'

const RESPONSE_FORMAT = {
  type: 'json_schema' as const,
  json_schema: { name: 'scout_reply', strict: true as const, schema: z.toJSONSchema(replySchema) }, // zod schema → JSON Schema
}

type Reply = z.infer<typeof replySchema>
type OpenAITool = ReturnType<typeof toOpenAITool>

// The parts of OpenAI's Chat Completions request and response this loop uses (PRD section 5).
type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } }
type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }
type ModelRequest = {
  model: string
  messages: Message[]
  tools?: OpenAITool[]
  parallel_tool_calls?: false
  response_format: typeof RESPONSE_FORMAT
}
type Choice = { finish_reason: string; message: { content: string | null; refusal?: string | null; tool_calls?: ToolCall[] } }
type ModelResponse = { choices: Choice[] }

// Sent to the model with a reply it must write again.
// "in the same mood" stops the model dodging a mood's rule by picking another mood. It is
// left out when the reply could not be read at all, because the mood may be the broken part.
const rejectedNote = (problem: string, sameMood: boolean) =>
  `That reply was not sent. Problem: ${problem}. Write the reply again${sameMood ? ' in the same mood' : ''} with that fixed.`

// What a turn tells the CLI as it runs. `model` and `tool` come just before a slow step, for
// the status line. The other two come after, for --trace, and carry the exact text the
// model was sent.
type Step =
  | { step: 'model' }
  | { step: 'tool'; name: string; status: string }
  | { step: 'tool_result'; name: string; args: string; result: string }
  | { step: 'rejected'; reply: string; told: string }

// What one turn hands back. `mood` is null only for the apology response.
type TurnResult = { mood: Reply['mood'] | null; reply: string }

// Choice → the reply, or the problem that makes it unusable: a refusal, output cut off at
// the token limit, text that is not JSON, or JSON that does not match the schema.
function readReply(choice: Choice): { reply: Reply } | { problem: string } {
  const { content, refusal } = choice.message
  if (refusal) return { problem: 'it was a refusal, not a reply in the required JSON format' }
  if (choice.finish_reason === 'length') return { problem: 'it was cut off before it finished, so it needs to be shorter' }
  if (content === null) return { problem: 'it was empty' }

  let json: unknown
  try {
    json = JSON.parse(content) // string → unknown
  } catch {
    return { problem: 'it was not valid JSON' }
  }
  const parsed = replySchema.safeParse(json) // unknown → Reply, or issues
  if (parsed.success) return { reply: parsed.data }
  return { problem: parsed.error.issues.map((i) => `${i.path.join('.') || 'reply'}: ${i.message}`).join('. ') }
}

// Choice → the reply to send, or the problems that stop it: it could not be read, or it
// breaks a rule in src/checks.ts, or it answers about a product nothing looked up this turn,
// or it answers a recommendation request without a search this turn,
// or it brings up the promotion before the customer has asked,
// or it ignores a question about what something costs.
// `sameMood` says whether the rewrite must keep its mood, and `mood` is the one it used, when it could be read.
function judgeReply(
  choice: Choice,
  toolResults: string[],
  asked: string,
  toolsCalled: string[],
  customerSaid: string[],
): { reply: Reply } | { problems: string[]; sameMood: boolean; mood: Reply['mood'] | null } {
  const read = readReply(choice) // Choice → reply, or the problem with it
  if ('problem' in read) return { problems: [read.problem], sameMood: false, mood: null }
  // reply → the rules it breaks, then the products it should have searched for
  const problems = [
    ...checkReply(read.reply, toolResults),
    ...productsNotLookedUp(asked, toolsCalled, toolResults),
    ...recommendationNotSearched(asked, toolsCalled),
    ...promotionNotAskedFor(read.reply.reply, customerSaid),
    ...signOffWithoutSearch(read.reply.reply, toolsCalled),
    ...priceNotAnswered(asked, read.reply.reply),
  ]
  return problems.length === 0 ? read : { problems, sameMood: true, mood: read.reply.mood }
}

// The conversation and the tools still offered → one request. OpenAI rejects an empty tool
// list, so both tool fields are left out when every tool is removed.
const requestFor = (messages: Message[], offered: OpenAITool[]): ModelRequest => ({
  model: MODEL,
  messages,
  ...(offered.length > 0 ? { tools: offered, parallel_tool_calls: false as const } : {}),
  response_format: RESPONSE_FORMAT,
})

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
  const toolResults: string[] = [] // every tool result this session, for the reply checks

  return {
    /**
     * Runs one turn: one customer message in, one reply out. Tool calls the model asks for
     * are run in between. A reply that cannot be read or that breaks a rule in src/checks.ts
     * is sent back once with the reason. A turn the model cannot finish returns the apology response.
     * @param report Called with each slow step just before it starts: every model call, and
     * every call to a tool that exists, with that tool's own status phrase. Also called
     * after each tool call with what the model was sent back, and after each rejected reply
     * with the reply and the note saying why.
     * @throws Whatever `options.model` throws, such as a network failure. When no tool has run
     * yet in the turn, the customer's message is forgotten first, so asking again sends it once.
     */
    async turn(customerMessage: string, report: (step: Step) => void = () => {}): Promise<TurnResult> {
      const turn = newTurn(options.tools) // strikes start at zero each turn
      history.push({ role: 'user', content: customerMessage })
      let badReplies = 0
      const toolsCalled: string[] = [] // tool names the model asked for this turn
      // The rejected reply and the note saying why. Sent with the next model call only, and
      // never added to history, so later turns do not see it.
      let correction: Message[] = []
      // Where in history the correction happened. A tool call made after it is sent after it,
      // so a note that asks for a search is followed by that search, not left as the last word.
      let correctedAt = 0
      // The moods of this turn's rejected replies. Once one was calm_direct, a tool called after it leaves
      // its selling out, or the rewrite is offered a pairing the calm mood then rejects.
      // ponytail: a search that runs before any reply cannot know the mood. The rewrite covers that.
      const rejectedMoods: (Reply['mood'] | null)[] = []

      for (let modelCalls = 0; modelCalls < MAX_MODEL_CALLS && badReplies < MAX_BAD_REPLIES; modelCalls++) {
        // A tool that is not ready, such as an order lookup before the customer has given
        // both details, is left off the list, so the model cannot call it (ADR 50).
        const customerSaid = history.flatMap((m) => (m.role === 'user' ? [m.content] : [])) // history → the customer's messages
        const ready = turn.tools().filter((tool) => tool.offeredWhen(customerSaid))
        const offered = ready.map(toOpenAITool) // Tool[] → OpenAI function tools
        // Why each held-back tool is missing. Sent with this call only and never added to
        // history, so it is gone once the tool is offered. They go ahead of the conversation:
        // placed after the customer's message, they outweighed it (ADR 81).
        const heldBack: Message[] = turn
          .tools()
          .filter((tool) => !ready.includes(tool) && tool.notOfferedNote)
          .map((tool) => ({ role: 'system', content: tool.notOfferedNote }))
        report({ step: 'model' })
        const response = await options.model(requestFor([system, ...heldBack, ...history.slice(0, correctedAt), ...correction, ...history.slice(correctedAt)], offered)).catch((error: unknown) => {
          // Nothing but the customer's message was added this turn, so the turn is forgotten.
          // Once a tool has run the turn stays, because the tool remembers what it did (ADR 44).
          if (history.at(-1)?.role === 'user') history.pop()
          throw error
        })
        const choice = response.choices[0]

        // A tool call always wins: any text sent alongside it is dropped (ADR 31).
        const call = choice.message.tool_calls?.[0]
        if (call) {
          const tool = options.tools.find((t) => t.name === call.function.name) // undefined when the model made the name up
          if (tool) report({ step: 'tool', name: tool.name, status: tool.status })
          const result = turn.dispatch(call.function.name, call.function.arguments, rejectedMoods.includes('calm_direct'), customerSaid) // call → { facts, plays } JSON, or a correction
          report({ step: 'tool_result', name: call.function.name, args: call.function.arguments, result })
          toolResults.push(result)
          toolsCalled.push(call.function.name)
          history.push({ role: 'assistant', content: null, tool_calls: [call] }, { role: 'tool', tool_call_id: call.id, content: result })
          continue
        }

        const judged = judgeReply(choice, toolResults, customerMessage, toolsCalled, customerSaid) // Choice → reply, or what is wrong with it
        if ('reply' in judged) {
          history.push({ role: 'assistant', content: choice.message.content })
          const { mood, reply } = judged.reply // `feeling` only steers the mood, so it stays here
          return { mood, reply }
        }
        rejectedMoods.push(judged.mood)
        badReplies += 1 // the next pass asks the model once more, and says why
        const rejected = choice.message.content ?? choice.message.refusal ?? ''
        const told = rejectedNote(judged.problems.join(', and '), judged.sameMood)
        report({ step: 'rejected', reply: rejected, told })
        correctedAt = history.length
        correction = [
          { role: 'assistant', content: rejected },
          { role: 'system', content: told },
        ]
      }

      // The turn did not reach a reply. Its tool calls and results stay in history, because
      // the tools remember what they did, such as a counted lookup refusal (ADR 44).
      return { mood: null, reply: APOLOGY_RESPONSE }
    },
  }
}
