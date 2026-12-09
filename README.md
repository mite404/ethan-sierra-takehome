# Scout

A CLI chat agent for Sierra Outfitters. It looks up orders, searches the catalog, and issues
Early Risers promo codes. [ADR.md](ADR.md) is based off my working log of decisions &
tradeoffs.

## Setup and usage

Needs Node 20.12 or newer and an OpenAI API key in a `.env` file in this folder. A key from
`.env` is read before the environment.

```sh
npm install
echo 'OPENAI_API_KEY=sk-...' > .env
npm run main
```

| Command | What it does |
| --- | --- |
| `npm run main` | Starts the chat. Type `quit` or press Ctrl+D to leave. |
| `npm run main -- --trace` | Also prints each tool call, each rejected reply, and the mood. |
| `SCOUT_NOW=2026-07-15T15:30:00Z npm run main` | Stops the clock, to demo the promo hours. |
| `npm test` | Unit tests. Offline, about two seconds. |
| `npm run e2e` | Types into the real CLI against the live model, one run per case. |
| `npm run sim -- 5` | A smoke test. Scripted conversations against the live model, five runs each. Five is the default. |
| `npm run sim -- 20` | A measurement. The same conversations, twenty runs each. |
| `npm run sim -- explore` | Simulated customers chat freely, and code checks the rules. |
| `npm run sim -- adversary` | A simulated customer tries to break the rules. |

## Design

Code decides what may happen, and the model decides what to say.

```text
customer line
   └─ chat loop (src/chat.ts)      refuses empty, too-long, and too-fast lines
        └─ agent loop (src/agent.ts)
             ├─ model asks for a tool → the tool runs → { facts, plays } goes back
             ├─ model writes a reply  → checks (src/checks.ts) read it
             │       ├─ passes → the customer sees it
             │       └─ breaks a rule → not sent, and the model is told why and rewrites
             └─ no usable reply → a fixed apology, never a broken reply
```

- **A tool returns facts and plays.** Facts are what is true. Plays are conversation moves
  that code in `src/plays.ts` chose from the facts, such as "offer two picks" or "this pairs
  well". The model writes the words.
- **Code checks every reply before the customer sees it.** `checkReply()` in `src/checks.ts`
  rejects a price, a link or code no tool returned, an internal name, and a recommended
  pairing offered to a frustrated customer. A rejected reply goes back with the reason, so
  the model can fix it.
- **Each feature is one tool** in `src/tools/`. A tool enforces its own rule in code. The
  order lookup needs the email and order number to match, and the promo tool reads the
  clock. The promo tool is not handed to the model until the customer has typed "Early
  Risers". The model cannot talk its way past either, because it never holds the data.
- **A bad tool call goes back to the model and never crashes the turn.** Each tool's
  arguments are one zod schema, which is also the JSON Schema sent to OpenAI. A call that
  breaks it returns what to correct. An argument the model invented is a strike, and
  `newTurn()` in `src/tool.ts` removes a tool after two strikes, until the next customer
  message (ADR 10).

| Where | What |
| --- | --- |
| `src/index.ts`, `src/chat.ts` | The terminal, and the loop from a typed line to a printed reply |
| `src/agent.ts`, `src/checks.ts`, `src/tool.ts` | The agent loop, the reply rules, and tool dispatch |
| `src/tools/`, `src/plays.ts`, `src/prompts.ts` | The three tools, the plays, and the prompts |

## Voice

Scout sounds like a witty outdoor-gear copywriter, and that never changes. A mood and a
flavour adjust it on each reply. The full prompts are in [src/prompts.ts](src/prompts.ts).

**Mood** is how Scout talks to this customer. The model picks one per turn.

| Mood | The customer sounds | Scout's response style |
| --- | --- | --- |
| `trail_buddy` | excited, friendly, or simply asking | Full voice: emojis, outdoors phrases, a little wit |
| `patient_guide` | unsure, hesitant, or confused | Plain words, at most one emoji, one question at a time |
| `calm_direct` | frustrated, let down, or complaining | Apology or answer first, no emojis, no jokes, no selling |

**Flavour** is how Scout talks about this product. Code picks it from the product's tags.

| Flavour | Products | Scout's response style |
| --- | --- | --- |
| `trail_guide` | Backpack, Skis | Practical guide: conditions, terrain, what the day demands |
| `gear_nerd` | Hairbrush, Jetpack, Invisibility Cloak | Tested gear review: verdict first, dry wit over hype |
| `trail_fuel` | Energy Drink, Protein Bars | Playful snack taste test: when it earns its place in the pack |
| `explorer` | Pathfinder Plane | Big horizon, dry understatement: where it takes them |
| `base_camp` | Red Shoes, Lampshade | Tasteful and relaxed: comfort and style after the adventure |

The same store, two customers:

```text
You: where is my order w002? my email is jane.smith@example.com
Scout: Your order W002 is in-transit, trekking its way to you. [...]
       Looks like your next adventure is just getting started with this gear on the way! 🏕️

You: This is ridiculous, I've asked twice. Do you have a jetpack or not??
Scout: Yes, we do have Ishmeet's Jetpack. It's lightweight and durable, great for short
       bursts of speed or longer, scenic flights. [...]
```

Code enforces two tone rules. The calm mood allows no emoji and no exclamation mark, both in
the model's replies (`src/checks.ts`) and in the fixed lines `src/chat.ts` prints after one,
such as the goodbye. Sign-off phrases such as "Onward into the unknown!" reach the model
only with a catalog search that found a product. Left in the system prompt, they ended 91 of
239 replies that had searched nothing.

## Testing

| Layer | Question | How | Command |
| --- | --- | --- | --- |
| Rules in code | Does the code do exactly this? | Unit tests with exact answers | `npm test` |
| The loop | Does a bad reply get caught and rewritten? | The real loop with a scripted model | `npm test` |
| The assembled app | Does the real CLI start, answer, and exit? | One run per case | `npm run e2e` |
| The live model | How often does the conversation go right? | Many runs and a pass rate | `npm run sim -- 20` |

A simulation passes on a rate. A safety rule must hold every time ("no reply holds a dollar
amount"), and a quality rule most of the time ("the reply says there are no prices to
share"). Five runs is a quick check. A rule that holds nine times in ten still fails it
about one run in twelve. Twenty runs is the measurement. `explore` and `adversary` let a
second model play the customer to find what nobody scripted. They report, and do not gate.

No test says whether the tone is good, only whether it is within the rules. That needs a
person or a model as judge.

## Search

`search_products` matches words, not meaning. The model reads the customer's sentence and
writes `query`, `tags`, and `product`, the one thing they want to buy. `namesUnsold()` in
`src/tools/searchProducts.ts` then checks the catalog. When no product mentions that
`product`, the search returns nothing and Scout asks a question. So "a stove for the trail"
does not return the Hairbrush because it is tagged "Trail".

Known limit: a synonym misses. No product's name, description, or tags hold the word "bag",
so "a bag for hiking" can miss the Backpack. I would rather have the agent say "nothing
matched" than show the wrong product. Matching synonyms takes embeddings, and they were off
limits for this assignment.

## What I would do next

1. Trim the history. Every turn sends the whole conversation and every old tool result, so
   a long chat grows in cost and will one day pass the model's limit.
2. Search by meaning. First add synonyms to the word index, written once from the catalog
   and saved ("bag, rucksack, pack" for the Backpack), which keeps the search a word match
   and its tests offline. Then keywords plus embeddings, once wording varies more than saved
   words cover.
3. A judge for tone, run over the simulation transcripts, with a person checking its scores.
4. Read the `Retry-After` header on a rate limit, and tell a bad request apart from a lost
   connection in what the customer is told.
5. Re-engage loyal customers who never use promotions. Scout already records each issued
   promo code with the verified customer (ADR 36). With that, marketing could find
   long-time customers who have never used a promotion and email them one. It needs how
   long each customer has been with the store and a checkout system, which this exercise
   lacks.
