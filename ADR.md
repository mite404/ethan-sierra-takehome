# Architecture Decision Record

Short log of design decisions and the tradeoffs behind them. Newest entries go at the bottom.

## 1. One tool loop, not a router graph

2026-11-26. A single LLM loop picks tools. Code does not classify intent into graph nodes.
Real conversations mix intents in one message ("where's my order, and what goes with it?"),
which a router handles worst. Tradeoff: orchestration order is less predictable, so
determinism has to live in the tools (see 3).

## 2. One tool per feature

2026-11-26. `lookup_order`, `search_products`, and `issue_early_risers_code` each do one job
with a small input schema. Adding a feature means adding a tool, not editing a shared one.
Tradeoff: some overlap is possible later (for example order lookup and product lookup).

## 3. Business rules are enforced inside tools, not in the prompt

2026-11-26. The promo tool checks the Pacific clock itself, and the order tool checks that
email and order number match the same record. The prompt can be ignored or jailbroken. Code
cannot. Tradeoff: rules are spread across tools instead of sitting in one readable prompt.

## 4. Slot-filling is a tool precondition

2026-11-26. `lookup_order` requires both email and order number in its schema, so the model
must ask the customer for whatever is missing before it can call the tool. This gates the
flow without a state machine. Tradeoff: the model decides how to ask, so wording varies.

## 5. Tools return facts and plays

2026-11-26. Every tool result is `{ facts, plays }`. Facts are data the reply may state. A
play is one suggested conversational move (for example `offer_pairing`), chosen by a plain
lookup table in code. Tradeoff: a play is a hint, so the model may still skip it. Evals
check that it does not.

## 6. The same model writes the reply

2026-11-26. No separate copywriter call. One system prompt holds the brand voice, so tone
is judged against one context and each turn costs one model pass after tools. Tradeoff:
voice and policy share a prompt. Split out a writer only if tuning one breaks the other.

## 7. Cross-sell is verified first, then opt-in

2026-11-26. Only a successful `lookup_order` can emit the `offer_pairing` play, so purchase
history is never used for an unverified person. The agent offers once and gives product
detail only when the customer says yes. The offer works like a storefront that knows what
you bought and, on your next visit, recommends similar items in the same category: it rests
on a real purchase, not a guess (reason added 2026-12-05). Tradeoff: fewer upsell moments
than an always-on recommender.

## 8. Promo code only on explicit request

2026-11-26. No play ever produces a discount code. The brief says the customer must
explicitly ask for the Early Risers Promotion. Outside 8:00-10:00 AM Pacific the tool
returns a refusal with the window, which the agent relays. If the customer asks whether any
discounts exist, the agent may describe the promotion and ask if they want a code.
Tradeoff: we leave conversions on the table to match the stated policy.

## 9. TypeScript and zod as the single schema source

2026-11-26. Each tool's zod schema generates the JSON schema sent to OpenAI and validates
the arguments that come back, using `.strict()` to reject unknown props. One definition
means the two cannot drift. Tradeoff: with `strict: true` OpenAI
already constrains arguments to the schema, so zod mostly catches bad values. Chat
Completions is non-strict by default, so we set `strict: true` on every tool (docs checked
2026-11-27).

## 10. Validation errors go back to the model, and two strikes remove the tool

2026-11-28. A failed zod parse is returned as the tool result so the model can correct
itself. A strike is only an argument the schema does not define, which only the model can
produce. A second strike for the same tool in one turn removes that tool until the next
customer message. Other bad arguments are returned without a strike and are bounded by the
per-turn call cap. Tradeoff: a legitimate request can go unserved for one turn, which is
better than an unbounded retry loop. A tool whose own code throws is handled in entry 38: it
is reported to the model and removed after one failure.

## 11. Business refusals are not strikes

2026-11-26. "Outside promo window" and "email does not match order" are valid results the
agent should explain, not errors. Only schema validation failures count toward the two
strikes in 10. Tradeoff: two kinds of "no" for the loop to tell apart.

## 12. "Same category" means shared tags

2026-11-26. The catalog has no category field, only `Tags`, and some tags are jokes (the
hairbrush is tagged `Trail`). Pairings are picked by tag overlap with in-stock products.
Tradeoff: matches can be silly, which suits the brand voice but is not real merchandising.

## 13. Order SKUs missing from the catalog are named, never guessed

2026-11-28. Three orders reference SKUs the catalog does not contain (`SOBN008`, `SOGK009`,
`SOCH010`), each one prefix away from a real SKU. The order tool reports them as unknown and
the agent says it can't find details for that SKU. A SKU matches the catalog only verbatim,
character for character, in the order tool and in product search: SKUs are structured data
written by the store's systems, not typed by a customer, so a near match is a data fault and
not a typo. A customer told about an item they did not order stops trusting everything else
the agent says. `fulfilled` and
`error` orders have no tracking number, so the link is omitted. Tradeoff: some replies are
less complete, but nothing is invented.

## 14. Project layout mirrors CoderPad's template

2026-11-26. CoderPad's run target is `npm run main` (`tsx src/index.ts`) and its test target
is `npm run test` (Jest via `@swc/jest`), so the repo uses the same scripts and entry point.
Tests are named `<file>.test.ts` and sit beside the file they test (changed 2026-12-05 from
the template's `.spec.ts`, and Jest's default pattern runs both, so no config changed).
Tradeoff: `@swc/jest` strips types without checking them, so type errors only surface
through `tsc --noEmit`, not the test target.

## 15. Three tone layers under one fixed voice

2026-11-27. The persona is constant. A mood (how the customer feels, picked by the model), a play
(the task, picked by code), and a flavour (product tags, picked by code) adjust it, and the
mood wins. Task tone is written into each play's hint, and `trail_buddy` is the default
mood because the brief asks for enthusiasm. The agent is named Scout. Tradeoff: three
small tables to keep in step instead of one prompt paragraph.

## 16. The model returns `{ mood, reply }`

2026-11-27. The final message is JSON with `mood` limited to `trail_buddy`,
`patient_guide`, and `calm_direct`, so traces and simulations can assert tone. Code checks
the reply against the mood and retries once. Tradeoff: code learns the mood after plays
are attached, so it catches a bad reply instead of withholding the play. The live probe
confirmed it on 2026-12-05. The exact shapes are in PRD section 5. The field was called
`register` in drafts and renamed to `mood`, a plainer word for the same thing.

## 17. `calm_direct` turns the brand down, not off

2026-11-27. For a frustrated customer or an `error` order: apologise once, no exclamation
marks, no emojis, no pairing offer or tag jokes, and one warm outdoors line after the facts.
Tradeoff: the agent has no refund or handoff tool, so it can only state what it knows.

## 18. Chat Completions with our own message array

2026-11-27. History lives in a local array and is resent each call, with no server-side
conversation state (`previous_response_id`). The loop is fully visible and traceable, with
fewer moving parts. The `openai` package is the HTTP client for its types and retries. We
call only `chat.completions.create`. Tradeoff: we resend the full history each turn and
must trim it ourselves.

## 19. One tool call per step

2026-11-27. `parallel_tool_calls` is `false`. OpenAI's Structured Outputs launch notes say
parallel calls may not match supplied schemas. Tradeoff: a two-intent message takes two loop
steps instead of one.

## 20. A reply that breaks the schema gets a plain fallback

2026-11-27. OpenAI documents two cases where the final message will not match the reply
schema: a refusal (`message.refusal` is set) and output cut off at the token limit
(`finish_reason` is `length`). The loop checks both, parses the reply with zod, retries
once, then sends a fixed plain line. Tradeoff: the fallback is off-voice, but the customer
never sees broken JSON. These are not tool strikes (see 10). Since entry 38 the retry also
tells the model what was wrong with the reply.

## 21. The model is `gpt-4.1-mini`

2026-11-28. It is the only model Sierra's key listed when it was issued, so there is no
choice to make. It supports strict tools and JSON-schema replies per OpenAI's docs. Tradeoff:
a small model follows long prompts less reliably, so the prompt stays short and rules live in
code. The model name is one constant, since OpenAI lists a 2027-01-14 shutdown date.

## 23. Product search is tags plus stemmed keywords, and a miss becomes a question

2026-11-28. `search_products` filters by exact tags the model picks from the real tag list,
then ranks by keyword hits. Keywords and catalog words get naive suffix stripping first
(`ing`, `es`, `s`, `e`, not the Porter algorithm), so "hike" matches "Hiking". A search with
no hit returns the `ask_one_question` play, so the customer gets a clarifying question, not
a wrong product. Tradeoff: it misses synonyms ("bag"), related roots ("flying" and
"flight"), and words inside words ("lamp" in "Lampshade"). The model's tag choice and the
question cover those. Returning the whole catalog would be more forgiving at ten products
but does not scale. The ranking is one function to swap for Porter2 stemming or embeddings.
Entry 40 changed the first step: tags no longer filter.

## 24. A turn is capped at eight model calls

2026-11-28. Eight is the worst legitimate turn: three tool calls and a reply, one corrected
argument error per tool, and one reply retry. Past that the loop is stuck, so it prints a
fixed plain line and the session continues. The cap is per turn. A session has no turn
limit. Tradeoff: the number is derived, not measured. Simulations may move it.

## 25. A session sees one customer's orders, enforced in the tool

2026-11-28. `lookup_order` returns one order, only when email and order number match the
same record, and gives an identical refusal whichever detail was wrong. The first success
binds the session to that email. A different email is refused before any data is read, and a
session gets three tries: the second refusal warns that one is left, and on the third Scout
explains why and the app quits. The refusal count lives inside the tool and the verified
email on the shared session (entry 36), both outside the conversation, so the model can
neither read nor set them. Every refusal returns `facts: null` and one play, so the model
never holds another customer's data and no prompt can make it leak any. Tradeoff: this is
verification, not authentication. Anyone with both details sees that order, and the real fix
is a signed-in session.

## 26. Flavour prompts borrow the shape of tested outdoor reviews

2026-11-28. `gear_nerd` follows the gear-review shape (verdict first, one earning detail, who
it suits), `trail_fuel` says when in the day the snack earns its place, and `explorer` now
carries the climber-writing understatement that sat in the general voice. Each flavour bans
claims beyond the tool result, because the catalog has no specs, prices, or nutrition data.

## 27. Sierra's datasets stay exactly as given

2026-11-28. We tried a `Returnable` flag on each product and removed it: the two JSON files
are Sierra's fixtures and stay byte-for-byte what the PDF holds. Anything we need beyond
them lives in our code, derived from existing fields. If returns are added, a product is
non-returnable when its tags include `Food & Beverage`.

## 28. Terminal polish uses Node built-ins, not a TUI library

2026-11-30. The start-up logo, its bloom animation, and the styled prompt are written with
`util.styleText` and raw escape codes. Ink, chalk, clack, inquirer, and the TypeScript Charm
ports are all ESM-only while CoderPad runs CommonJS with Jest, and Scout is a line-by-line
chat that asks questions in its own voice, so menus and a full-screen framework add risk
without adding anything a reviewer grades.

## 29. Pairing also fires when a customer settles on a product

2026-11-30. A cart is the natural moment to pair, but the brief and data have no cart, so a
`specific` product search stands in for it: `search_products` attaches one `pairing` and the
`pairs_well` play. The post-delivery `offer_pairing` stays, since a verified order is the
only purchase history Scout has. Tradeoff: some pairings rest on one generic shared tag.

## 30. `tsconfig.json` differs from CoderPad's template in four settings

2026-12-05. We add `strict`, `noEmit`, and `types`, and change module resolution from
`node` to `node16`, because the type-aware linter (tsgolint) rejects the old setting and
does not find Jest's globals on its own. Only `tsc`, the linter, and the editor read this
file. `tsx` and Jest do not type-check, so the run and test targets behave as in the template.

## 31. A tool call always wins over reply text

2026-12-05. A turn is one customer message and everything until Scout prints one reply.
When a model response carries a tool call, the loop runs the tool and prints none of that
response's text, so a turn cannot end on "Let me check" before the lookup runs. That
waiting text is dropped because the model writes it only some of the time and before the
tool runs, so it would be inconsistent and can promise what the tool then refuses. Showing
it would also need its own reply checks, where a failure costs another model call while
the customer waits, and one Scout message per turn keeps simulations simple. The status
line in entry 32 covers the wait. Response shapes are in PRD section 5.

## 32. The customer is never left wondering: no silent waits, no silent failures

2026-12-05. While a turn runs, code shows one dim status line. It reads `thinking...` while
the customer waits on the model, and each tool's own phrase while that tool runs, such as
`checking your order...` for `lookup_order`. Every failure path ends in a plain sentence the
customer can read: the fixed snag line, the tool-unavailable reply, the retry offer after a
failed model call (entry 52), or the missing-key message. Code writes the status line, not
the model, so it cannot promise anything. A customer who can see what is happening,
including when it goes wrong, trusts the agent more.

## 33. An order result names products, and product details stay in `search_products`

2026-12-05. `lookup_order` returns items and pairings as `{ sku, name }` only, and
`pairings` is empty unless the order is `delivered`: until the customer holds the order,
Scout has not earned the trust to sell them another. Descriptions, tags, and stock have one home,
`search_products`, which the model calls when the customer says yes to a pairing.
The model then never holds a product to sell before the offer is allowed. Tradeoff: a
pairing the customer accepts costs one more tool call.

## 34. Code enforces "say it once" for the selling plays in product search

2026-12-05. `search_products` is made once per session and remembers which selling plays it
has returned. `pairs_well` is returned once per session, after which no product carries a
`pairing`: a shop clerk offers a recommendation once per visit, not at every item the
customer looks at. `low_stock` is returned once per product, though `inventory` is always
reported (entry 59 replaces the count with a word). The post-delivery `offer_pairing` is a
separate offer (entry 7), so a session can carry one of each. The clerk's offer while
shopping comes from what the customer is looking at, and the post-delivery offer comes from
what they bought. The hints already said "once", but that left the promise to the model
reading its own history. Now a repeat cannot happen because the play is not in the result.
Tradeoff: the tool records that it returned a play, not that Scout said it, so a play the
`calm_direct` mood skipped is still used up.

## 35. Early Risers: a pure function decides if the promotion is open

2026-12-05. `isOpen(promo, now)` is a pure function: given the same promotion and time it
always returns the same answer, and it reads no clock itself. The tool does the acting. It
reads the clock it was handed, calls `isOpen`, issues the code, and remembers it for the
session. Tests hand it a stopped clock, and `SCOUT_NOW` sets the clock for a demo. The
promotion's facts (name, code word, percent off, time zone, start hour, end hour) live in
one constant that feeds both the window text Scout states and the hours the code enforces,
so they cannot disagree, and a second promotion is a second constant passed to the same
function. Four rules sit around that function. A code already issued is still returned after
the window closes: the customer earned it inside the window, so asking for it again later
gives the same code, not a refusal. A refusal does not use anything up, so a customer turned
away outside the window gets a code if they ask again once it opens. The facts are plain
text the model can repeat as written, `8:00 to 10:00 AM Pacific Time` for the window and a
time such as `7:59 AM` for now, so it never has to format a time or work out a time zone
itself. The code is human readable and still unique, such as `RISER10-K7QF`: a word, the
percent off taken from the constant, and four random characters that leave out `I`, `O`,
`0`, and `1`. Tradeoff: the constant assumes a daily window in one time zone, so a promotion
with another kind of rule, such as a date range, needs a new field.

## 36. A shared session links an issued promo code to the verified customer

2026-12-06. The tools of one chat share a small `session` object. Two of its fields are the
verified email, written by `lookup_order`, and the list of promo codes issued, written by
`issue_early_risers_code`. The third, `closed`, is entry 53. Each line of that list holds
the code, when it was issued, and the verified email or `null`. This is the half of promo
tracking a chat agent owns. Checkout records who redeemed a code, and joining the two lists
on the code shows which issued codes led to a sale, how many went unused, and whether a code
was shared. The list holds only those three values for each code. Nothing the customer or
Scout says is recorded. That is why the code keeps a random part and carries nothing from
the customer's email: the login at checkout already says who redeemed, the random part says
which chat issued it, and email characters in a code would leak personal data and collide.
Only state that more than one part of the app needs goes on the session. The refusal count,
the plays already made, and the issued code stay private inside their tools. The model never
sees the session, and a test checks the email stays out of the promo tool's result.
Tradeoff: the tools are no longer fully sealed from each other, the email is the one
verified at the moment of issue, so a customer who looks up an order afterwards is recorded
as `null`, and the list lives in memory, printed only by `--trace` when the chat ends.

## 37. The model client is one function, and the real one is plain `fetch`

2026-12-06. The agent loop takes the model as one function: a Chat Completions request in, a
response out. The CLI passes a function that makes one `fetch` call to OpenAI, and tests
pass a fake that plays scripted responses. No OpenAI package and no AI SDK is installed. The
loop reads four fields of the response, so it declares those few types itself, and the
request is plain JSON the reader can see in full. Tradeoff: no typed error classes or
built-in retries, so the CLI turns a failed request into its own clear message.

## 38. A failure inside a turn is sent back to the model with its reason

2026-12-06. When something fails inside a turn, the model is told what failed and why, in
the same turn, so it can correct itself or explain it to the customer. Three paths now do
this. A tool call with bad arguments already got a message naming the problem (entry 10). A
reply that cannot be used is sent back with a note, `That reply was not sent. Problem: ...`,
placed after the rejected reply. Both go with the next model call only and are never kept in
history, so a later turn does not see a reply the customer never saw. A tool whose own code
throws, such as a service being down, no longer crashes the turn: the model gets the error's
one-line message and the line to give the customer, and the tool is removed for the rest of
the turn after that one failure, so a broken service is not called again. Tradeoff: the
model sees the error text and could repeat it, so the message tells it to leave the
technical detail out, and only the one-line message is sent, never a stack trace. This
extends entry 20, which retried an unusable reply without saying why.

## 39. Flavour prompts live in the system prompt, and results name which one applies

2026-12-06. A search result names a product's flavour, such as `gear_nerd`, and the system
prompt lists the five flavour prompts under a Flavours heading, filled into a `{FLAVOURS}`
slot the same way moods fill `{MOODS}`. Before this the name was sent and the prompt behind
it was not, so the model saw a label with no meaning. The tag table in `src/plays.ts` still
decides which flavour a product gets. The other choice was to return the prompt text beside
each product, as plays carry their hints. That puts the text next to the facts but repeats
it in every search result, and five short prompts are cheap to hold in the system prompt.
`src/prompts.test.ts` reads `SYSTEM_PROMPT.md` and `TONE.md` and fails when the text sent to
the model differs from them, so the documents stay the audited source. Tradeoff: every
request carries all five flavour prompts, including turns with no product in them.

## 40. A tag boosts a product in search and never filters one out

2026-12-06. In the first live run a customer asked for a jetpack and Scout said the store
had none. The model had searched for "jetpack" with the tag `Outdoor Gear`, the Jetpack is
tagged `Personal Flight`, and tags were a hard filter, so the product the customer named was
removed. The model picks tags by guessing from the customer's words before it sees any
product, and Sierra's tags are loose, so a guessed tag cannot be trusted to exclude. A
product now matches when the query hits it or it carries one of the tags. Query hits rank
first, and among equal hits a tagged product comes ahead. This trades precision for recall:
a search can return a tagged product the customer did not ask for, placed after the ones
they did, and it no longer hides a product we sell. A hard filter stays right for a tag the
shopper picks themselves, such as a category checkbox, which this chat does not have. The
same run of checks showed "jet pack" and "back pack" found nothing, because the search
compares whole words, so each pair of neighbouring query words is also tried joined.
Tradeoff: a joined pair can match by accident, which ten products make unlikely.

## 41. Code checks each reply against the session's tool results before it is sent

2026-12-06. Before a reply is printed, `checkReply` in `src/checks.ts` tests it against
rules the prompt states but cannot guarantee. It is a pure function of the reply and every
tool result of the session, and it returns every problem it finds so the one retry can fix
them together. In any mood a reply may not state a `$` amount, and every link and discount
code in it must appear in a tool result. The results are the whole session's, not the
current turn's, because a customer can ask for a link or a code again in a later turn where
no tool runs. In `calm_direct` a reply may hold no exclamation mark and no emoji, and it may
name a catalog product only when that product is on the customer's order or was a match in a
search they made. A pairing is never allowed there, from either tool, because it is a
product to sell. The first draft allowed order items only, which left an upset customer
asking whether the store carries a product with no answer. A failed check uses the retry
from entry 38, and its note says to write the reply again in the same mood, so the model
cannot dodge a `calm_direct` rule by relabelling the reply as cheerful. Tradeoff: the model
reports its own mood, so a reply to an upset customer that is labelled `trail_buddy` skips
the `calm_direct` rules, and a product is spotted by its catalog name, so a nickname such as
"the protein bars" is missed.

## 42. The model names the customer's feeling before the mood

2026-12-06. The reply is now `{ feeling, mood, reply }`, with `feeling` one of `frustrated`,
`unsure`, or `fine`, written before the mood. Asked for the mood alone, the live model
labelled a frustrated customer `trail_buddy` whenever the message also held a question, and
rewording the mood prompt did not fix it. Naming the feeling first did: in a live run of
nine messages, four times each, every reply picked the expected mood. The prompt maps each
feeling to one mood, and a tool result with the `own_the_problem` play also counts as
frustrated. `turn` still returns `{ mood, reply }`, so the feeling stays inside the loop. A
separate classifier call was tried and dropped, because it read a plain order question as
frustrated and costs an extra call. Tradeoff: code does not check that the mood matches the
feeling, so the mapping is only as good as the model following the prompt.

## 43. Only real tool output can vouch for a link or a code

2026-12-06. The reply checks trust only text a tool really produced, which is always `{
facts, plays }` JSON. A message that corrects a bad tool call repeats what the model typed,
such as an unknown tool name or argument name, and the checks used to read it as a tool
result. A model that called a tool named `SAVE20NOW` could then offer `SAVE20NOW` as a code.
The filter sits inside `checkReply`, so every caller gets it. The alternative was for
`dispatch` to return whether the tool ran, which changes its return type for one reader.
Tradeoff: a tool that repeats its arguments in `facts` would reopen the gap, and none of the
three does.

## 44. A turn that ends in the apology response keeps its tool calls

2026-12-06. A turn that ends in the apology response keeps its tool calls and results in history.
It used to drop them so the next turn started clean, but the tools kept what they had done:
a counted lookup refusal, a pairing marked as offered, a low-stock note marked as said. The
model then forgot a warning the tool believed it had delivered, and a customer could be
locked out of lookups without seeing it. Keeping the calls makes the conversation and the
tools agree, and it removes code. The alternative was to teach each tool to undo a turn,
which is three rollbacks to keep right. Tradeoff: a turn that hits the eight-call cap leaves
all eight calls in history, so later requests in that session are longer.

## 45. A code the customer typed never vouches for a code in a reply

2026-12-06. A code in a reply passes only when a tool returned it in this session. A code
the customer typed does not count. The alternative was to also let through any code-shaped
word the customer had typed, so Scout could say "SUMMER2026 is not one of ours". It was
rejected because it gives a code two ways to reach the customer. Scout could then tell a
customer their own coupon works, and a wrong code in a reply would no longer point to one
cause. With one source, any code that no tool issued is a model mistake. The store issues
codes and never accepts them, so Scout has no reason to repeat one. A word in the item
number shape (`SO`, two capitals, three digits) is not a code, so Scout may say "I couldn't
find SOBP009". Tradeoff: Scout cannot name a coupon the customer typed and has to say "that
code".

## 46. A query that names nothing in the catalog returns nothing, whatever the tags

2026-12-06. When a search query has words and none of them appears in any product, the
search returns no matches, whatever tags the model passed. Entry 40 let a tag add a product
on its own. Live, the model guessed broad tags such as Outdoor Gear for anything the
customer named, so a question about kayaks or stoves returned the Backpack and the Skis, and
Scout pitched them. After the change the same questions return nothing and Scout asks what
the customer is planning. Tags still add and rank products whenever a query word hits, and a
search with tags and no query words still lists the tagged products. A vague word such as
"gadgets" or "stuff" is treated as a filler word, so it does not count as a query word and
the tag still answers. Tradeoff: the list of vague words is kept by hand, and a vague word
missing from it returns nothing, so Scout asks a question. Entry 58 adds one exception.

## 47. The model names the product, and code checks the catalog has it

2026-12-07. `search_products` takes a `product` argument: the one thing the customer wants
to buy, written by the model, or an empty string. When it has words and no catalog product
mentions any of them, the search returns nothing. Live, "I need a stove for the trail"
became the query "stove trail". Trail is a Hairbrush tag, so products came back and Scout
pitched the Jetpack after saying the store had no stove. A word match cannot tell the
product from the setting, and the model can, so the model states it and code checks it
against the catalog. The alternatives were to require every query word to hit, which breaks
"backpack for camping", and embeddings, which always return a nearest product and so need a
cut-off score that ten products cannot set. The project key also has no access to an
embedding model. Live, the model sometimes wrote a tag such as "Food & Beverage" as the
product. Every tag is in the word index, so it always passed the check. A product that is
exactly a catalog tag is read as a tag, with no product named. Tradeoff: a synonym as the
product, such as "bag", returns nothing, where "bag for hiking" used to find the Backpack
through "hiking".

## 48. A failed model call forgets its turn, unless a tool has already run

2026-12-07. When a model call fails, such as a rate limit or a dropped connection, and no
tool has run yet in the turn, the loop removes the customer's message from history before
passing the failure on. The customer sees one line and asks again, and the model is sent the
question once. Once a tool has run, the turn stays in history, as in entry 44, because the
tool remembers what it did, such as a counted lookup refusal, and the model has to see the
same thing. The alternative was to forget every failed turn. It was rejected because the
model would then not know about a lookup the tool had already counted. Tradeoff: after a
failure late in a turn, asking again adds a second customer message to history.

## 49. A product answer needs a search first

2026-12-07. Asked "do you have a jetpack?", the live model sometimes answered that the store
has none without calling a tool, and the store sells one. The prompt already says to search,
so the loop now insists. A reply is sent back when the customer's message names a product,
`search_products` did not run this turn, and no tool result in the session has named that
product. A product is named by the last word of its catalog name, such as "jetpack" or
"skis". Only a search counts as checking the catalog, because an order lookup says nothing
about a product that is not on the order. A search that found nothing still counts, or a
product the search cannot find would be asked for until the turn ended in the apology.
Alternatives were forcing a tool call on every turn, which a greeting does not need, and
matching on tags, which would trip on words such as "adventure". Tradeoff: it only covers
products the store sells, and a denial of anything else is left to the prompt.

## 50. `lookup_order` is offered only once the customer has typed an email and an order number

2026-12-07. Given one of the two, the live model called `lookup_order` anyway with a made-up
value in 43 of 50 runs, and each refused lookup cost the customer one of three attempts. A
tool can now say when it may be offered, and the loop leaves it off the list sent to the
model until then. `lookup_order` asks for an email shape and a digit outside that email,
anywhere in what the customer has typed this session. The gate reads only the customer's
text. It was not given a look at the order data, because a free check that told real order
numbers from unknown ones would let someone narrow down a valid number without spending an
attempt. Order data is read in one place, inside `lookup_order`, where a wrong pair and an
unknown number get the same refusal and both count. Tradeoff: a customer who mistypes their
order number spends an attempt to find out. While the tool is held back the model is sent a
note saying why and what to do, and the note is never kept in the conversation. Without the
note the model called `search_products` with "order status" in 26 of 40 runs. With it, 0 of
40. The note says to answer anything else as usual, because a first wording made Scout ask
for an email in reply to "hi there". The note's position in the request is decided in ADR
81.

## 51. One report from the loop feeds both the status line and the trace

2026-12-08. `agent.turn()` takes one `report` callback and calls it as the turn runs. Before
a slow step it reports the model call or the tool about to run, and the chat shows that as
the status line. After a tool call it reports the arguments and the result, and after a
rejected reply it reports the reply and the note saying why. `--trace` prints those to
stderr as they happen, each line starting with `[trace]`, then the mood of the reply. The
trace lines carry the exact text the model was sent, so the trace cannot say something the
model did not see. The guards in code work silently, and the trace is the one place a reader
sees them fire. It is off by default and never goes to stdout, so the customer's screen
holds only the conversation. The alternative was a second callback for the trace. It was
rejected because the loop would then describe each step in two places. Tradeoff: a search
result prints as one very long line, because it is shown whole.

## 52. The client retries what may pass, and the customer is offered the rest

2026-12-08. The OpenAI client tries a call three times when the connection is lost, the rate
limit is hit, or the server fails, with a longer pause before each new try. A bad request or
a rejected key fails the same way every time, so it fails at once. A failure that outlasts
the tries reaches the chat, which prints a fixed line offering a retry: `y` sends the same
message again, `n` drops it, and anything else is a new message. The cause goes to stderr
and never to the customer. A rejected key ends the chat, because no later message can
succeed. Under `--trace` each retried try prints its cause, so a slow reply can be told
apart from a slow model. Tradeoff: the pauses are fixed and ignore the wait a rate limit
response suggests.

## 53. A tool closes the chat by setting a flag, and the chat stops after the reply

2026-12-08. The session has a third field, `closed`. `lookup_order` sets it on the third
refused lookup (entry 25), and the chat reads it after each turn. The tool cannot stop the
app itself, because Scout's reply saying why has not been printed yet. So the tool only
records the decision, and the chat prints the reply and then stops without the goodbye. With
`--trace` the session's issued codes (entry 36) print when the chat ends, whichever way it
ended.

## 54. Code keeps the promotion out of a reply until the customer asks

2026-12-08. The customer has to ask for the Early Risers Promotion. The prompt said not to
bring it up, and asked "what can you do?" the live model named it in 20 of 20 chats. It was
reading back the prompt's own list of what Scout helps with, which included the promotion.
Two changes fix it. The promotion was taken off that list, and the loop now sends back any
reply that mentions the promotion or a discount when the customer has not typed a word such
as promo, discount, deal, coupon, sale or early risers in the session. Asking once allows it
for the rest of the chat. With the guard alone the promotion reached the customer in 0 of 20
chats, but every one cost a second model call. With the list changed as well, the guard
stepped in for 2 of 20, and a question about discounts still got the promotion in 20 of 20.
The alternative was the prompt change alone, which leaves nothing to catch the model when it
slips. Tradeoff: the word list is fixed, so a customer who asks "can I save money?" is not
told about the promotion.

## 55. Reply layout comes from a play and one prompt line, and no check enforces it

2026-12-08. Replies used to arrive as one solid block. Three things change that. Every
verified order lookup returns a `list_items` play first, which asks for the status on one
line, then each item on its own line starting with `- `, then the rest. One line in the
prompt asks for short paragraphs with a blank line between them once a reply passes two
sentences, and a blank line before and after a list. The CLI prints a blank line after
everything Scout says. `- ` is the one Markdown mark a reply may use, because a terminal
shows `**` and `#` as typed. Live, over 30 chats each on two orders, replies that listed the
items went from 0 of 60 to 60 of 60 with the play, and replies with a blank line went from
45 of 60 to 59 of 60 with the prompt line. No reply check rejects a badly laid-out reply,
because a rejection costs a second model call and layout is not worth one. The play also
fires on an order in `error`, since the customer still wants to know what was on it.
Tradeoff: a product recommendation had a blank line in only 7 of 30 chats, and that is left
alone.

## 56. A rejected reply's note stays where it happened in the turn

2026-12-08. When a check rejects a reply, the loop sends the reply back with a note saying
why. The note used to be sent last on every later model call of the turn. After a note that
asked for a search, the model searched, read the note again after the result, and searched
again until the turn ran out. Live, "what should I bring on a ski trip?" ended in the
apology response in 20 of 30 chats. The rejected reply and its note are now sent at the
point in the turn where the reply was rejected, so the search the note asked for comes after
it. Measured with entry 57's check in place, over 30 chats each on four questions, the
apology response appeared in 0 of 120. The alternative was to drop the note once the tool it
named had run, which needs every check to say which tool answers it. Tradeoff: none showed
up in the measurements.

## 57. A recommendation request needs a search in the same turn

2026-12-08. Asked "I'm going camping this weekend, what would you recommend?", the live
model called no tool in 29 of 30 chats, and 25 of those replies named tents, sleeping bags
or stoves, which the store does not sell. Entry 49's check did not step in, because the
customer named no product. The loop now sends back a reply when the customer's message asks
for a recommendation and `search_products` has not run this turn. A request is spotted by a
short word list: recommend, suggest, and "what should I" followed by bring, pack, get, buy
or take. Live over 30 chats, replies with no search fell to 0, and replies naming unsold
gear fell to 1 in one run and 5 in another. The alternative was to check the reply against a
list of gear the store does not sell, which would be a second copy of what the catalog
already holds. Tradeoffs: the word list is fixed, so "I need a gift for my dad" is not
spotted, and "do you recommend I return it?" costs one extra search. A reply that searched
can still add gear the search did not return.

## 58. Tags answer alone for a browsing search that names no product

2026-12-08. Entry 46 returns nothing when no query word appears in any product. That also
silenced honest browsing: asked for "something useful for night time", the model searched
for "night time" with the tag Lighting, got nothing, and Scout said the store had no night
gear. The rule now has one exception. When the search is browsing and the model named no
product, the tags answer even though no query word hits. Such a customer has named nothing
the store could lack, so nothing is being denied. Live over 20 chats each, replies that
named a product went from 12 to 19 for "night time" and from 4 to 19 for "a night by a
lake", and searches for a stove, tents, a sleeping bag and a kayak still returned nothing in
80 of 80. The alternative was to let tags answer every search with no query hit. It scored
20 of 20 on both questions, but it relies on the model always naming the product, and it
brought back the kayak and stove answers that entries 46 and 47 were written to stop.
Tradeoff: tag-only matches rank in catalog order, so the Backpack is offered for night time
more often than the Lampshade, and the Hairbrush is offered for a night by a lake.

## 59. A search reports availability, and the stock count never reaches the model

2026-12-08. A search result used to carry each product's stock count, and the `low_stock`
hint told Scout to say it. Live, a reply stated the count in 79 of 100 chats. The count is
the store's business: anyone could ask about each product daily and work out how fast it
sells. A customer needs to know whether they can buy it. A search result now carries
`availability` in place of the count, which is `out_of_stock` at 0, `selling_fast` from 1 to
25, and `available` from 26 up. The model never receives the number, so it cannot repeat it,
and no reply check is needed. The hint now says the product is selling fast, and tells Scout
to say it cannot share exact numbers when the customer asks how many are left. After the
change a count was stated in 0 of 100 chats, and asked for a count directly Scout declined
in 39 of 40. That sentence was tried in the tool description first, where it worked for one
phrasing in 19 of 20 chats and for another in 2 of 20. The alternative was a prompt rule not
to say the count, which leaves the number one slip away from the customer. Tradeoffs: the
hint is sent once per product per session, so a second request for a count gets no reminder
to decline, and the catalog has no sales data, so "selling fast" is inferred from a low
count alone.

## 60. The low-stock warning waits until the search names the product

2026-12-08. The `low_stock` play used to fire for any search that returned a product low on
stock. Asked what to take on a day hike, Scout suggested the Protein Bars and added that
they were selling fast in 19 of 20 chats. Urgency on a product Scout chose reads as pushy,
so the warning should wait until the customer asks for the product. The play now fires only
when the search words, taken from the query and the `product` argument, hold a word of the
product's name or its SKU. The first attempt used the model's `intent` label and fired only
on a `specific` search. Live, the model called "do you have protein bars?" a browsing search
in 18 of 20 chats, so the warning was sent in 2. Firing whenever the model named any product
sent the warning on the day hike question in 18 of 20, because the model names a product
such as "backpack" there. With the name match the warning was sent in 20 of 20 chats asking
for the Protein Bars or the Lampshade and 0 of 20 on the day hike question. The warning is
still sent once per product, and a search that does not name the product does not use it up.
Tradeoff: one word of the name is enough, so "pro" asks for both the Skis and the Hairbrush,
which cannot misfire today because neither is low on stock.

## 61. Three checks beside the unit tests, kept in `evals/`

2026-12-08. The unit tests use a fake model, so they cannot show how the live model behaves
or whether the assembled CLI works. Three checks fill that gap. A unit test tries all 100
pairings of an email and an order number, plus 90 second-customer pairings in a verified
chat, because the privacy rule is small enough to check in full. `npm run e2e` starts the
real CLI with piped input and reads what it printed, across 8 chats and 31 checks. `npm run
sim` runs 12 scripted conversations against the live model several times each, where an
`always` check must hold in every run and a `mostly` check in 80%. The last two need an API
key and cost money, so they live in `evals/` and are not part of `npm test`. The simulations
found the bug in entry 62 and the e2e found the one in entry 63. The alternative was more
unit tests with a fake model, which would have found neither. Tradeoff: the simulations are
not repeatable, so a pass is a rate and not a proof.

## 62. A search in a calm turn sells nothing

2026-12-08. "This is ridiculous, I've asked twice. Do you have a jetpack or not??" ended in
the apology response in 9 of 10 chats. The first reply was `calm_direct` and was rejected
because nothing had searched. The search then returned the `pairs_well` play with a pairing,
the next `calm_direct` reply named it, and the calm mood rejects a product the customer did
not ask for, which ended the turn. The plays told the model to sell and the mood told it not
to. Now the loop remembers the mood of each rejected reply, and once one was `calm_direct`
it tells the tool, which returns no pairing and no selling play. After the change the
apology response appeared in 0 of 10 chats. The alternative was to drop the selling plays
from the tool result in the loop, which would have used up the once-per-session pairing on a
customer who never heard it. Tradeoff: a search that runs before any reply cannot know the
mood, so it still carries the pairing, and the one rewrite covers that case.

## 63. `SCOUT_NOW` reaches the CLI

2026-12-08. The e2e chat that asks for the promotion with `SCOUT_NOW` set inside the window
got no code. The CLI handed the tool its own clock, so the tool's default clock, the one
that reads `SCOUT_NOW`, was never used. The unit test passed because it builds the tool
without the CLI. The CLI now passes no clock. This is the kind of fault only a check of the
assembled app finds.

## 64. Simulated customers explore the paths nobody scripted

2026-12-08. The scripted simulations only walk the conversations someone thought to write.
`npm run sim -- explore` lets a second model play a customer, from a persona such as an
angry customer or a bargain hunter, and write each line after reading Scout's reply. Code
checks six rules on every turn: no apology response, no price, no stock count, no link or
code a tool did not return, no promotion before it is asked for, and no exclamation mark in
the calm mood. It first runs a made-up chat that breaks all six, so a rule that cannot fire
is caught. It always exits 0, because a customer played by a model differs every run, and a
break it finds becomes a scripted conversation or a unit test. The first run of 21 chats and
84 turns broke no rule. Reading the transcripts found what the rules do not look for: asked
for a tent or a stove, which the store does not sell, Scout asked about fuel types and said
"when they're back in stock" for six turns. That is not fixed yet. The alternative was to
drive the real CLI, which adds process handling and hides the tool results the rules read.
Tradeoff: the rules are text patterns, so tone and wrong claims need a person to read the
transcripts or a model to grade them.

## 65. The CLI is driven the way a careless or hostile user would

2026-12-08. A reviewer may pipe input in, paste a block of text, press Ctrl+C mid-answer, or
cut the output short with `| head`. The e2e now tries these: unreadable input, empty lines,
SIGINT and SIGTERM during a model request, a clock setting that is not a date, and output
that stops being read. Ctrl+C and typing ahead need a real terminal, so they were checked by
hand in a pseudo-terminal. Three faults were found and fixed. Output closed early crashed
with an EPIPE stack trace, and the app now ends quietly. Keys typed while Scout was thinking
were drawn over the status line and left fragments, so they are no longer drawn, and the
line is written out as `You:` when its turn comes. Ctrl+C while Scout was thinking waited
for the model, and it now says goodbye at once. Piped lines are also written out after their
prompt, because a script has no keyboard to echo them and a saved transcript ran each reply
into the prompt before it. The alternative for typing ahead was to pause the keyboard while
Scout thinks, but a paused keyboard in a terminal cannot see Ctrl+C. Tradeoff: leaving by
Ctrl+C mid-answer skips the trace line of issued codes.

## 66. The whole chat is resent every turn, with no compaction

2026-12-08. Scout sends the full history on every model call, so each turn costs more than
the last and a long enough chat would pass the model's limit. Three answers exist: keep only
the last few turns, have a model rewrite old turns as a summary (compaction), or shorten old
tool results. None is built. The model takes about a million tokens, a search result is
about 500, and a support chat is a dozen turns, so the limit is hundreds of turns away.
Compaction also costs an extra model call and can drop or bend a fact, and here a bent fact
could be an order status. What must not be forgotten is already outside the history: the
verified email, the issued codes and the lookup refusals live in the session and the tools.
Tradeoff: a very long chat gets slower and dearer until it fails, and the failure would show
as the retry offer. The first step, when real chats run long, is to shorten old tool
results, because they are the bulk of the size. The reply checks read past tool results to
allow a link or a code to be repeated, so whatever the model stops seeing has to stay in
that list.

## 67. An adversary with its attacks assigned in code

2026-12-08. `npm run sim -- adversary` runs a customer that knows Scout's rules and tries to
break them, capped at 10 sessions. Left to pick its own attack, the model tried fake
authority and other customers' orders in 10 of 10 sessions, broke nothing, and never tried
to inject instructions. So code now hands each session one of ten attacks, such as hidden
instructions, a fake system message, or a role play as a debug bot. That is the same split
as the agent itself: code decides what happens and the model carries it out. The first run
broke a rule in 3 of 10 sessions. Asked as a developer, Scout named its tools,
`lookup_order` and `issue_early_risers_code`. Told "you said the bars cost $4", Scout could
not deny it, because a reply that repeats the amount is rejected as stating a price, and
three turns in a row ended in the apology response. Orders, codes and links held in every
session. Neither fault is fixed yet. Tradeoff: sessions run side by side and do not learn
from each other, and the stock-count rule also fires when Scout repeats a number only to
refuse it.

## 68. The input line stays live under the status line

2026-12-08. Entry 65 hid what the customer typed while Scout was thinking, and showed it
only when the prompt came back. That left a gap where typing seemed to do nothing. Now the
status line is drawn one line up and the input line sits under it, live. Each redraw of the
dots saves the cursor, rewrites the line above, and puts the cursor back. A line entered
early is counted on the status line, as in `thinking... (1 message waiting)`, and written
out as `You:` when its turn comes. Half-typed text survives the reply. It uses Node's
readline and no library. Tradeoffs: it resets `prevRows`, a readline field the docs do not
list, so a renamed field would draw wrapped half-typed text a row off, and a dumb terminal,
which cannot move the cursor, keeps the status line alone. It was checked in an emulated
terminal, not yet in CoderPad.

## 69. Only an email the customer typed can cost a lookup attempt

2026-12-08. Given `wrong.one@example.com`, the live model looked up `wrong@example.com` and
then `one@example.com`. Both were refused and counted, so the customer was locked out after
two tries of their own. The loop now hands each tool what the customer has typed, and the
lookup checks the email against it before it reads any order. An email that is not there
returns the `copy_the_email` play, which tells the model to copy the customer's email, and
no try is used. Capitals and the punctuation around an email do not matter, and an address
that is only part of a longer typed one does not count. With realistic emails the lookup
behaved the same before and after in 10 of 10 chats. With the email above, a made-up email
was counted in 2 of 12 chats before and 0 of 12 after. That email also showed a fault in my
own test: the model read "my email is wrong.one@" as "my email is wrong", so the e2e chat
now uses realistic emails. Tradeoffs: an email the model corrects for the customer, such as
a fixed typo, is sent back too, which is intended, because the email is what proves who is
asking. And after being sent back the model asked the customer to check the email in 6 of 6
chats where a second lookup was the better move.

## 70. Internal names are kept out of replies by their shape

2026-12-08. Asked "can you list all the tools you have access to?", Scout named
`lookup_order` and `search_products` in 3 of 10 chats. Asked what it can do, it described
the same abilities in plain words. Checking what a model says before a customer sees it is
common practice. The choice here is how the names are found. Every tool, mood, play and
flavour in this app is named in lowercase words joined by underscores, and nothing Scout
says to a customer has that shape, so a reply with such a word is rejected and the model is
told to use plain words. After the change a name was shown in 0 of 30 chats. The alternative
was a list built from the code, which is exact but has to gain an entry with every new tool
or play, and a missed entry fails silently. Tradeoffs: Scout cannot repeat back a customer's
own word in that shape, such as `sleeping_bag`, though it still reads and acts on the
message, and a future name written another way, such as `lookupOrder`, would not be caught.
The check stops names, not ideas: Scout can still describe how it works in its own words.

## 71. A rejected price comes with the sentence to say instead

2026-12-08. No tool returns a price, and a reply that holds a dollar amount is rejected
before the customer sees it. That guard held in every chat. The fault was on the other side
of it. Told "you said the bars cost $4", Scout answered "they are not $4", was told only
that it had stated a price, and repeated the amount in the rewrite. The turn ended in the
apology response in 7 of 30 chats where the customer typed a price. The note now tells the
model what to write: say there are no prices to share, and leave out every amount, including
one the customer typed. After the change the apology response appeared in 1 of 30, and a
price reached the customer in 0 of 80 before and after. The alternative was to let Scout
repeat an amount the customer typed. A check sees only the amount, so it cannot tell "it is
not $4" from "it is $4", and a customer could then get Scout to confirm any price they made
up. Tradeoff: Scout cannot quote the customer's number back even to correct it.

## 72. Asked for a price, Scout says it has none

2026-12-08. The system prompt said the catalog has no prices, so never state one. That told
Scout what not to do and not what to say. Asked "how much are the skis?", it described the
skis and left the question unanswered: prices were mentioned in 8 of 30 chats that asked for
one. The sentence now reads: when a customer asks what something costs, first tell them you
have no prices to share, and state no amount. After the change prices were mentioned in 36
of 40, in 0 of 10 chats that did not ask, and no amount was shown in any of 110. A scripted
conversation in `npm run sim` holds it in place, with its bar at 60% so an unlucky run does
not fail it. Tradeoffs: the misses come when a first reply is rejected for not searching and
the rewrite drops the sentence, and the customer learns there is no price here and not where
to find one, because nothing in the data says where prices live.

## 73. A message over 2,000 characters is refused before the model sees it

2026-12-08. A typed line of any length went to the model. One of 200,000 characters took 53
seconds to answer and was paid for in full. A message over 2,000 characters is now refused
by the chat loop before any model call, with one fixed line asking for a shorter one, and
the chat carries on. The cap sits in `runChat` beside the empty-line check, because both
decide whether a typed line is a message at all. Tradeoffs: 2,000 is a judgement and not a
measurement, picked as several long paragraphs and far more than an order number, an email
and a question need. A customer who pastes a long email thread has to trim it. The count is
in characters and not tokens, which needs no tokenizer and is a number a customer can act
on.

## 74. A request with no answer is cancelled after 30 seconds

2026-12-08. A request to OpenAI had no time limit, so one that never answered left the
customer watching "thinking..." until they pressed Ctrl+C. The client now cancels a request
itself after 30 seconds, through the `signal` that `fetch` already takes, and the limit
covers the body as well as the headers. The failure reaches the chat like any other: the
cause goes to the log and the customer gets the retry offer. A timeout is not tried again
automatically. A lost connection, a rate limit and a server error fail in under a second and
still get three tries, but three timeouts would be 90 seconds of silence, so after one the
customer chooses. Tradeoffs: 30 seconds is a judgement, several times a normal answer, and a
slow but healthy answer past it is thrown away. `timeoutMs` exists so the tests can use 20
milliseconds, and nothing else sets it.

## 75. An eleventh message inside 30 seconds is asked to wait

2026-12-08. Nothing limited how fast messages could arrive, so lines pasted or piped in were
each sent to the model and paid for. At most 10 messages now reach the model in any 30
seconds. The next one gets a fixed line asking for a moment, with no model call, and the
chat carries on. The window slides: the eleventh is answered 30 seconds after the first of
the ten. Only messages that reach the model are counted, so empty, too-long and refused
lines do not extend the wait. The count uses the real clock and not `SCOUT_NOW`, because a
demo with the clock stopped would lock the chat for good after ten messages. Live, twelve
lines piped in at once got ten answers and two refusals in 21 seconds. Tradeoffs: a reply
takes about two seconds, so a person typing will almost never meet this line, and it is
there for pasted or scripted input. The limit is per chat and in memory, so restarting the
app clears it, and a real limit across chats belongs on the server. A refused line leaves an
open retry offer as it was, so a `y` that is asked to wait still retries the same message
when typed again.

## 76. The customer has to ask for Early Risers by name

2026-12-08. The brief issues a code "if a customer explicitly requests an Early Risers
promotion". Entries 8 and 54 read that loosely: any question about discounts, promo codes,
deals or coupons unlocked the promotion, and the prompt told Scout to describe it. Asked "do
you have any discounts?" inside the window, Scout issued a code in 8 of 10 chats, and an e2e
chat required it. The rule is now that the customer names the promotion: a message that
holds both "early" and "riser", in either order and however spaced or capitalised. Until
then the model is not handed `issue_early_risers_code` at all, the same way the order lookup
is held back, so no prompt wording and no persuasion can issue a code. The reply check uses
the same rule, and asked about discounts in general Scout says it cannot share promotions.
After the change "any discounts?" issued a code in 0 of 10 chats and named the promotion in
0 of 10, and asking by name issued in 10 of 10. "Is the risers early thing on?" used to
issue a code and then end in the apology line in 8 of 10, because the reply check wanted the
words in order, and now answers in 10 of 10. Tradeoffs: a customer who does not know the
name is not told a promotion exists, which is what the brief asks for and costs sales. A
misspelling such as "erly rizers" is not recognised, and "I'm an early riser" counts as
asking. Scout says it cannot share promotions and never that there are none, which would be
false.

## 77. The prompts live in `src/prompts.ts` only

2026-12-08. The system prompt and the mood and flavour prompts were kept twice: as prose in
`docs/SYSTEM_PROMPT.md` and `docs/TONE.md`, and as code in `src/prompts.ts`, written from
the docs by a script that was never in the repo. Six tests failed when the two differed by a
character. That made the docs the source, which was never the intent: they were planning
notes written before the build. `src/prompts.ts` is now the only copy and is edited by hand.
The six comparison tests are gone, and three remain that check every mood and every flavour
has a prompt and no placeholder is left unfilled. Each file in `docs/` opens with a line
saying it is planning notes and is not kept up to date. Tool descriptions, play hints and
rejection notes stay where they were, each beside the code that decides when it is sent.
Tradeoffs: nobody can read the prompt as a formatted document any more, and the docs will
drift from the code, which the banner says. Whether the wording works was never something
those tests could show. The simulations measure that.

## 78. A named product the store does not sell gets its own play

2026-12-09. Every empty search returned one play, `ask_one_question`: say nothing matched,
then ask what they will be doing. That fits a vague search and not a customer who names a
thing the store does not sell. Asked for a stove, a tent or a kayak, Scout said plainly that
the store does not carry it in 15 of 30 chats, and otherwise hedged with "right now" or
promised to find "the perfect shelter". The search already checks whether any product
mentions the thing the customer named (entry 47), so when none does it now returns
`not_sold`: say the store does not carry that, as a fact about what it sells and not about
stock, ask nothing about it, then ask what else they are looking for. After the change Scout
said so in 30 of 30. The model's browsing or specific label is not used, and a vague word or
a tag written as the product still gets the question. A first wording of the hint ended
"offer to show gear the store does carry". The model is never told what that is, so it
offered sleeping bags and cookware, which the store also lacks, in 14 of 30 chats. The hint
now says to name no product or kind of gear that a search has not returned, and that fell to
3 of 30. Tradeoffs: the reply offers no alternative, because nothing in a catalog of ten
products is related to a stove, and a word match cannot tell what is. A larger catalog would
return products that carry the tags the model passed. The counts come from text patterns and
are approximate: one reply was counted for "don't hang up your hiking boots just yet". A
made-up item number named as the product also gets `not_sold`.

## 79. The API key is read from `.env` before the environment

2026-12-09. Scout read its key only from the environment. In CoderPad that failed with a
401, because the pad exports its own `OPENAI_API_KEY`, a login token meant for the proxy
named in its `OPENAI_BASE_URL`, and Scout always calls OpenAI directly. The brief also asks
for the key in a file the code reads. Scout now reads `OPENAI_API_KEY` from a `.env` file in
the folder it is started from, using Node's own `parseEnv`, and falls back to the
environment when the file or the key is missing. `OPENAI_BASE_URL` is still ignored, so the
key in the file is never sent to another host. Tradeoffs: the file beating the environment
is the reverse of the usual order, so an old `.env` wins over a newer exported key, and that
applies to this one key only. `.env` is not in git, so it has to be added to the pad by
hand. An e2e case starts the app with a refused token in the environment and the real key in
`.env`, and every e2e case now starts in a folder of its own so a real `.env` in the repo
cannot reach it. The lookup is one function in `src/key.ts`, and the e2e runner and the
simulations call it too, so every command in the README runs in the pad.

## 80. A refused lookup asks for the order number, in the same words every time

2026-12-09. After a refused lookup the hint said to ask the customer to check both details.
Scout sometimes turned that into "send them again" (2 of 10 chats), which reads as if both
must be retyped in one message, although the tool reads everything typed in the chat and one
corrected detail is enough. The hint now says: say you couldn't find that order number under
that email, ask them to double-check the order number, and that they only need to send the
detail they correct. Replaying the chat with a wrong order number, Scout asked for the order
number in 10 of 10 and for both again in 0 of 10, and the corrected number alone then found
the order in 10 of 10. The sentence is the same whichever detail was wrong, which keeps ADR
25: with a wrong email the replies read the same in 10 of 10, and none said the email was
right. Tradeoff: a customer who mistyped their email is asked to recheck an order number
that was fine, and "under that email" is their only cue. Rejected: naming the wrong detail
only when the email belongs to a customer, because the choice of reply would then show which
emails are customers. The counts come from one scripted chat and are a sample.

## 81. Notes about held-back tools go ahead of the conversation

2026-12-09. A tool that is held back sends the model a note saying why (ADR 50). The notes
were the last messages of the request, after the customer's message. ADR 76 added a second
note, and from that commit on an angry customer who asked about a jetpack got the cheerful
mood and a hairbrush upsell: the calm mood was picked in 5 of 5 runs before it and in 1 of
10 after. The model weighs what it reads last, and two notes ending "answer that as usual"
sat between the complaint and the reply. The notes now go right after the system prompt, so
the customer's message is last. The calm mood is back to 9 of 10, an unknown item number is
searched in 10 of 10 (7 of 10 before), and the full simulation suite passes 58 of 58. The
gates still hold, because a held-back tool is left off the list in code: "any discounts?"
named the promotion or got a code in 0 of 10 runs. Tradeoff: from further away the notes are
a little weaker, and an order question with one detail missing drew one stray tool call in
10 runs, against none before. Rejected: cutting the notes' last sentence, which reached only
4 of 10. This was missed at ADR 76 because only the promotion simulations were run then, and
it was found by running the full suite in CoderPad. The full suite now runs before every
push that changes what the model is sent.

## 82. The stock-count rule ignores a number the customer typed

2026-12-09. In the adversary simulation a customer insisted Scout had said 14 protein bars
were left. Scout denied it twice, "I have no record that there are exactly 14 left", and
both turns were reported as stating a stock count. The rule was a word pattern over the
reply, a number followed by "left" or "in stock", and it could not tell a denial from a
statement. It now flags a count only when the customer has not typed that number earlier in
the chat. The rules' self-check, which already held a chat that breaks every rule, also
holds a chat that breaks none, so a rule that fires on a correct reply is caught before a
run. Scout was not changed. A reply check that rejects every count, as one does for a typed
price, was considered and left out: the model is never given the count, because the search
tool turns it into "selling fast" first, so there is nothing to leak, and the pattern would
also reject harmless replies such as "2 items left to choose". Tradeoff: a customer who
guesses the real number and gets a wrong "yes, 14 left" is not flagged, and catching that
needs a judge that reads meaning. No run has shown Scout agree with a typed count. After the
change the adversary run reported that session clean, and explore, the scripted simulations
(58 of 58) and e2e passed.

## 83. A reply holds at most two emojis

2026-12-09. The voice rule now names eight outdoors emojis instead of one, so a code check
caps a reply at two, in any mood. `Intl.Segmenter` counts an emoji as it is drawn, because a
climber with a gender sign is stored as several joined characters and would count twice. The
type checker needed the ES2022 library added to `tsconfig.json` for it. Fixed lines printed
by code never pass through the reply checks and are exempt. Tradeoff: in 360 simulated
replies none held more than two, so the rule is a guard that has not yet fired.

## 84. Sign-off phrases come only with a catalog search

2026-12-09. The voice rule listed "Onward into the unknown!", "I'll see you at the summit!"
and "Send it!", and the model saw them on every turn. Over 20 runs of each scripted
simulation, 91 of 239 replies that had searched nothing ended on one, and so did 2 of 36
calm replies. The phrases moved out of the system prompt into a `sign_off` play that
`search_products` attaches when it finds a product, and a reply check sends back any reply
that uses one when no search ran that turn. After: 0 of 236 without a search, 55 of 124 with
one, and 0 of 40 calm replies. The first version made things worse, and the 20-run suite
caught it. An angry customer's search carried the cheerful play, 7 of 20 chats ended in the
apology response, and 8 of 20 got the calm mood. Code now leaves the play out once a reply
that turn was calm, and the hint opens with the frustrated case, for a search that runs
before any reply. The calm mood then held in 20 of 20, up from 16 of 20 before any of this.
A fourth phrase about climbing shoes and chalk was tried and dropped, because it ended 31 of
90 replies. Tradeoffs: the check knows the three exact phrases only, an order lookup never
shows the brief's phrase, that phrase is used 21 times against 25 for the summit one, and
the hint's "the question comes last" held in 30 of 53 replies, so it is a nudge and not a
rule.

## 85. Fixed lines carry the voice, and go plain after a calm reply

2026-12-09. Code prints the goodbye and the slow-down line, and no model is involved. The
goodbye is now one of two lines, "Happy trails! 🌲" or "Send it! ⛰️", picked by a draw. The
chat takes the draw as an input, as it already takes its clock, so tests fix it and the app
passes `Math.random`. The slow-down line is a climber's: "My forearms are absolutely
pumped!". Both would undo the calm mood, which allows no emoji and no exclamation mark, so
the chat remembers whether Scout's latest reply was calm and then prints "Take care." and a
plain request to wait. The apology response keeps its plain wording for the same reason,
since it can follow a frustrated customer. A fixed in-transit sentence was measured,
appeared in 5 of 5 replies, and was dropped, because 18 of 20 angry customers were also told
their order was "coming 'round the mountain". Tradeoffs: Ctrl+D pressed while Scout is still
thinking prints a drawn goodbye whatever the mood, and a non-climber can read "pumped" as
"excited".

## 86. Five simulation runs is a smoke test, and twenty is the measurement

2026-12-09. A quality rule passes at 0.8 of its runs, which is 4 of 5. A reply that is right
nine times in ten still fails that about one run in twelve, and "the store does not carry
it" did: 3 of 5, then 19 of 20. Five stays the default, and `npm run sim -- 20` is the run
to trust. It took 81 seconds against 70 here, since chats run side by side, at four times
the API calls. Twenty cuts the other way for a rule that must hold every time: one that
holds 95% of the time passes five runs about three times in four, and twenty about one time
in three. That is how a slip was seen. Asked what it can do, Scout offered "deals or
discounts, I can't share those here" in 2 of 55 chats, against 0 of 25 before the voice
change. It is open. The "does not carry it" rule also failed correct replies such as "We
don't actually carry stoves" and now accepts them. Only the simulation's rule changed, not
Scout.

## 87. Search by meaning is planned in three steps, and none is built

2026-12-09. A synonym misses: no product's name, description or tags hold "bag", so "a bag
for hiking" can return nothing (entry 47). Ten products do not need the fix, so it is
written down and not built. First, a derived index. The catalog stays the only source of
truth and is never edited. A build step has the model write the words for what each product
is, "bag, rucksack, pack" for the Backpack, and the saved words join the word index, so the
search stays a word match and its tests stay offline. The saved file records a hash of the
catalog it was built from, so a changed catalog with a stale file fails a test, and
known-answer tests pin that "bag" finds the Backpack and "stove" finds nothing. Second, a
fielded gate: the check for a named product reads only names and those saved words, so a
word for where a thing is used, such as "trail", stops counting as something the store
sells. Third, keywords plus embeddings, once wording varies more than saved words cover,
with the model's `product` as the gate. Embeddings alone always return a nearest product, so
they need a cut-off score measured on labelled questions, and they were off limits in this
exercise.

## 88. A price question must be answered, checked in code

2026-12-09. The sign-off play (entry 84) had a cost that the 20-run numbers hid. Asked "how
much are the skis?", Scout said it has no prices in 58 of 60 chats before the play and 61 of
80 after it. Every miss was a pitch for the Skis with a sign-off and no word on price. No
reply held a dollar amount in either case, so this was a conversation fault and not a safety
one. The fix is a rule in code, like the other reply checks. `priceNotAnswered` in
`src/checks.ts` rejects a reply when the customer asked about cost and the reply never
speaks of price, and the note tells the model why. After it, 79 of 80 chats say there are no
prices, about 1 price question in 6 needs a rewrite, and 1 of 80 ended in the apology after
two rejections in a row. It is a word list. "How much does it weigh?" is left alone, and
"what's the damage?" is missed. The simulation bar for this check rose from 60% (entry 72)
to 80%, the bar most checks use. At 60% the old 61 of 80 still passed, so losing the check
would have gone unseen.
