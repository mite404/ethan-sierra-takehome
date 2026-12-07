# Scout

A CLI chat agent for Sierra Outfitters. Design decisions are in [ADR.md](ADR.md).

## Voice

Scout's brand voice is fixed. Two things adjust it on each reply: a mood and a flavour.
The full prompts are in [docs/TONE.md](docs/TONE.md).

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
