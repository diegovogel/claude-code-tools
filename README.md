# Claude Code Tools

A collection of tools I've made for working with Claude Code. They define and automate workflows and/or help Claude do things better (more predictably, faster, more thoroughly, etc.).

All tools were born out of a felt need. For example, the commands automate prompts or workflows I was naturally using on a daily basis. All tools have been hardened over time as I encountered edge cases, and continue to be improved with use. All tools were created with web and software development in mind, though they may apply to other contexts.

I built these tools collaboratively with Claude. I designed each one in detail, Claude wrote the files, and together we improved them through real use.

## Installation

Drop selected tools into `~/.claude/`, maintaining the subdirectories in this repo, e.g. `manual-qa.md` would go in `~/.claude/commands/`. You can also copy the entire repo into `~/.claude/`, just make sure to keep any existing files.

Some tools require additional dependencies as noted in their details below.

## Tool List

### Commands
* [start-todoist-task](#command-start-todoist-task): fetches task details, creates a plan, and has Codex review the plan before I see it.
* [manual-qa](#command-manual-qa): creates a comprehensive manual QA procedure and walks through it with me.
* [review-with-codex](#command-review-with-codex): Claude goes through several rounds of review with Codex.
* [land](#command-land): takes an agent environment from finished work to merged: opens the PR, merges it once CI is green, then runs `/environment-wrapup`.
* [environment-wrapup](#command-environment-wrapup): tears down an agent environment whose work is merged.
* [session-wrapup](#command-session-wrapup): finds valuable information in a session and saves it for future reference by Claude.

### Skills
* [agent-environments](#skill-agent-environments): sets up a project-specific system for spinning up isolated parallel agent environments, and defines the quality workflow Claude runs in one before a PR.
* [brainstorm-with-panel](#skill-brainstorm-with-panel): a phased, multi-agent workflow for generating and evaluating creative solutions to hard problems.
* [developing-autocad-extensions](#skill-developing-autocad-extensions): helps Claude build, test and debug AutoCAD .NET extensions on Windows, checking its own work headlessly with AutoCAD Core Console.
* [security-review-plus](#skill-security-review-plus): runs a security review that includes a curated checklist of security tips from the excellent [Securing Laravel](https://securinglaravel.com/) newsletter from [Stephen Rees-Carter](https://stephenreescarter.net/) (go sign up!).
* [ui-review](#skill-ui-review): checks UI work for accessibility and interface quality against Vercel's Web Interface Guidelines, in the plan and again on the diff, looking only at what the change touched.

### Other
* [Diego's Engineering Guidelines](#document-diegos-engineering-guidelines): a set of engineering rules for Claude to follow, based on nine years of web dev.

## Tool Details

### Command: `start-todoist-task`

[View source](commands/start-todoist-task.md)

**Why it exists:** I track all my dev work (and most of my life) in Todoist. After gathering requirements and doing preliminary research, I put a detailed spec in each task description. Rather than constantly repeating myself or copy-pasting, I can simply run this command and paste the task link. I created this for Todoist because that's what I happen to use, but it can be easily modified to work with Linear, Jira, or any other task manager with a CLI or API.

**What it does:** gathers full context by fetching the parent task, all sub-tasks (recursively), every comment on every task, and any image attachments. Then it briefs the Explore subagent on what the task is asking for and what areas of the code it likely affects, reads the suggested starting points itself, asks clarifying questions if anything is genuinely ambiguous, and writes a plan. Before showing me the plan, it has Codex review it (read-only), checks each of Codex's findings against the code, and folds in the ones that hold up.

**Highlights:**
* Auto-mode override: even in auto mode (which is meant to minimize interruptions), the command pauses to ask clarifying questions when needed. The cost of building the wrong plan is higher than a short Q&A round.
* Uses Plan Mode rather than printing the plan to the chat, so I can easily comment on specific parts of the plan.
* The plan leads with what I actually need to decide: the goal and approach, assumptions, questions asked, trade-offs made without me, risks, user-facing copy, and open questions. Technical details come after, because reviewing those is Codex's job.
* For a task that touches UI, the plan gets a "UI and accessibility" section from the [ui-review](#skill-ui-review) skill: requirements tied to the feature's own elements and states, with the actual copy written out.
* Codex reviews the whole plan but is told not to skim the testing plan: every proposed test has to be able to fail when the behavior it guards breaks. No smoke tests, no testing for the sake of testing.
* Claude verifies every Codex finding before acting on it. The plan records what was accepted and what was rejected and why, and Codex's raw output is saved next to the plan file.
* Optional `[short summary]` arg gets woven into the first sentence of Claude's reply so Claude Code's session auto-titler picks up something useful instead of a generic title.
* Reads project `MEMORY.md` before exploring, so it doesn't ask questions the project memory already answers.
* Detects if the project supports parallel agent environments and creates an isolated environment for implementing the plan if supported, otherwise works in the main worktree.

**Dependencies:**
* Todoist CLI.
* Codex CLI and the Codex plugin for Claude Code, for the plan review.
* The [ui-review](#skill-ui-review) skill (optional), for the plan's UI and accessibility section.

### Command: `manual-qa`

[View source](commands/manual-qa.md)

**Why it exists:** after Claude builds something UI-related, I manually test it and almost always find problems. The test-fix loop is a normal part of the dev process, so I don't blame Claude for this. But sometimes it's hard to know how to test something thoroughly because Claude wrote all the code and there's a lot of it. 

**What it does:** Claude reviews what we just built, creates a comprehensive manual QA procedure for it, then walks through it with me. It prints the full QA procedure, then waits for me to complete any necessary setup. Once everything is ready, we walk through the procedure one step at a time. For each step, Claude prints what I need to do, waits for a signal from me, then checks whatever is needed to verify functionality (logs, database, etc.).

**Highlights:**
* Adds temporary instrumentation when needed to help with verification steps.
* If a small problem is found, Claude fixes it and continues the QA procedure. If a big problem is found, it stops the procedure because it should be restarted from the beginning after major changes.
* Explicitly instructs Claude to not skip any steps because sometimes Claude likes to cut corners.
* Automatically detects if the project uses parallel agent environments and serves the one tied to the current session.
* For a UI change, checks accessibility on the rendered page: axe, one happy path by keyboard alone, screenshots at desktop and phone width, and a dark-mode pass where the app has one. This needs Playwright and `axe-core`, and uses a helper that comes with the [ui-review](#skill-ui-review) skill.

### Command: `review-with-codex`

[View source](commands/review-with-codex.md)

**Why it exists:** this is the third iteration of a review-with-AI workflow. I started out using OpenClaw to review Claude's PRs, then switched to Codex's GitHub bot due to cost. The Claude API cost from OpenClaw was over 10x higher than the $20/mo subscription needed for Codex. An added benefit was getting an "additional perspective" on the code (Codex reviewing Claude instead of Claude reviewing Claude). Shortly after that I switched from the GitHub bot to running Codex locally (this command) for two reasons:
1. It's faster (no waiting on GitHub Actions or bot scheduling).
2. I can review with Codex before making a PR, which means PRs are much closer to merge-ready when submitted.

The GitHub bot version is still in this repo: [pr-with-codex](commands/pr-with-codex.md). I'm keeping it around because it might be useful in certain situations, such as when I'm working with a team that wants to see Codex's feedback. The two commands are essentially the same apart from where Codex runs.

**What it does:** verifies the working tree is in a good state, then requests a review from Codex using the Codex plugin for Claude. When the review is complete, Claude addresses any issues (or pushes back) and requests a new review from Codex. This is repeated up to 7 times because LLMs are nondeterministic and Codex often finds new problems on each cycle. When the review process is complete, Claude creates a PR.

**Highlights:**
* Launches Codex review in a background task, which is useful because I can keep talking to Claude while it's running.
* Prints Codex findings verbatim so I don't have to dig for them.
* Pushes back on Codex findings when they are based on missing information, e.g. outside context Codex doesn't have or trade-offs I discussed with Claude.
* Writes a regression test for each Codex finding (where reasonable). Regressions and re-introducing already-fixed bugs were common occurrences before adding this.
* If Codex finds no issues or keeps finding the same ones, Claude bails before hitting 7 cycles.

**Dependencies:**
* Codex plugin for Claude.
* A ChatGPT account and subscription, depending on usage.

### Command: `land`

[View source](commands/land.md)

**Why it exists:** once the work in an agent environment is ready, I almost always do the same thing: ask Claude to open the PR, then ask it to merge the PR when CI is green, delete the remote branch, and clean up the environment. This command does all of that in one go. GitHub's auto-merge isn't an option everywhere: some repos can't turn it on, and on a repo with no required checks it merges before CI has even run.

**What it does:** checks what the environment still needs, opens the PR with Claude Code's built-in PR workflow (or reuses one that's already open), waits for CI and merges, deletes the remote branch, then runs [`/environment-wrapup`](#command-environment-wrapup) to tear the environment down.

**Highlights:**
* The status checks and the CI wait and merge are bash scripts ([scripts/environment-wrapup](scripts/environment-wrapup)), with their own tests. They're fast and do the same thing every time, and Claude only steps in where judgment is needed: writing the PR, or fixing a failing check.
* Waits for every check on the PR's head commit, including GitHub Actions jobs that haven't started yet, and merges exactly the commit that passed. If the repo has no CI, it merges right away. If the repo normally runs CI and none starts, it asks instead of merging.
* Merges the way the repo usually does (merge commit, squash or rebase), and keeps the remote branch when deleting it would be unsafe (a fork, or another PR based on it).
* Opens each PR into the branch its environment started from (a WordPress environment often starts from a long-lived feature branch), and stops to ask when that starting point isn't on GitHub yet, instead of slipping unpushed work into the PR.
* Handles every PR one environment needs: a WordPress environment spanning a theme and a plugin gets one PR per repo.

**Dependencies:**
* The [environment-wrapup](#command-environment-wrapup) command.
* GitHub CLI (`gh`), `jq`, and git 2.38 or newer.

### Command: `environment-wrapup`

[View source](commands/environment-wrapup.md)

**Why it exists:** removing an agent environment safely takes several steps (stop its servers, remove the worktree, free its port, delete the branch, update the main checkout), and it's the same every time. `/land` runs it at the end, and I run it on its own when a PR merged some other way.

**What it does:** confirms the environment's work is merged, deletes a merged PR's leftover remote branch, tears the environment down, updates the main checkout, and runs `/session-wrapup`.

**Highlights:**
* The status check and the teardown are bash scripts ([scripts/environment-wrapup](scripts/environment-wrapup)), shared with `/land` and covered by the same tests.
* Stops instead of tearing down when the work isn't merged yet, and points to `/land`.
* Squash and rebase merges rewrite commits, which makes a merged branch look unmerged to the teardown's safety guard. The script checks that the base branch has everything on the branch before forcing the teardown, and refuses otherwise.
* Never checks out a branch in the main checkout or commits to whatever is checked out there, so it's safe to run while I'm working there on another branch.

**Dependencies:**
* The [agent-environments](#skill-agent-environments) skill (or a plain worktree, for stacks like Shopify themes that don't use its engine).
* GitHub CLI (`gh`), `jq`, and git 2.38 or newer.

### Command: `session-wrapup`

[View source](commands/session-wrapup.md)

**Why it exists:** Claude will occasionally update its own memory during a session, but this is not enough. A lot of useful information (lessons, workarounds, decisions) gets lost from one session to the next without explicitly saving it somewhere.

**What it does:** Claude reviews the entire session, reads project memory and the project's `CLAUDE.md` file, then suggests what to add, update, or remove.

**Highlights:**
* Filters for signal: lessons learned, architecture decisions, workarounds, and outside context. Not session minutiae.
* Walks docs referenced from `CLAUDE.md`, not just `CLAUDE.md` itself. Those linked docs are usually where drift hides.
* Prunes outdated entries as well as adding new ones, so memory stays trustworthy over time instead of accumulating cruft.

### Skill: `agent-environments`

[View source](skills/agent-environments)

**Why it exists:** I regularly want more than one Claude session working in the same repo at once, or Claude working on one thing while I do something else in the same project. Plain git worktrees give you an isolated copy of the codebase, but to actually run it you have to deal with ports, `.env`, services like database and queue, and `node_modules`/`vendor`/etc. I built this so spinning up a fully isolated, runnable copy of a project is one command, and so Claude sets it up and operates it the same way every time instead of improvising.

**What it does:** puts a tiny tracked shim (`scripts/agent-env.sh`) in a project and keeps everything else outside the repo: the engine lives in the skill and the project's configuration in `~/.claude/agent-environments/<project>/project.sh`, so an engine fix reaches every project at once and a project's git history stays free of tooling churn. Each environment is a copy of the codebase and everything needed to run it. The skill is a stack-agnostic engine plus the guidance to write a small per-project config, so the same system adapts to Node, Laravel, WordPress, Python, and others. Day to day it's a handful of commands (which I integrate with other workflows): create an environment, serve it, list them, and destroy one when finished.

**Highlights:**
* Copy-on-write cloning means an environment is ready in seconds and costs almost no disk until its files diverge from the main checkout (APFS on macOS, reflinks on Linux, with a plain-copy fallback elsewhere).
* Each environment gets a unique, non-overlapping port set from a small slot registry, so parallel servers never fight over a port. Slots are freed when an environment is destroyed and reused by the next one, so the numbers stay low and tidy.
* Guarded teardown that never silently loses work. `destroy` refuses to remove a dirty or unpushed environment and keeps unmerged branches around as a recovery net.
* Stack-agnostic by design. Only a small per-project config (a few scalars plus a few hooks) changes between stacks; the engine underneath is identical and exists in exactly one place, which is what lets it work in a stack it's never been tried in before.
* Tested against 11 real codebases representing 7 tech stacks. 
* WordPress gets a dedicated flow, because there my repos are usually a single theme or plugin rather than the whole site. The environment clones the entire WordPress install and swaps the repo in as a worktree.
* Wired into my other tools: `start-todoist-task` implements its plan inside a fresh environment, and `manual-qa` serves the one tied to the current session.
* Defines the pre-PR workflow Claude runs inside an environment once the code works: review whatever UI the change touched for accessibility and interface quality ([ui-review](#skill-ui-review), skipped by a script when there is none), run the tests and build, prove every new test can fail by breaking what it protects and watching it go red, then `/simplify`, a security review when warranted, `/manual-qa`, `/review-with-codex`, and a re-check after Codex. It commits and pushes as it goes and stops at the PR, which is my call.

**Dependencies:**
* A copy-on-write-capable filesystem for the speed benefit (APFS on macOS, btrfs or xfs on Linux). It still works without one, just with a slower full copy.

### Skill: `brainstorm-with-panel`

[View source](skills/brainstorm-with-panel)

**Why it exists:** This skill was inspired by an episode of the Hidden Brain podcast about subconscious processing and creativity. There have been cases where a problem is too complex or too novel for the typical workflow. Sometimes simply discussing a problem 1-on-1 with Claude doesn't lead to a solution I'm fully satisfied with. Claude (or any other LLM) isn't actually capable of subconscious thought, of course, but I wondered if there was a way to simulate that kind of unfettered, creative problem-solving for those bigger problems. This skill is the result of that exploration.

**What it does:** when you're stuck on a hard, open-ended problem, it runs a structured brainstorm with a panel of AI agents, in four steps:
1. **Set up the problem.** Claude writes a short brief (the problem, what you've already tried, what you don't like about the current idea), asking you a couple of clarifying questions if anything is fuzzy. A good brainstorm needs a well-understood problem first.
2. **Generate ideas.** Several fresh agents go off in parallel to come up with ideas, each told to approach the problem from a different angle (from first principles, by banning the obvious solution, by borrowing from a different field). Some are Claude and one is Codex, so you get two different AI models thinking. At this stage no one is allowed to judge ideas, only produce them.
3. **Evaluate.** Both Claude and Codex then score every idea and check the most promising ones against your actual code.
4. **Decide.** Claude hands you a short, honest shortlist with a recommendation, and you make the call. The brief, all the ideas, and the evaluations are saved to files you can revisit or build on in a later round.

**Highlights:**
* Generating and judging are kept separate. The agents that come up with ideas aren't allowed to evaluate them. A model tends to fall in love with its own ideas, so a different, fresh set of eyes does the judging. That frees the idea phase to be weird and ambitious.
* Two different AI models, on both sides. Claude and Codex both generate ideas and both evaluate them, so you get two genuinely different "minds" instead of one model agreeing with itself.
* Each idea-generator attacks from a different angle (first principles, banning the obvious solution, stealing an approach from another field), so you get genuinely different ideas instead of slight variations on the same one.
* Evaluation is grounded in your real code, not just the description. The reviewers open the actual project to sanity-check the top ideas. The first time I used it, this caught a "great idea, except it depends on something that doesn't exist yet" before any time was spent building it.
* It tells on itself. Every run ends with a note on whether the exercise actually beat a quick, normal brainstorm, and it will decline to run for an easy problem that doesn't need it rather than putting on a show.
* Everything is saved. The problem brief, every idea, and the evaluations are written to files, so you can revisit them later or run another round that builds on them.

**Dependencies:**
* Codex plugin for Claude (optional but recommended). Without it the skill still runs using only Claude, but you lose the cross-model benefit, which is one of the best parts.
* A ChatGPT account and subscription for Codex, depending on usage.

### Skill: `developing-autocad-extensions`

[View source](skills/developing-autocad-extensions)

**Why it exists:** an AutoCAD extension is a .NET assembly that only runs inside AutoCAD, and Claude can't see or click AutoCAD's UI. Without a headless loop, every check would mean me restarting AutoCAD, running the command, and describing what I saw. On top of that, much of the guidance online (public agent skills included) targets a different AutoCAD release, and releases differ in their .NET runtime, so a project setting or API call that looks right can be wrong for the version at hand.

**What it does:** this skill does four things to help Claude work on AutoCAD extensions:
1. Runs AutoCAD Core Console (AutoCAD without the UI) through a bundled runner, so Claude can run a script against a drawing and judge the result itself.
2. Defines a verification ladder (build, unit tests, NUnit tests inside Core Console, scripted QA, then QA by me in full AutoCAD) and has Claude climb only as high as the change needs, one small probe at a time.
3. Hands anything that needs the full UI (dialogs, palettes, ribbon) to me as one batch of short QA steps, each with the evidence Claude will check afterwards.
4. Provides a growing list of gotchas, from Core Console quirks to load security, builds, testing, plotting and TFVC.

The skill also self-improves: when Claude hits a new gotcha that meets the inclusion criteria, it adds it to the gotchas file mid-session.

**Highlights:**
* Core Console is the Playwright of AutoCAD. A scripted run takes a few seconds, so Claude can observe, change and re-check without me opening AutoCAD.
* The runner judges a run by its output, never its exit code, because Core Console exits 0 even when a command fails. It fails the run on error text (unknown commands, LISP errors, failed loads, unhandled exceptions), on a script that never reached its end marker (it aborted or crashed), and on any missing `;EXPECT` assertion from the steps file. A self-test checks that it still tells a passing run from a failing one.
* Never switches off AutoCAD's load security. SECURELOAD is saved in the AutoCAD profile, so turning it off for a test would turn it off in the real AutoCAD too. Builds get staged into a trusted dev folder instead.
* Pins the AutoCAD release before trusting any guidance (2026 runs .NET 8, 2027 moved to .NET 10, 2024 and earlier run .NET Framework 4.8), checks the official docs first, and proves a mechanism headlessly instead of guessing after the first failure.
* Batches UI checks into one round, because .NET assemblies can't be unloaded from AutoCAD and every round costs a restart.

**Dependencies:**
* Windows with AutoCAD 2026 or one of its toolsets, such as AutoCAD Electrical (Core Console ships with it). AutoCAD for Mac can't load .NET extensions.
* Windows PowerShell 5.1 (built into Windows), for the runner scripts.
* A .NET SDK that can build `net8.0-windows` (8 or newer).
* NUnit and NUnitLite in a test project, for the in-process tests.

### Skill: `security-review-plus`

[View source](skills/security-review-plus/SKILL.md)

**Why it exists:** Claude Code has a built-in `/security-review` command, which is good but not exhaustive. I wanted to layer a checklist of security tips on top and add framework-specific tools, without losing whatever upstream improvements the built-in command picks up over time.

**What it does:** runs three passes and emits one unified report. Pass A runs the built-in `/security-review` via a subagent (so we always pick up the latest version of it). Pass B walks the skill's bundled tips file ([security-tips.md](skills/security-review-plus/security-tips.md), distilled from public [Securing Laravel](https://securinglaravel.com/) articles) entry-by-entry, applying each tip's detection heuristic to the current branch's diff. Pass C runs Laravel Checkpoint if requirements are met (Laravel and minimum requirements).

**Highlights:**
* Pass A is delegated to a subagent so the built-in command's "end of turn" semantics don't terminate this command early.
* Pass B includes a coverage note listing every tip entry that was checked but not flagged. That's the audit trail proving the checklist was actually walked rather than skipped.
* Before recommending a stored fix, Claude evaluates whether it still applies. Tips can age out as frameworks change, and the stored solution may need adapting.
* High bar for reporting (confidence >= 8, matching the built-in command) so the report stays signal-heavy.
* In Pass C, if Checkpoint is not installed, Claude offers to install and run it.

### Skill: `ui-review`

[View source](skills/ui-review)

**Why it exists:** I wanted accessibility and interface quality checked as a normal part of my workflow: first in the plan, where a problem is cheapest to avoid, then on the diff before a PR. It had to look only at what a change touched, never the whole app, and cost next to nothing when a change has no frontend in it. This is my newest tool, so it has seen the least real use.

**What it does:** applies one checklist at two moments. While a plan is being written, it adds a "UI and accessibility" section: requirements tied to the feature's own elements and states (names and labels, the keyboard path, loading, empty and error states, form field attributes, the actual copy). On a finished diff, it reviews only the changed UI: it fixes what is mechanical (a missing label, an `aria-label` on an icon-only button), reports what needs a decision, lists what only a rendered page can show for `/manual-qa`, and suggests accessibility tests when the project has none. The checklist is Vercel's [Web Interface Guidelines](https://github.com/vercel-labs/web-interface-guidelines), bundled word for word under its MIT license and adjusted by a short file of house rules.

**Highlights:**
* A script decides from the diff whether there is any UI to review. In the pre-PR workflow it runs before the skill's instructions are loaded, so a back-end change costs one command.
* Uses Vercel's rule file as is, pinned by commit and checksum. An update command shows upstream's changes as a diff before anything is applied, and my disagreements live in a separate `house-rules.md` (rules I dropped, rules I read a particular way), so updating never means re-curating a list.
* Knows what a component library already covers. An element rendered by Flux or Radix isn't checked for focus rings, keyboard handling or hover states, only for what the developer hands it: its name, its field attributes, its words.
* Sorts every finding into one of four piles: fixed, needs my decision, needs a rendered page, or applies but isn't worth changing. The report shows all four, so nothing is dropped silently.
* Bundles the helper `/manual-qa` uses on the rendered page. It also reports text that is the same color as its background, which axe by itself only marks for review.
* When a project has no accessibility tests, it offers to add them for the pages the change touches (with Pest's browser plugin on Laravel), and each later change adds its own. A project can opt out for good.

**Dependencies:**
* Node.js and git, for the scripts.
* Playwright (with Chromium) and `axe-core`, installed globally, for the rendered-page checks in `/manual-qa`.

### Document: Diego's Engineering Guidelines

[View source](templates/diegos-engineering-guidelines.md)

**Why it exists:** Claude does a lot of things well by default, but it also has consistent failure modes: over-engineering small changes, refactoring while fixing bugs, adding error handling for cases that can't happen, writing comments that just restate the code, and so on.
This document is the set of standing rules I want applied on any project I work on (though any project or team can override them), so I don't have to re-explain them every time. Most of them come from nine years of web dev. Each rule traces back to actual mistakes, code reviews, or patterns I've seen in the wild, not abstract principle.

**What it does:** sets stack-agnostic engineering expectations across scope discipline, code quality, building and committing, tests, debugging, security, and "when in doubt." Designed to be referenced from a project's `CLAUDE.md` (e.g. `@.claude/diegos-engineering-guidelines.md`) or pasted in directly. When it conflicts with the project's own `CLAUDE.md`, the project wins.

**Highlights:**
* Written to be applied, not just acknowledged. Every rule is concrete enough that Claude can actually follow it without interpretation.
* Stack-agnostic but web-leaning. Translates cleanly to most of the projects I work on without modification.
* Explicit conflict resolution: project rules override these. The document doesn't pretend to be the ultimate source of truth.
* Grows by addition as I encounter new failure modes worth codifying. Old rules don't go stale because they're principles, not implementation details.

## Tool Usage

My typical workflow for web/software dev:

1. Gather requirements, do preliminary research, create a Todoist task that includes the spec.
2. Start a new Claude Code session and run `/start-todoist-task`.
3. Review the plan and provide feedback if needed. Approve when it's ready.
4. When Claude is done building, run `/ui-review` if the change touched UI.
5. Depending on the nature and size of the work, run `/simplify` (built-in Claude command) and
   `/security-review-plus`.
6. Run `/manual-qa`.
7. Run `/review-with-codex`.
8. More manual QA if major changes were made during review with Codex.
9. Run `/land` (or, outside an agent environment, merge the PR and run `/session-wrapup`).

## License

MIT, see [LICENSE](LICENSE).