# Tickets

Status: planning notes, written before the build and not kept up to date. The wording the
model is sent lives in `src/`: prompts, tool descriptions, play hints, and rejection notes.

Twelve tickets, in build order, except that ticket 12 is built straight after ticket 9.
Tickets 1 to 5 and 8 need no API key. Tickets 6, 7, 10, and 12 need a working key for their
live checks.

| # | Ticket | Depends on | Needs key |
| --- | --- | --- | --- |
| 1 | Project scaffold | | no |
| 2 | Tool contract, validation, two strikes | 1 | no |
| 3 | `lookup_order` | 2 | no |
| 4 | `search_products` and flavours | 2 | no |
| 5 | `issue_early_risers_code` | 2 | no |
| 6 | Agent loop | 2 | yes |
| 7 | Prompts and reply schema | 6 | yes |
| 8 | Reply checks | 2 | no |
| 9 | CLI and trace | 6 | no |
| 10 | Simulations, README, CoderPad check | all | yes |
| 11 | Logo and styled prompt | 9 | no |
| 12 | Reply layout | 9 | yes |

## 1. Project scaffold

**Goal:** an empty project that runs under CoderPad's two targets.

- `package.json` with `main` (`tsx src/index.ts`) and `test` (`jest`), matching the
  template. Add `zod`; `openai` is added in ticket 6, where it is first used.
- Dev tools for the action-checks plugin: `oxlint`, `oxlint-tsgolint`, and `fallow`. They
  take about 100 MB on disk, so leave them out of the CoderPad upload.
- `tsconfig.json`, `jest.config.js`, and `.cpad` copied from the CoderPad template.
- `.gitignore` with `.env` and `node_modules`.
- Load both datasets once and parse them with zod, so a bad file fails at startup.

**Files:** `package.json`, `package-lock.json`, `tsconfig.json`, `jest.config.js`, `.cpad`,
`.gitignore`, `src/index.ts`, `src/data.ts`, `src/data.test.ts`.

**Blast radius:** none yet. Every later ticket imports `ORDERS` or `CATALOG` from
`src/data.ts`.

**Done when:** `npm run main` prints a greeting, `npm run test` passes one spec, and
`npx tsc --noEmit` is clean.

## 2. Tool contract, validation, two strikes

**Goal:** one way to define a tool, so adding a feature is adding a file.

- A tool is `{ name, description, status, schema, run }`. `schema` is a strict zod object.
  `status` is the short phrase the customer sees while the tool runs.
- `z.toJSONSchema()` produces the schema sent to OpenAI, with `strict: true`.
- A dispatcher parses arguments with zod, then calls `run`, which returns
  `{ facts, plays }`.
- A failed parse returns an error message to the model (SYSTEM_PROMPT.md section 3).
- A strike is only an argument the schema does not define. A second strike for the same
  tool in one turn removes that tool until the next customer message.
- Any other bad argument is returned to the model without a strike.
- A call to an unknown tool, or arguments that are not JSON, get an error message and
  never throw.
- A business refusal, such as "outside the window", is a normal result and not a strike.

**Files:** `src/tool.ts`, `src/tool.test.ts`, `docs/SYSTEM_PROMPT.md` (one new message).

**Blast radius:** none yet. Tickets 3, 4, and 5 define their tools with `defineTool`, and
ticket 6's loop calls `newTurn`, `dispatch`, and `toOpenAITool`.

**Done when:** specs show an unknown prop is rejected, a second one removes the tool, the
strike count resets on the next turn, and neither a refusal nor a wrong-typed value counts.

## 3. `lookup_order`

**Goal:** order status and tracking, with the rules inside the tool.

- Match email (case-insensitive, trimmed) and order number (`w001`, `W001`, and `#W001`
  all match `#W001`) against the same record.
- Build the tracking URL only when a tracking number exists.
- An ordered SKU is found only when it equals a catalog SKU verbatim: the same string,
  character for character, with no case folding, trimming, or partial matching. Every
  other SKU is reported as missing from the catalog.
- Compute pairings and attach plays (TRIGGERS.md). `pairings` is empty unless the order is
  `delivered`, so the model never holds a product to sell before the offer is allowed.
- Items and pairings are `{ sku, name }`. A refusal returns `facts: null`.
- The tool is made by `createLookupOrder(session)`, once per session, because it holds
  that session's refusal count. It writes the verified email to the shared `session`
  (ADR entry 36).
- On no match, return the `recheck_details` play and no facts. The result is identical
  whether the email, the order number, or both were wrong.
- The first successful lookup binds the session to that email. This check runs before the
  data is read: a later call with a different email returns the `different_customer` play
  and no facts, even when that email and order number are a valid pair.
- A session gets three tries. The second refused lookup adds the `last_attempt_warning`
  play. The third returns `too_many_attempts` alone, and so does every lookup after it.
  Every refusal counts, including `different_customer`, so probing other customers'
  orders also ends lookups. Mark the counter with a `ponytail:`
  comment: it resets when the CLI restarts, and the real control is a rate limit at the
  order API.
- The result holds one order and nothing else. No tool lists orders by email, and the
  orders file never enters the prompt.

**Files:** `src/tools/lookupOrder.ts`, `src/tools/lookupOrder.test.ts`, `src/plays.ts`
(rules and pairing scoring), `src/data.ts` and `src/tool.ts` (export the types now used).

**Blast radius:** `src/tool.ts` and `src/data.ts` change only by exporting types. Ticket 4
reuses the pairing scoring.

**Done when:** a spec reproduces the "expected plays for every order" table in
TRIGGERS.md, and specs show: wrong email, wrong order number, and both wrong return
deep-equal results; after verifying as one customer, another customer's valid pair returns
no order data; and the fourth lookup after three refusals is refused even when valid.

## 4. `search_products` and flavours

**Goal:** product answers that come only from the catalog.

- Arguments: `query` (keywords), `product` (the one thing the customer wants to buy, or an
  empty string), `tags` (a list limited to the catalog's real tags, may be empty), and
  `intent`.
- A product matches when a query word hits it or it carries one of the `tags`. Query hits
  rank first, a tagged product comes ahead of an untagged one with the same hits, and a
  tag never removes a product the query names (ADR entry 40).
- When the query has words and none hits any product, return no matches, whatever the
  tags. Filler words such as "for" and "the", and vague words such as "gadgets" and
  "stuff", are not query words, so a tag passed with one still lists its products
  (ADR entry 46).
- When `product` has words and no catalog product mentions any of them, return no matches,
  even if another query word hits. "Stove" for "a stove for the trail" returns nothing,
  though "trail" is a Hairbrush tag (ADR entry 47). A `product` that is exactly a catalog
  tag, ignoring case, is read as a tag, with no product named.
- Each pair of neighbouring query words is also tried joined, so "jet pack" finds the
  Jetpack.
- Match each query word of three letters or more against name, tags, and description,
  after stripping the endings `ing`, `es`, `s`, and `e` from both sides, so "hike" matches
  "Hiking". A word that would shrink below three letters is kept whole. Rank by number of
  hits and return the top three.
- A SKU in the query matches a catalog SKU whole, ignoring case, so `sosv008` finds
  `SOSV008` and `SOBN008` never does. (Order SKUs in `lookup_order` still match verbatim:
  that compares Sierra's data with Sierra's data, not customer typing.)
- The ranking is one pure function, so it can be swapped without touching the tool.
- Attach a flavour to each match from its tags (TONE.md section 2).
- Compute `pairing` for the top match with the scoring function `lookup_order` uses, and
  only when intent is `specific`. A browsing result holds no product to sell.
- Attach plays (TRIGGERS.md).
- The tool is made by `createSearchProducts()`, once per session, because it remembers
  which selling plays it has already returned. `pairs_well` is returned once per session,
  and after that `pairing` is empty for every product. `low_stock` is returned once per
  product; `inventory` is a fact and is always reported (ADR entry 34).
- Mark the keyword match with a `ponytail:` comment: it has no synonyms, and the upgrade
  is saved synonyms per product, then embeddings.

**Done when:** specs show "backpack" finds the backpack first, "hike" finds it too, the tag
`Food & Beverage` returns only the two food products, a nonsense query returns
`ask_one_question`, every product gets the flavour listed in TONE.md, `low_stock`
fires for the two products with 14 in stock, and a `specific` search for "jetpack" carries
`pairs_well` with the Hairbrush while one for "lampshade" carries no pairing. Within one
session, `pairs_well` is returned once and never again, even for a different product;
`low_stock` is returned once for each product; and a new session starts fresh.

## 5. `issue_early_risers_code`

**Goal:** a discount code that only the clock can unlock.

- Keep the promotion's facts in one constant: name, code word, percent off, time zone,
  start hour, and end hour. The play hints and the facts are built from it, so the hours
  Scout states cannot disagree with the hours the code enforces.
- `isOpen(promo, now)` is a pure function that returns true or false. The tool does the
  acting: it reads the clock, calls `isOpen`, issues the code, and saves it to the session.
- The tool is made by `createEarlyRisers(now, session)`, once per session. `now` is a
  function that returns the current time, so tests can set it.
- Each issued code adds one line to `session.issuedCodes`: the code, when it was issued,
  and the verified email, or `null` if the customer has not looked up an order. The email
  is never in the tool's result (ADR entry 36).
- Convert to `America/Los_Angeles` with `Intl.DateTimeFormat`. The window is 8:00:00 to
  9:59:59 AM.
- The code is human readable and unique: the code word, the percent off, a dash, and four
  random characters, such as `RISER10-K7QF`. The percent comes from the constant. The
  four characters come from `crypto.randomInt` and leave out `I`, `O`, `0`, and `1`.
  Mark it with a `ponytail:` comment: random is not guaranteed unique, and a real
  checkout system issues and records each code.
- One code per session. A repeat request returns the same code, even after the window
  closes.
- `SCOUT_NOW` environment variable overrides the clock when no `now` is passed in, so the
  feature can be demoed outside the window. A value that is not a date stops the app with
  a message naming `SCOUT_NOW`. The trace shows when it is set.

**Done when:** specs pass at 7:59, 8:00, 9:59, and 10:00 Pacific, on a date in daylight
time and a date in standard time, and two sessions get different codes.

## 6. Agent loop

**Goal:** the hand-written loop that turns one customer message into one reply.

- First step: run the probe with a working key. It must show a strict tool call and a
  `{ mood, reply }` reply in the same request on `gpt-4.1-mini`.
- Keep history in our own array and resend it on each call.
- Call Chat Completions with the tools, `parallel_tool_calls: false`, and the reply schema.
- Run tool calls through the dispatcher and append results, until the model replies.
- A tool call always wins: when a response carries a tool call, ignore any reply text in
  it. Only a response with no tool call is the reply (ADR entry 31).
- Stop after eight model calls in one turn and send the apology response. The cap is one named
  constant. It counts model calls inside one turn, never turns in a conversation.
- A turn that ends in the apology response keeps the customer's message and every finished
  tool call and result in history. Only the rejected replies are dropped (ADR entry 44).
- Handle a refusal and `finish_reason: "length"` (ADR entry 20). The retry shows the model
  the rejected reply and a note saying what was wrong. Neither is kept in history
  (ADR entry 38).
- A tool whose own code throws does not crash the turn. The dispatcher tells the model the
  tool failed and why, and removes the tool for the rest of the turn (ADR entry 38).
- The model client is passed in as one function, request in and response out, so specs
  use a fake. `createAgent({ model, tools, systemPrompt })` returns `turn(message)`, which
  resolves to `{ mood, reply }`. The apology response has `mood: null`.
- No SDK: the loop needs no OpenAI package, and the real client is plain `fetch`
  (ADR entry 37, ticket 9).
- The reply schema lives in `src/prompts.ts` (ticket 7).

**Done when:** the probe passes live, and offline specs with a fake model cover a tool
call then a reply, a response that carries both a tool call and reply text, the step
cap, a refusal, and cut-off output.

**If the probe fails:** drop the reply schema and have the model report the mood
through a tool argument. Update ADR entry 16.

## 7. Prompts and reply schema

**Goal:** the text in SYSTEM_PROMPT.md and TONE.md, assembled in one file.

- The system prompt, built from the persona and the mood table.
- The reply schema `{ feeling, mood, reply }` as a zod object, used for the request and
  for parsing. `feeling` is how the customer sounds, and it stays inside the loop.
- Moods and flavours as plain objects, so a spec can check them against the docs.
- The flavour prompts fill a `{FLAVOURS}` slot in the system prompt, because a search
  result carries only the flavour's name (ADR entry 39).
- The spec reads `SYSTEM_PROMPT.md` and `TONE.md` and fails when the system prompt, a mood
  prompt, a flavour prompt, or a tool description differs from them.

**Done when:** a spec confirms every mood name in the schema has a prompt, and a live
check shows an angry message with no tool call still returns `calm_direct`.

## 8. Reply checks

**Goal:** code catches a reply that breaks a rule before the customer sees it.

- `checkReply(reply, toolResults)` in `src/checks.ts` is a pure function that returns
  every problem it finds. The loop passes it every tool result of the session.
- `productsNotLookedUp` sends a reply back when the customer named a product,
  `search_products` did not run this turn, and no tool result has named it (ADR 49).
- Any mood: no `$` amount; any discount code or URL must appear in a tool result from
  this session. A code is a run of capitals and digits, six characters or more, with at
  least one of each. A URL is anything starting `http://`, `https://` or `www.` in any
  case, or a bare domain followed by a path. A time range such as `8-10AM` or
  `8AM-10AM` is not a code, and
  neither is a word in the item number shape such as `SOBP009`.
- `calm_direct`: no exclamation mark, no emoji, and no catalog product unless it is on the
  customer's order or a search returned it as a match. A pairing is never allowed
  (ADR entry 41).
- A product is spotted by its name without the owner, ignoring case. A nickname such as
  "the protein bars" is not spotted.
- A failed check returns a reason. The loop sends it back once, then uses the apology response.
  The loop already sends a note for an unusable reply (ticket 6), so a check only supplies
  its reason and shares that one retry.

**Done when:** specs give one failing and one passing reply for each check.

## 9. CLI and trace

**Goal:** the thing the reviewer runs.

- `readline` loop with a greeting, `quit` to exit, and a clean exit on Ctrl+D.
- While a turn runs, show one dim italic status line above the prompt, and erase it when
  the reply prints. It reads `thinking...` during a model call. During a tool call it
  reads that tool's own `status` phrase, such as `checking your order...`, so the text
  says what that tool does. It is written by code, never by the model, and is skipped
  when output is not a terminal (ADR entry 32).
- `--trace` prints each tool call, its plays, the mood, and any failed check, to
  stderr. It also prints every failure and what the model was told about it: a tool call
  that was corrected or removed, a tool that threw, and a rejected reply with its reason.
  The loop reports these to the CLI as they happen.
- A model call that fails, such as a rate limit or a network error, is tried three times
  by the client. If it still fails, the customer sees one plain line offering a retry
  (`y` sends the same message again, `n` drops it, anything else is a new message), the
  cause goes to stderr, and the session carries on. When no tool has run yet in the turn,
  the loop forgets the customer's message, so a retry does not send it twice. Once a tool
  has run, the turn stays in history (ADR entry 48).
- The model client is one `fetch` call to Chat Completions, passed to `createAgent`
  (ADR entry 37).
- A missing or rejected API key prints one clear line and exits, with no stack trace.
- When a tool result carries the `too_many_attempts` play, print Scout's reply, which
  explains what happened, then exit the app (ADR entry 25).
- `--trace` prints `session.issuedCodes` when the chat ends (ADR entry 36).
- When this ticket is built, add ADR entries for two decisions that are only written here
  so far: the trace shows every failure and what the model was told, and a failed model
  call forgets its turn.

**Done when:** a manual run covers all three features, and a run with no key shows the
clear message.

## 10. Simulations, README, CoderPad check

**Goal:** proof that the conversation design holds, and a submission that runs.

- `npm run sim` plays six to eight scripted conversations against the live model and
  asserts per turn: the mood, the plays, and that the reply checks pass.
- Cases: happy order lookup, wrong details, a second customer's order in one session,
  `error` order, angry customer, unsure shopper,
  promo inside and outside the window, promo never mentioned unprompted, an unknown SKU.
- README: setup, usage, the design in a few paragraphs, and a link to ADR.md.
- README, under extensions: each issued promo code is recorded with the verified customer
  (ADR entry 36), so marketing can later find customers who never asked for a promotion
  and reward them with an unprompted code. It is not built: it needs customer tenure and
  a checkout system, which this exercise does not have, and every request would have to
  be recorded, including those refused outside the window.
- Upload to a TypeScript multi-file CoderPad with `.env`, then run both targets there.

**Done when:** simulations pass, and both CoderPad targets run on the uploaded copy.

## 11. Logo and styled prompt

**Goal:** a first impression that looks like Sierra, with no new dependency.

- On start, print the Sierra flower mark (36 columns by 18 rows of half-block characters,
  stored as a string constant) with two blank lines above and below, then
  `S I E R R A   O U T F I T T E R S` as plain text.
- In a terminal the mark blooms outward from the centre in about a second, in green with
  a brighter leading edge. It is green even when `NO_COLOR` is set.
- When output is not a terminal, print the static mark with no escape codes.
- The input prompt and the `Scout` label are styled with raw escape codes, only in a
  terminal that allows colour. No menus: Scout asks its questions in its own words.
- Built on Node built-ins only. The working prototype is
  `.amp/in/orb-backup/logo/bloom.mjs`, and the mark is in `out/logo.txt` beside it.

**Done when:** a spec shows piped output has no escape codes and the mark's 18 rows, a
manual run shows the bloom, and the bloom has been tried in CoderPad's terminal. If
CoderPad garbles the cursor movement, ship the static green mark there.

## 12. Reply layout

**Goal:** a reply reads like a message in a chat app: short blocks with space between them,
and a list where there is a list. Added 2026-12-07, built after ticket 9.

Measured on 2026-12-07 against the live model, order #W002, 10 runs: no reply put the two
items on their own lines, and one put the tracking link on its own line. With a `list_items`
hint added by a scratch script, all 10 listed the items, and blank lines stayed patchy.

- A new `list_items` play on every successful order lookup. Its hint asks for one line with
  the order status, then each item name on its own line starting with `- `, then the rest,
  with a blank line between the three parts. Code attaches it, as with every play, and it
  is the first play in the list.
- The table "Expected plays for every order in the dataset" in `docs/TRIGGERS.md` gains
  `list_items` on every row, and that table is the failing test.
- One line in the "Reply format" section of the system prompt, for every reply: short
  paragraphs with a blank line between them, and any list one item per line starting with
  `- `. The prompt's "no Markdown" rule stays, with `- ` named as the one exception,
  because a terminal shows `**` and `#` as typed.
- The CLI prints a blank line after each reply, so each `You:` and `Scout:` block stands
  apart. This part is code and is tested in `src/chat.test.ts`.
- No reply check rejects a badly laid-out reply. A rejection costs a second model call,
  and layout is not worth one.

The target, from the order above:

```text
Order #W002 is in transit:

- Pol's Peregrine Pathfinder Plane
- Ishmeet's Jetpack

Quite the adventure duo! Track its journey here:
https://tools.usps.com/go/TrackConfirmAction?tLabels=TRK987654321
```

**Done when:** the play's test passes, and `.amp/in/orb-backup/layout_probe.ts` shows, over
20 live runs each, the items listed with `- ` for an order lookup and a blank line between
paragraphs for a product recommendation. The numbers go in the ADR entry.
