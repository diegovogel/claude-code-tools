# House rules

Our adjustments to the rules in `rules/web-interface-guidelines.md`. That file is Vercel's, copied unedited so it can keep being updated from upstream. This file is ours, and it stays short.

Format: under each heading below, an entry is one or more quoted lines (`> `), each an upstream rule line word for word, followed by a paragraph that says why. `scripts/rules.cjs status` fails when a quoted line is no longer in the pinned file, so when upstream rewords a rule its adjustment gets looked at again instead of quietly lapsing.

A project can go further in its own CLAUDE.md: add an adjustment for that project, or lift one of these.

## Dropped

Rules the review never applies.

> - Dates/times: use `Intl.DateTimeFormat` not hardcoded formats
> - Numbers/currency: use `Intl.NumberFormat` not hardcoded formats
> - Hardcoded date/number formats (use `Intl.*`)

Why: these assume a multi-language product that formats in the browser. The apps this is used on are single-language and format dates and numbers on the server, where a plain `->format()` is the simple and correct thing. A multi-language project lifts this in its CLAUDE.md.

## Read this way

Rules that stay, with the reading that applies. The terse upstream wording invites a wrong one.

> - Inputs need `autocomplete` and meaningful `name`
> - `autocomplete="off"` on non-auth fields to avoid password manager triggers

Read as: both are about the browser's autofill. Upstream's long form of the first is "to enable autofill", and of the second, inputs like "Search" that a password manager mistakes for part of a login. So:

- A field for the person's own details (their name, email, address, phone, a payment card, a login) takes a real `autocomplete` value and a `name`. Never `off` there: autofill helps the person. A one-time code takes `one-time-code`.
- `off` is for a field autofill gets wrong, such as a search box.
- A field for someone else's details (a client's email, an invitee's phone) may take `off` too, because the browser would offer the person's own. It does not have to. Either way is fine there, and neither is a finding.
- Any other field (a project name, a budget) has nothing to autofill and needs neither attribute.

> - Large lists (>50 items): virtualize (`virtua`, `content-visibility: auto`)
> - Large arrays `.map()` without virtualization

Read as: don't render an unbounded list. Where the server renders the page, paginating it or loading more on demand satisfies this. Virtualizing is how a client-rendered list gets the same result.
