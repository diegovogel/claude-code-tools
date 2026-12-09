# Accessibility tests with Pest's browser plugin (Laravel)

Read this before adding accessibility assertions to a Laravel project, or setting the browser
plugin up for them. The plugin changes quickly: when something here disagrees with what the
installed version does, trust the code in `vendor/pestphp/pest-plugin-browser` and the docs at
https://pestphp.com/docs/browser-testing.

## What the assertion does, and what it cannot

```php
$page->assertNoAccessibilityIssues();
```

It waits for the page to go quiet, loads axe-core into it (the plugin ships its own copy) and
audits **the whole document as it is at that moment**. With no argument it fails on violations axe
rates serious or critical. The argument is the least severe level that still fails the test:
`0` critical only, `1` serious (the default), `2` moderate, `3` minor.

Three consequences shape how to use it:

- **It sees one state.** A closed modal, a validation message that is not showing, a menu that is
  not open: none of those are audited. Call it once for each state the change adds or alters,
  after putting the page in that state.
- **It cannot be pointed at part of the page.** The first assertion on any page also audits the
  layout every page shares, so it can fail for reasons that have nothing to do with the change.
  See "When the first run fails on the rest of the page".
- **It is not a keyboard test, and it does not read.** axe finds a missing name, not a wrong one.
  It cannot say whether a control is reachable with Tab, where focus goes when a dialog closes,
  or whether the text on a button makes sense. Those stay with the review and with manual QA.
  Don't let a green assertion stand in for them in a report.

## What to cover

The pages and page states **this change** adds or alters, and nothing else. Coverage grows one
change at a time: each later change brings its own assertions. Do not go back and cover the rest
of the app, even when it would be quick, because every page covered for the first time can bring
its own list of old failures, and that is not the work in front of you.

For each page, list the states a person can put it in through the changed UI (as it loads, with
its form showing errors, with the dialog open, with the empty list, signed in as the role that
sees the extra controls), and cover the ones the change touches.

## Writing them

Browser tests are the slowest tests in the suite. Where an existing browser test already puts the
page in the state you need, add the assertion to it instead of writing a new test:

```php
$page->click('Add Section')
    ->assertSee('New Section')
    ->assertNoAccessibilityIssues();
```

Where none does, write one test per state in the browser test file for that area, named for what
it guards:

```php
test('the edit project page has no accessibility issues', function () {
    $project = Project::factory()->create();
    $this->actingAs($project->owner);

    visit(route('projects.edit', $project))
        ->assertSee('Edit Project')
        ->assertNoAccessibilityIssues();
});

test('the edit project form has no accessibility issues while showing its errors', function () {
    $project = Project::factory()->create();
    $this->actingAs($project->owner);

    visit(route('projects.edit', $project))
        ->clear('name')
        ->press('Save Project')
        ->assertSee('The name field is required.')
        ->assertNoAccessibilityIssues();
});
```

- Assert something visible first (`assertSee`), so a page that failed to render, or a state that
  was never reached, fails on its own line instead of passing an audit of the wrong thing.
- The app runs inside the test process, so `actingAs()`, factories and the test database work the
  way they do in a feature test.
- Phone width and dark mode are different renderings with different contrast. Where the change
  styles either one, give it its own assertion: `visit($url)->on()->mobile()`,
  `visit($url)->inDarkMode()`.
- Keep the default level. Raise it to `2` only if the project already holds that bar.

### The page must be styled

An audit of an unstyled page passes every contrast rule, because black on white always does. The
browser needs the real CSS and JS: build the front-end assets first (`npm run build`, or the
project's own build command), in the checkout the tests run in. A running dev server also serves
them, but a hot reload in the middle of a run kills the tests in flight, so prefer built assets.

## Proving one can fail

A new test has to be seen failing before it counts. For these: take the accessible name off
something on that page in that state (delete a field's `label`, or the `aria-label` of an
icon-only button), run that one test, confirm it fails naming that element, restore the code and
run it green again.

For a state-specific assertion, break something that only exists **in that state** (the error
message's markup, a control inside the dialog). A break in the page behind it would be caught by
the plain page test too, so it would not show that the assertion ran with the dialog open.

Never commit the broken version.

## When the first run fails on the rest of the page

Expect it the first time a page is covered: the navigation, the footer and the component theme
have never been audited. Sort what the failure lists into three piles.

- **Inside what this change added or altered.** Fix it. That is the job.
- **Elsewhere, small and mechanical.** A missing `alt`, an icon-only button with no name in the
  navigation, a missing `lang`, a field with no label. Fix these in the same batch, in their own
  commit, and list them in the report: the test cannot go green without them, and each is a
  one-line change with no design in it.
- **Elsewhere, needing a decision or real work.** Text contrast that comes from the brand colors,
  a heading structure that runs through every page, a third-party widget. Don't fix these on your
  own and don't hide them. Ask the user, with the list (rule, how many elements, where) and a
  recommendation. The usual choices:
  1. fix them now, as part of this change;
  2. keep the assertion at `assertNoAccessibilityIssues(0)` for now, with a comment naming what
     has to be fixed before it can go back to the default, which still guards against missing
     names and labels;
  3. leave this page without an assertion until they are fixed.

  Whichever is chosen goes in the report, so a weakened or missing assertion is never a surprise.

Never make a test pass by removing the element from the page under test, by asserting on a
different state, or by lowering the level without saying so.

## Setting the plugin up

Only when the project has Pest without `pestphp/pest-plugin-browser`, and the user said yes to
adding accessibility tests (the question already told them it brings these in).

1. `composer require pestphp/pest-plugin-browser --dev`
2. `npm install playwright --save-dev`, then the browser itself:
   `./node_modules/.bin/playwright install chromium`
3. Create `tests/Browser/`, and make the suite know about it:
   - in `phpunit.xml`, a `Browser` testsuite pointing at `tests/Browser`, beside `Unit` and
     `Feature`;
   - in `tests/Pest.php`, add `'Browser'` to the `->in(...)` list that `'Feature'` is in, so
     browser tests get the same base test case and database handling.
4. Add `tests/Browser/Screenshots` and `tests/Browser/Traces` to `.gitignore`. The plugin writes
   there when a test fails.
5. If the project runs its tests in CI, that job now needs Node, the project's npm dependencies,
   built assets and a browser before the tests run:
   `npx playwright install --with-deps --only-shell chromium`. Without those steps CI fails on
   the first browser test, so this belongs in the same change.
6. Prove the setup before writing the real tests: one test that visits a page known to work and
   asserts on text it shows. If that fails, the problem is the setup, not accessibility.

Tell the user which of these were done in the report. A new dev dependency, a CI change and a
slower test suite are things they should see listed, not discover.
