import { z } from 'zod'

// One conversational move code attaches to a tool result (docs/TRIGGERS.md).
export type Play = { play: string; hint: string; sell?: true }

// What every tool returns: facts the model may state, and the plays to make with them.
type ToolResult = { facts: unknown; plays: Play[] }

// A tool call either ran, or its arguments failed the schema.
type Outcome = { ok: true; result: ToolResult } | { ok: false; issues: z.core.$ZodIssue[] }

// A tool as the loop sees it. The zod schema stays inside `call`, so tools with
// different argument types fit in one array.
type Tool = {
  name: string
  description: string
  status: string // shown to the customer while the tool runs
  parameters: z.core.JSONSchema.BaseSchema // JSON Schema sent to OpenAI
  argNames: string[]
  offeredWhen: (customerSaid: string[]) => boolean // may the model be offered this tool yet?
  notOfferedNote: string // sent to the model while the tool is held back, so it knows why
  call: (rawArgs: unknown, calm: boolean, customerSaid: string[]) => Outcome
}

const STRIKES_BEFORE_REMOVAL = 2

// Messages sent back to the model. The wording is in docs/SYSTEM_PROMPT.md section 3.

const unavailableMessage = (name: string) =>
  `${name} is unavailable for the rest of this turn. Tell the customer you couldn't complete that step and suggest they ask again.`

const unknownArgsMessage = (tool: Tool, unknownArgs: string[]) =>
  tool.argNames.length > 0
    ? `${tool.name} does not take ${unknownArgs.join(', ')}. Its arguments are ${tool.argNames.join(', ')}. Call it again with only those.`
    : `${tool.name} does not take ${unknownArgs.join(', ')}. It takes no arguments. Call it again with none.`

const badValuesMessage = (name: string, issues: z.core.$ZodIssue[]) =>
  `${name} was called with a bad value. ${issues.map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`).join('. ')}. Call it again with that fixed.`

const failedMessage = (name: string, error: unknown) =>
  `${name} failed: ${error instanceof Error ? error.message : String(error)}. Tell the customer you couldn't complete that step and suggest they ask again. Leave the technical detail out of your reply.`

const notJsonMessage = (name: string) => `${name} was called with arguments that are not valid JSON. Call it again with a JSON object.`

const noSuchToolMessage = (name: string, available: Tool[]) =>
  `There is no tool named ${name}. The tools are ${available.map((t) => t.name).join(', ')}.`

// issues → names of the arguments the schema does not define
const unknownArgsIn = (issues: z.core.$ZodIssue[]): string[] => issues.flatMap((i) => (i.code === 'unrecognized_keys' ? i.keys : []))

/**
 * Defines one tool. `run` receives arguments already parsed by `schema`, so its
 * business rules never see a value the schema rejects.
 * @param def.run Its second argument, `calm`, is true once a reply this turn used the calm_direct
 * mood. A tool that sells, such as the search with its pairing, leaves the selling out then.
 * Its third, `customerSaid`, is every message the customer has typed this session, so a tool
 * can tell a value the customer gave from one the model made up.
 * @param def.status Short phrase the customer sees while the tool runs, such as "checking your order...".
 * @param def.schema A strict zod object; it is also the source of the JSON Schema sent to OpenAI.
 * @param def.offeredWhen Given everything the customer has typed this session, says whether
 * the model may be offered the tool. Left out, the tool is always offered.
 * @param def.notOfferedNote Sent to the model while the tool is held back, saying why and
 * what to do. A tool with `offeredWhen` needs one, or the model looks for another way.
 */
export function defineTool<S extends z.ZodObject>(def: {
  name: string
  description: string
  status: string
  schema: S
  run: (args: z.infer<S>, calm: boolean, customerSaid: string[]) => ToolResult
  offeredWhen?: (customerSaid: string[]) => boolean
  notOfferedNote?: string
}): Tool {
  return {
    name: def.name,
    description: def.description,
    status: def.status,
    parameters: z.toJSONSchema(def.schema), // zod schema → JSON Schema
    argNames: Object.keys(def.schema.shape),
    offeredWhen: def.offeredWhen ?? (() => true),
    notOfferedNote: def.notOfferedNote ?? '',
    call: (rawArgs, calm, customerSaid) => {
      const parsed = def.schema.safeParse(rawArgs) // unknown → typed args, or issues
      return parsed.success ? { ok: true, result: def.run(parsed.data, calm, customerSaid) } : { ok: false, issues: parsed.error.issues }
    },
  }
}

/** Describes a tool to OpenAI's Chat Completions API as a strict function. */
export function toOpenAITool(tool: Tool) {
  return {
    type: 'function' as const,
    function: { name: tool.name, description: tool.description, parameters: tool.parameters, strict: true as const },
  }
}

/**
 * Starts one turn: one customer message and everything until Scout prints one reply.
 * Strikes live here, so the next turn starts with every tool and no strikes.
 */
export function newTurn(tools: Tool[]) {
  const strikes = new Map<string, number>() // tool name → strikes this turn
  const isRemoved = (name: string) => (strikes.get(name) ?? 0) >= STRIKES_BEFORE_REMOVAL
  const available = () => tools.filter((t) => !isRemoved(t.name))

  return {
    /** The tools the model may still call this turn. */
    tools: available,

    /**
     * Runs one tool call from the model and returns the text to send back to it:
     * the tool's `{ facts, plays }` as JSON, or a message saying what to correct.
     * Never throws, whatever the model sends: an unknown tool name, arguments that are
     * not JSON, a value the schema rejects, or an argument the schema does not define.
     * Only the last one is a strike. A tool whose own code throws does not crash the turn
     * either: the model is told why, and the tool is removed for the rest of the turn.
     * @param argsJson The call's arguments exactly as OpenAI sent them, a JSON string.
     * @param calm Whether a reply this turn used the calm_direct mood. Handed to the tool.
     * @param customerSaid Every message the customer has typed this session. Handed to the tool.
     */
    dispatch(name: string, argsJson: string, calm = false, customerSaid: string[] = []): string {
      const tool = tools.find((t) => t.name === name)
      if (!tool) return noSuchToolMessage(name, available())
      if (isRemoved(name)) return unavailableMessage(name)

      let rawArgs: unknown
      try {
        rawArgs = JSON.parse(argsJson) // string → unknown
      } catch {
        return notJsonMessage(name)
      }

      let outcome: Outcome
      try {
        outcome = tool.call(rawArgs, calm, customerSaid) // unknown → Outcome
      } catch (error) {
        // The tool's own code failed, such as a service being down. One failure removes it
        // for the turn, so a broken service is not called again.
        strikes.set(name, STRIKES_BEFORE_REMOVAL)
        return failedMessage(name, error)
      }
      if (outcome.ok) return JSON.stringify(outcome.result)

      // Only an argument the schema does not define is a strike (ADR 10).
      const unknownArgs = unknownArgsIn(outcome.issues)
      if (unknownArgs.length === 0) return badValuesMessage(name, outcome.issues)

      strikes.set(name, (strikes.get(name) ?? 0) + 1)
      return isRemoved(name) ? unavailableMessage(name) : unknownArgsMessage(tool, unknownArgs)
    },
  }
}
