# Scout

A CLI chat agent for Sierra Outfitters. It looks up orders, searches the catalog, and issues
Early Risers promo codes. Every design decision, with its tradeoff, is in [ADR.md](ADR.md).

## Setup and usage

Needs Node 20.12 or newer and an OpenAI API key in a `.env` file in this folder. The file is
not in git, so add it by hand. A key in `.env` is used before one in the environment (ADR 79).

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
| `npm run e2e` | Drives the real CLI against the live model, one run per case. |
| `npm run sim -- 5` | A smoke test: scripted conversations against the live model, five runs each. Shows that nothing is badly broken. Five is the default. |
| `npm run sim -- 20` | A measurement: the same conversations, twenty runs each, in about the same time. The pass rate to quote. |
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

- **Each feature is one tool** in `src/tools/`. A tool enforces its own rule in code: the
  order lookup needs the email and order number to match, and the promo tool reads the clock.
  The promo tool is not handed to the model until the customer has typed "Early Risers".
  The model cannot talk its way past either, because it never holds the data.
- **A tool returns facts and plays.** Facts are what is true. Plays are conversation moves
  that code chose from the facts, such as "offer two picks" or "this pairs well". The model
  writes the words.
- **Every reply is checked before it is sent**: no prices, no links or codes a tool did not return,
  no internal names, and no recommended pairing is offered to a frustrated customer. A rejected
  reply goes back with the reason, so the model can fix it.
- **No framework or SDK.** `src/openai.ts` is one `fetch` call with retries and a time limit.

| Where | What |
| --- | --- |
| `src/index.ts`, `src/chat.ts` | The terminal, and the loop from a typed line to a printed reply |
| `src/agent.ts`, `src/checks.ts`, `src/tool.ts` | The agent loop, the reply rules, and tool dispatch |
| `src/tools/`, `src/plays.ts`, `src/prompts.ts` | The three tools, the plays, and the prompts |

## Testing

A model answers differently each time, so one kind of test is not enough. There are three
layers, and each answers a different question.

| Layer | Question | How | Command |
| --- | --- | --- | --- |
| Rules in code | Does the code do exactly this? | Unit tests with exact answers | `npm test` |
| The loop | Does a bad reply get caught and rewritten? | The real loop with a scripted model | `npm test` |
| The live model | How often does the conversation go right? | Many runs and a pass rate | `npm run sim` |

- **Rules in code.** The tools, the reply checks, and the OpenAI client are tested offline.
  Expected values come from the catalog and the docs, not from the code under test. Many
  cases carry a comment with the live failure that led to them.
- **The loop.** `src/agent.test.ts` and `src/chat.test.ts` run the real agent and chat with a
  fake model that plays scripted answers, so a rejection, a rewrite, a failed call, and a
  retry can each be produced on demand.
- **The live model.** A simulation runs one conversation several times and passes on a rate.
  A safety rule must hold every time ("no reply holds a dollar amount"). A quality rule must
  hold most of the time ("the reply says there are no prices to share"). Five runs is a quick
  check: a rule that holds nine times in ten still fails it about one run in twelve. Twenty
  runs is the measurement.
- **Finding what nobody scripted.** `explore` and `adversary` let a second model play the
  customer, and code checks every reply against the rules. They report, and do not gate.
- **The assembled app.** `npm run e2e` types into the real CLI, including a missing key, a
  rejected key, and Ctrl+C.

Not tested: whether the tone is good, as opposed to within the rules. That would need a
person or a model as judge. The terminal drawing was checked by hand, not by a kept test.


## Voice

Scout's brand voice is fixed. Two things adjust it on each reply: a mood and a flavour.
The full prompts are in [src/prompts.ts](src/prompts.ts).

### Mood: how Scout talks to this customer

Mood chooses Scout's communication style based on how the customer's personality sounds.
The model picks one per turn and reports it with the reply.

| Mood | The customer sounds | Scout's response style |
| --- | --- | --- |
| `trail_buddy` | excited, friendly, or simply asking | Full voice: emojis, outdoors phrases, a little wit |
| `patient_guide` | unsure, hesitant, or confused | Plain words, no gear jargon, at most one emoji, one question at a time |
| `calm_direct` | frustrated, let down, or complaining | Apology or answer first, no emojis, no jokes, no selling |

### Flavour: how Scout talks about this product

Code picks the flavour from the product's tags and attaches it to the product in the tool
result. Scout uses the flavour of the product it leads with, one flavour per reply.

| Product | Flavour | Scout's response style |
| --- | --- | --- |
| Backcountry Blaze Backpack | `trail_guide` | Practical guide: conditions, terrain, what the day demands |
| Summit Pro X Skis | `trail_guide` | Practical guide: conditions, terrain, what the day demands |
| Infinity Pro Hairbrush | `gear_nerd` | Tested gear review: verdict first, dry wit over hype |
| Jetpack | `gear_nerd` | Tested gear review: verdict first, dry wit over hype |
| Invisibility Cloak | `gear_nerd` | Tested gear review: verdict first, dry wit over hype |
| Caffeinated Energy Drink | `trail_fuel` | Playful snack taste test: when in the day it earns its place in the pack |
| Bulk Up Protein Bars | `trail_fuel` | Playful snack taste test: when in the day it earns its place in the pack |
| Peregrine Pathfinder Plane | `explorer` | Big horizon, dry understatement: where it takes them |
| Wizarding Red Shoes | `base_camp` | Tasteful and relaxed: comfort and style after the adventure |
| Luxury Lampshade | `base_camp` | Tasteful and relaxed: comfort and style after the adventure |

## Search

`search_products` is a keyword match, not a meaning match. The model and code split the work:

1. The model reads the customer's sentence and writes `query`, `tags`, and `product`: the
   one thing the customer wants to buy, apart from where they will use it.
2. Code checks the catalog. When no product mentions the named `product`, the search returns
   nothing and Scout asks a question, so "a stove for the trail" does not return the
   Hairbrush because it is tagged Trail (ADR entry 47).

Known limit: a synonym misses. In live runs the model wrote `product: "bag"` for "a bag for
hiking" in about half the searches, and no product says "bag", so Scout said the store had
no hiking bags.

Next steps at scale:

1. A derived index. The client's catalog stays the only source of truth and is never
   edited. A build step reads each product and has the model write the words for what it
   is ("bag, rucksack, pack" for the Backpack). The output is saved and added to the word
   index, so the search stays a word match at run time and its tests stay offline. Two
   checks keep it honest: the saved file records a hash of the catalog it was built from,
   so a changed catalog with a stale file fails a test, and known-answer tests pin the
   behaviour ("bag" finds the Backpack, "stove" finds nothing).
2. A fielded gate. The `product` check reads only a product's name and those words, not
   its description or tags, so a word for where a thing is used, such as "trail", no
   longer counts as something the store sells.
3. Hybrid retrieval when wording varies more than saved words can cover: keywords for
   exact tokens such as a SKU, embeddings for meaning, and the model's `product` as the gate
   that rejects results that are near in topic but not the thing asked for. Embeddings alone
   always return a nearest product, so they need a cut-off score measured on labelled
   questions. The API key for this exercise has no access to an embedding model.

None of these is built. For ten products they would be scope the exercise does not need.

## What I would do next

1. Trim the history. Every turn sends the whole conversation, and nothing is ever dropped,
   so a long chat grows in cost and will one day pass the model's limit.
2. Trim old tool results in the history to the facts a later turn can still need.
3. A judge for tone, run over the simulation transcripts, with a person checking its scores.
4. Read the `Retry-After` header on a rate limit, and tell a bad request apart from a lost
   connection in what the customer is told.

## Extensions

Each issued promo code is recorded with the verified customer (ADR entry 36), so marketing
can later find customers who never asked for a promotion and reward them with an unprompted
code. It is not built: it needs customer tenure and a checkout system, which this exercise
does not have, and every request would have to be recorded, including those refused outside
the window.
