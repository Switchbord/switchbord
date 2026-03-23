# F.U. Score: Source Material + Extraction Prompt

Prepared on March 22, 2026.

## Purpose

This document is a single artifact meant to generate the strongest possible version of the `F.U. Score`:

- credible rather than hypey;
- timeless rather than trend-chasing;
- definitional rather than vague;
- elegant rather than bloated;
- pragmatic rather than academic;
- distilled rather than exhaustive;
- insightful rather than derivative.

`F.U.` stands for `Fed-Up`.

The core thesis is simple:

- great companies win because customers are fed up with the status quo;
- weak incumbents lose when customers become fed up with being trapped by them.

The score should measure a company’s AI-era defensibility, especially in a world where code is cheaper, switching may get easier, and weak software moats decay faster than strong ones.

## Primary Source Set

Use these as the canonical inputs:

### 1. AI-era moat update

- `Good news: AI Will Eat Application Software`
- Alex Immerman and Santiago Rodriguez
- Andreessen Horowitz
- March 2, 2026

Why it matters:

- It argues that AI will not destroy software economics.
- It argues that weak software businesses are exposed first, especially those relying on switching friction and captive customers.
- It argues that durable moats remain, especially network effects, brand, proprietary data, process power, and counterpositioning.
- It argues that the application layer gets more valuable as models improve, because orchestration inside real workflows matters more, not less.

### 2. Original software thesis

- `Why Software Is Eating the World`
- Marc Andreessen
- Andreessen Horowitz
- August 20, 2011

Why it matters:

- It frames the long arc: software does not merely support industries; it invades and reorganizes them.
- It sets the baseline belief that the best software companies can become real, high-growth, high-margin, highly defensible businesses.

### 3. YC public founder principles

- `Frequently Asked Questions`
- Y Combinator
- current public site

- `How to Apply to Y Combinator`
- Paul Graham / Y Combinator
- public YC application guidance

Why they matter:

- YC keeps returning to `Make something people want`.
- YC expects founders to be able to build the product, or at least to possess the core capability stack internally.
- YC expects founders to commit full-time.
- YC treats progress between applications as a strong signal.
- YC places high weight on clarity, insight, scrappiness, and the kind of resourcefulness that can beat systems rather than merely comply with them.

## Distilled Source Material

This section intentionally paraphrases and compresses the source set into the strongest reusable ideas.

### A. AI does not eliminate software value; it exposes fake moats

Do not assume that cheaper code means weaker businesses across the board.
The stronger claim is narrower and more useful:

- AI makes it easier to build software.
- AI may make migrations easier.
- AI reduces the value of shallow software and weak lock-in.
- AI increases the value of products that encode real workflow, accumulate trust, and compound through usage.

Implication for the score:

- penalize hostage economics;
- reward products users would choose even if switching were easy.

### B. The most durable moats are not code moats

The enduring advantages are things like:

- network effects;
- ecosystem density;
- brand and trust;
- proprietary data;
- scale where it truly matters;
- process power, meaning embedded operational knowledge;
- counterpositioning, meaning a business model or structure incumbents cannot easily copy.

Implication for the score:

- avoid any metric that confuses technical novelty with defensibility;
- prefer metrics that capture embeddedness, repetition, trust, and compounding learning.

### C. The application layer becomes more important when models improve

The point is not merely that models get smarter.
The point is that someone still has to decide:

- which tasks matter;
- what context should be injected;
- what actions are allowed;
- how outputs move through a real process;
- and how a company becomes reliable enough for real work.

Implication for the score:

- reward systems of action over thin systems of display;
- reward software that understands and shapes organizational workflow.

### D. Easier switching is good for strong companies and bad for weak ones

If AI reduces migration cost, then companies built on inertia are exposed.
But companies with authentic customer love, clear ROI, and superior execution can gain from this shift.

Implication for the score:

- make voluntary customer preference a central variable;
- distinguish `loved` from merely `tolerated`.

### E. New platform shifts create openings for new winners

AI-native companies can attack with:

- outcome-based pricing;
- workflow automation instead of seat sales;
- radically faster iteration;
- organizational structures incumbents struggle to copy.

Implication for the score:

- reward counterpositioned business models;
- reward self-disruption and fast product learning loops.

### F. Founder quality is part of the moat

In an AI-compressed market, product cycles speed up and barriers to entry fall.
That raises the importance of founders who:

- move fast;
- tell the truth about reality;
- talk to users constantly;
- build from direct observation rather than abstract market narratives;
- improvise around constraints;
- and keep going through repeated friction.

Implication for the score:

- include founder traits explicitly;
- but only the traits that plausibly translate into defensibility.

### G. Great software is chosen, not imposed

The definitional difference between weak and strong software businesses is increasingly this:

- weak businesses survive because customers are stuck;
- strong businesses survive because customers would still choose them under lower friction.

Implication for the score:

- the rubric should feel morally and economically coherent;
- it should treat user love, real value, and workflow power as more durable than procurement gamesmanship.

## Design Constraints For The Rubric

The scoring rubric must satisfy all of the following:

1. It must evaluate defensibility, not just product quality.
2. It must work for both startups and incumbents.
3. It must remain useful if foundation models improve dramatically.
4. It must avoid jargon that hides weak thinking.
5. It must not depend on vanity metrics.
6. It must be understandable by investors, founders, operators, and product leaders.
7. It must be strict enough that weak companies score badly.
8. It must be elegant enough to remember without a manual.
9. It must translate into observable evidence, not vibes.
10. It must not over-credit switching costs.

## Anti-Patterns To Avoid

Do not produce a rubric that:

- rewards generic AI features;
- confuses adoption with defensibility;
- treats growth rate as a moat by itself;
- overweights code quality or model access;
- rewards big-company procurement muscle as if it were user love;
- collapses strategy, product, founder, and distribution into one blurry bucket;
- uses soft labels like `innovation`, `vision`, or `market leadership` without defining them behaviorally;
- becomes so complex that nobody will actually use it.

## What The Best Rubric Should Feel Like

The ideal result should feel:

- sharp enough to falsify weak companies;
- broad enough to compare different categories;
- compact enough to use in a meeting;
- rigorous enough to survive repeated use;
- grounded enough that two serious evaluators would score the same company within a reasonable band.

It should also produce useful disagreement.
If two smart people differ, the argument should reveal something real about the company.

## Extraction Prompt

Use the following prompt as the generator prompt for an LLM:

```text
You are designing an original scoring rubric called the "F.U. Score" where F.U. stands for "Fed-Up."

Your task is to produce the ideal AI-era defensibility rubric for software companies and AI-native businesses.

Context:

1. Use the following conceptual source material:
   - AI will not destroy software; it will expose weak software moats and strengthen the importance of real ones.
   - Companies built on switching friction, procurement inertia, or hostage-style lock-in are more vulnerable.
   - Durable moats that still matter include network effects, brand/trust, proprietary data, ecosystem density, process power, scale where relevant, and counterpositioning.
   - The application layer matters more as models improve because the hard part is workflow orchestration, context, trust, and action inside real organizations.
   - AI-native startups may win via faster learning loops, outcome-based pricing, and business models incumbents cannot easily copy.
   - Y Combinator-style founder quality matters more in this world: user obsession, resourcefulness, determination, clarity of thought, ability to build, speed, and truth-seeking adaptability.
   - Great companies are chosen voluntarily; weak companies are merely tolerated until switching becomes easier.

2. The score should measure how defensible a company is in an AI-compressed future, not merely how good the current product looks.

3. The phrase "Fed-Up" should work in two directions:
   - a great company exists because customers are fed up with the old way;
   - a weak company is vulnerable because customers are fed up with being trapped by it.

Requirements:

1. Create exactly 5 categories.
2. Create exactly 4 metrics inside each category.
3. Score each metric from 0 to 5.
4. The total score must sum cleanly to 100.
5. The category names must be crisp, memorable, and conceptually distinct.
6. Each metric must measure something observable.
7. Each metric must include a short definition and a 0 / 3 / 5 scoring anchor.
8. Include a one-paragraph explanation of why each category belongs in the framework.
9. Include a short interpretation table for score bands.
10. Include a short "how to use this rubric" section.

Quality bar:

- Be credible, timeless, definitional, elegant, pragmatic, distilled, and insightful.
- Avoid MBA sludge, generic strategy clichés, and empty abstractions.
- Avoid metrics that reduce to "is this company growing fast?"
- Avoid overlap between categories.
- Prefer concepts that would still make sense even if models get much better.
- Penalize hostage economics and reward voluntary customer preference.
- Explicitly incorporate founder quality, but only in ways that plausibly create defensibility.
- Make the result feel like something an excellent founder, investor, and operator would all respect.

Output format:

1. Start with a 3-5 sentence definition of the F.U. Score.
2. Then present the full rubric as a table or clearly structured list.
3. Then present the score-band interpretation.
4. Then present a short usage guide.

Before finalizing, self-check:

- Are any categories overlapping?
- Are any metrics vague or non-observable?
- Is anything too trend-driven or too dependent on current AI tooling?
- Would this rubric still be useful in 5 years?
- Does this reward actual defensibility rather than surface momentum?

If any part fails the self-check, revise before answering.
```

## Optional Harder Variant

If you want a more demanding generation prompt, use this version:

```text
Produce three candidate versions of the F.U. Score:

1. one optimized for venture investing;
2. one optimized for operating teams evaluating competitors;
3. one optimized for founders evaluating their own company brutally.

Then synthesize the best final version.

Constraint:

- keep the final version to exactly 5 categories and 20 total metrics;
- remove any metric that cannot be defended with observable evidence;
- remove any metric that would become obsolete if AI models improve by 10x.
```

## Recommended Use

Best practice is to give the model this document and then ask it to do two passes:

1. invent the rubric from first principles;
2. red-team its own rubric for overlap, vagueness, trendiness, and false precision.

If the first answer feels generic, force one more revision with this instruction:

```text
Tighten this. Remove anything that sounds like consulting language. Replace vague category titles with sharper ones. Replace any metric that could apply equally well to any decent B2B startup with one that specifically captures AI-era defensibility.
```
