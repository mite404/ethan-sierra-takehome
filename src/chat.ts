import type { createAgent } from './agent'

// Fixed text, printed by code and never written by the model. The promo is left out on
// purpose: Scout does not bring it up unasked.
const GREETING = "Scout here, from Sierra Outfitters. 🏔️ Ask me about an order or our gear. Type 'quit' when you're done."
const GOODBYE = 'Happy trails!'
const PROMPT = 'You: '

/**
 * Runs one chat from the greeting to the goodbye: asks for a line, hands it to Scout, prints
 * the reply, and repeats. It ends when the customer types `quit` or closes the input.
 * @param options.ask Shows the prompt and waits for one typed line. Resolves to null once
 * the input is closed, such as by Ctrl+D.
 * @param options.print Prints one line for the customer.
 * @throws Whatever `options.agent.turn` throws, such as a model call that failed.
 */
export async function runChat(options: {
  agent: ReturnType<typeof createAgent>
  ask: (prompt: string) => Promise<string | null>
  print: (line: string) => void
}): Promise<void> {
  options.print(GREETING)
  for (;;) {
    const typed = await options.ask(PROMPT) // one line, or null on Ctrl+D
    const message = typed?.trim() // '  quit  ' → 'quit'
    if (message === undefined || message.toLowerCase() === 'quit') break
    if (message === '') continue // nothing to answer

    const { reply } = await options.agent.turn(message) // message → Scout's reply
    options.print(`Scout: ${reply}`)
  }
  options.print(GOODBYE)
}
