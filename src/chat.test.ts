import { createAgent } from './agent'
import { runChat } from './chat'

// The chat is tested offline with three fakes: typed lines stand in for the keyboard, an
// array stands in for the screen, and a scripted model stands in for OpenAI. Scout itself is
// real, so these cases cover the path from a typed line to a printed reply.

type Model = Parameters<typeof createAgent>[0]['model']
type ModelRequest = Parameters<Model>[0]

const GREETING = "Scout here, from Sierra Outfitters. 🏔️ Ask me about an order or our gear. Type 'quit' when you're done."
const GOODBYE = 'Happy trails!'
const PROMPT = 'You: '

// What the model answers, in the { feeling, mood, reply } shape the loop reads.
const says = (reply: string) => ({
  choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ feeling: 'fine', mood: 'trail_buddy', reply }), refusal: null } }],
})

// Starts a chat where the customer types `typed`, one line per prompt, then presses Ctrl+D.
// The model answers with `replies` in order.
function setup(typed: string[], replies: string[] = []) {
  const screen: string[] = [] // every line printed
  const prompts: string[] = [] // every prompt shown before a line is typed
  const requests: ModelRequest[] = []
  const model: Model = (request) => {
    requests.push(structuredClone(request))
    return Promise.resolve(says(replies[requests.length - 1]))
  }
  const lines = [...typed]

  const chat = runChat({
    agent: createAgent({ model, tools: [], systemPrompt: 'You are Scout.' }),
    print: (line) => screen.push(line),
    // A typed line, or null once the customer has pressed Ctrl+D
    ask: (prompt) => {
      prompts.push(prompt)
      return Promise.resolve(lines.shift() ?? null)
    },
  })
  return { chat, screen, prompts, requests }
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

    expect(screen).toEqual([GREETING, 'Scout: We do!', 'Scout: Any time.', GOODBYE])
    expect(prompts).toEqual([PROMPT, PROMPT, PROMPT]) // two lines typed, then Ctrl+D
  })

  it('does not send an empty line to the model', async () => {
    const { chat, requests } = setup(['', '   ', 'hello'], ['Howdy!'])

    await chat

    expect(requests).toHaveLength(1)
  })
})

describe('leaving the chat', () => {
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
