---
name: logo-studio
description: Source licensed SVG icons, design original brand marks, and compare wordmarks, app icons or logo lockups. Test legibility, audience preference, and optional brand imagery or motion built around an approved mark.
---

# Logo Studio

Match the scope. For an existing identity, preserve its recognizable features and include the current version as a control. For a critique, stop at evidence and recommendations. For a new identity, work through the following decisions.

## Set a brief

Read the product, current assets and audience cues. Capture the exact spelling, intended feeling, one concrete product behavior, smallest placement, primary background and constraints. Express the goal in one sentence a reviewer can test. State consequential assumptions. Resolve missing essentials before final lettering.

## Choose how to explore

If typography comes first, show a real header, a phone screen and a desktop screen with the existing mark before starting symbols. Keep the logo unchanged until the user chooses a direction. A request to review before selection ends the round at the proof.

For library searches, use the [sourcing prompt](references/prompts.md#library-search). Show unmodified candidates with stable codes. Include the exact collection ID, original author, source and license for each. Check the original repository for usage restrictions, required notices and attribution. Exclude brand marks and unclear grants. A reusable icon is available to other teams. A small edit cannot guarantee exclusive rights.

For a user-approved adaptation, keep the original visible and try a small number of single-variable changes. Preserve required notices and attribution, and document the changes where required.

## Explore different ideas

Use [studio prompts](references/prompts.md) for concept generation, critique, imagery or motion. When exploring broadly, try three distinct silhouettes in one ink. Vary the underlying idea, construction and negative space. A recolor counts as a variant.

Use available, authorized image tools for sketches or draw directly in SVG. When comparing multiple tools or design agents, give each the same brief, constraints and effort budget. Keep their drafts separate until review. Record provenance privately with each option. Respect the user's tool and cost limits. No account, paid service or specific provider is required.

## Run a visual arena

Inspect rendered work. Hide source names, equalize apparent size and hold the type and color constant while comparing symbols. Include both isolated art and a realistic placement. For wordmarks, compare at equal cap height and actual reading size. Inspect each at 100% zoom.

An optional offline board uses only Python 3 and trusted, self-contained SVG or PNG marks. From the skill directory, run

```sh
python3 scripts/compare.py a.svg b.png --name "Field Notes" -o proof.html
```

Add `--dark a-reverse.svg b-reverse.png` for matched dark-background artwork, `--family "Installed Family"` or `--woff2 type.woff2` for type trials. Use `--weight 620` to test a particular weight. Without reverse files the board repeats the originals, exposing contrast failures. It embeds artwork and any supplied font, so keep it private unless approved for sharing. Keep the terminal key separate. Verify the intended face loaded. The type sample is a spacing trial.

Send actual renders to reviewers who accept images. Label reviews based on descriptions or path data separately. Give independent visual reviewers the same unlabeled board and [review prompt](references/prompts.md#review). Collect scores before discussion. Compare evidence by criterion, including disagreements. With one reviewer, report a single critique. A missing render means an untested candidate. Fix a failing critical use before advancing. Refine the strongest survivors by changing one variable per round.

## Check preference

Where authorized feedback is available, alternate the order of two finalists across actual intended users. Show each briefly without the story. Ask what they saw and felt, then what they remember after a distraction. Show both in context and ask which they would choose and why. Allow neither. Record actual counts, sample size, audience, presentation conditions and reasons. Keep recall, liking and task performance separate. If nobody participated, label the recommendation as design judgment and provide the test ready to run. Never simulate votes or contact people without permission.

## Finish the chosen direction

Redraw the selected geometry as editable vector paths. Check curves, counters, optical centering, spacing and the exact name. Keep live lettering and type provenance in the working file. Use outlines for portable distribution where appropriate. Check exports independently for clipping, padding, transparency and unwanted dependencies. Recheck the real placement, one-color reproduction and reversed artwork. Simplify a dedicated small-size variant if detail closes up.

Deliver the requested formats with a short rationale grounded in visible evidence, any remaining limitations and the next decisive test. For related images or video, use the approved master in composition and follow [the still and motion proof](references/prompts.md#still-and-motion-proof). Preserve the static version.
