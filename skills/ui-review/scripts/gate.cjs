#!/usr/bin/env node
'use strict';

/*
 * Decides from the diff itself whether a change has any UI in it for the ui-review skill to look
 * at, and prints the project facts a review would otherwise have to assume.
 *
 *   node gate.cjs [<target>] [--base <ref>]    the changed UI files, then the facts
 *   node gate.cjs [<target>] --facts           the facts only (planning, before there is a diff)
 *
 * <target> is the checkout to inspect (default: the current directory). The diff is everything
 * that differs from the merge-base with the base branch: committed, staged, unstaged and
 * untracked, because the review runs before the work is necessarily committed. The base defaults
 * to origin/HEAD, then origin/main, then origin/master. Never a local branch: a local main is
 * often behind its remote, and a stale base drags already-merged commits into the review. No
 * fetch is needed, because the merge-base with a remote-tracking ref stays put when the remote
 * moves on.
 *
 * The facts follow a REVIEW only: a SKIP or NATIVE-ONLY answer is the whole output. Both answers
 * name the changed files they did not pick, so a file this script wrongly passed over can be seen.
 *
 * Exit status: 0 for any answer (REVIEW, SKIP, NATIVE-ONLY); 2 when there is no answer to give
 * (not a git checkout, no base, or nothing changed, which nearly always means the wrong checkout).
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

class Problem extends Error {}

// Templates and styles: UI by definition.
const WEB_EXT =
  /\.(blade\.php|html?|xhtml|vue|svelte|jsx|tsx|astro|liquid|twig|erb|ejs|hbs|handlebars|mustache|njk|pug|haml|slim|heex|eex|leex|cshtml|razor|gohtml|tmpl|tpl|phtml|jinja2?|j2|mdx|css|scss|sass|less|styl|pcss|postcss)$/i;
const WEB_NAME = /(^|\/)tailwind\.config\.(js|cjs|mjs|ts)$/i;
const COPY_PATH = /(^|\/)(lang|locales?|i18n|translations)\/.+\.(php|json|ya?ml|po)$/i;
const NATIVE_EXT = /\.(storyboard|xib)$/i;
const SWIFT_EXT = /\.swift$/i;
const NATIVE_IMPORT = /^\s*import\s+(SwiftUI|UIKit|AppKit|WatchKit|WidgetKit)\b/m;

// Other source files count only when the lines this change added look like UI.
const SNIFF_EXT = /\.(php|js|mjs|cjs|ts|mts|cts|py|rb|go|cs|ex|exs|java|kt)$/i;
const SCRIPT_EXT = /\.(js|mjs|cjs|ts|mts|cts)$/i;
const TAGS =
  'a|abbr|article|aside|audio|blockquote|br|button|canvas|caption|dd|details|dialog|div|dl|dt|em|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|iframe|img|input|label|legend|li|main|nav|ol|option|p|picture|section|select|small|span|strong|summary|svg|table|tbody|td|textarea|th|thead|tr|ul|video';
// Case-sensitive on purpose: `Promise<A>` is a type parameter, `<a href>` is markup.
const MARKUP = new RegExp(`<(?:${TAGS})(?=[\\s>/]|$)|<(?:x-|flux:|livewire:)[\\w.:-]+`, 'm');
// Doc comments are full of <p>, <code> and <a href>. They are not UI.
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|#(?!\[))/;
// A PHP file with a line that opens with a tag has markup outside of strings: it is a template.
// In one, a changed line holding words and nothing that looks like code is text a person reads,
// which the markup test alone would miss (a sentence on its own line inside a <p>).
const PHP_EXT = /\.php$/i;
const INLINE_MARKUP = new RegExp(`^[ \\t]*<(?:${TAGS}|html|head|body|!DOCTYPE)(?=[\\s>/]|$)`, 'm');
const CODE_LINE = /[$;{}]|<\?|\?>|=>|->|::/;
const hasProse = (text) => text.split('\n').some((line) => /[A-Za-z]{3,}/.test(line) && !CODE_LINE.test(line));
const DOM =
  /\bdocument\.(?:querySelector|getElementById|getElementsBy|createElement|addEventListener|body|activeElement|documentElement)|\bwindow\.(?:addEventListener|matchMedia|scroll|innerWidth|innerHeight)|\.addEventListener\(|\.classList\b|\.innerHTML\b|\.focus\(|\bAlpine\.(?:data|store|directive|magic|bind)\b|\baria-[a-z]+|\btabindex\b|\$wire\b|\$dispatch\b/;
// Text a person reads that lives outside templates: toasts, flash and validation messages.
const COPY =
  /\bFlux::toast\(|->toast\(|\bsession\(\)->flash\(|->flash\(|->with\(\s*['"](?:status|success|error|message|warning)['"]|\bwithMessages\(|->addError\(|\bfunction messages\s*\(|\bflash\[:|\bmessages\.(?:success|error|warning|info)\(/;

// Never UI to review: dependencies, build output, generated files, tests and their fixtures.
const SKIP_PATH =
  /(^|\/)(node_modules|\.git|\.next|\.nuxt|\.svelte-kit|coverage|dist|build)\/|^(vendor|storage|bootstrap\/cache|public\/build|public\/vendor)\/|\.min\.(js|css)$|\.map$/;
const TEST_PATH =
  /(^|\/)(tests?|__tests__|specs?|e2e|cypress|playwright)\/|(^|\/)[^/]*Tests\/|\.(test|spec|stories)\.[a-z]+$|Test\.php$|_test\.(go|py|rb)$|(^|\/)test_[^/]*\.py$/;

const A11Y_NPM = ['@axe-core/playwright', 'axe-playwright', 'jest-axe', 'vitest-axe', 'cypress-axe', '@axe-core/react'];
const LIB_NPM = /^(@radix-ui\/|@headlessui\/|@base-ui\/|@base-ui-components\/|@mui\/|@ark-ui\/|@chakra-ui\/|@mantine\/|@nuxt\/ui$|react-aria-components$|bits-ui$)/;
const OPT_OUT = path.join('.claude', 'skip-a11y-tests');
const SKIP_LISTS = 20;
const FLUX_GUIDE = path.resolve(__dirname, '..', 'references', 'flux.md');
const TEMPLATE_GLOBS = ['*.blade.php', '*.html', '*.vue', '*.svelte', '*.jsx', '*.tsx', '*.astro', '*.liquid', '*.twig', '*.erb'];
const STYLE_GLOBS = ['*.css', '*.scss', '*.sass', '*.less', '*.pcss'];
// Not the project's own code, wherever it is checked in: dependencies and published library views.
const NOT_OURS = [':(exclude)vendor', ':(exclude)node_modules', ':(exclude)public', ':(exclude)resources/views/flux', ':(exclude)resources/views/vendor'];

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * What kind of UI, if any, a changed file is. `read.added()` gives the lines the change added and
 * `read.whole()` the file as it stands; both are only called when the path alone can't answer.
 */
function classify(file, read) {
  if (SKIP_PATH.test(file) || TEST_PATH.test(file)) return null;
  if (WEB_EXT.test(file) || WEB_NAME.test(file)) return { kind: 'web', why: '' };
  if (COPY_PATH.test(file)) return { kind: 'copy', why: 'language file' };
  if (NATIVE_EXT.test(file)) return { kind: 'native', why: 'interface file' };
  if (SWIFT_EXT.test(file)) {
    const found = NATIVE_IMPORT.exec(read.whole());
    return found ? { kind: 'native', why: `imports ${found[1]}` } : null;
  }
  if (SNIFF_EXT.test(file)) {
    const added = read
      .added()
      .split('\n')
      .filter((line) => !COMMENT_LINE.test(line))
      .join('\n');
    if (MARKUP.test(added)) return { kind: 'web?', why: 'markup in the changed lines' };
    if (SCRIPT_EXT.test(file) && DOM.test(added)) return { kind: 'web?', why: 'DOM or interaction code in the changed lines' };
    if (COPY.test(added)) return { kind: 'copy?', why: 'user-facing messages in the changed lines' };
    if (PHP_EXT.test(file) && hasProse(added) && INLINE_MARKUP.test(read.whole())) {
      return { kind: 'copy?', why: 'text changed in a file that holds markup' };
    }
  }
  return null;
}

function git(root, args, { allowFail = false } = {}) {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err) {
    if (allowFail) return null;
    throw err;
  }
}

const zlist = (text) => text.split('\0').filter(Boolean);

function checkoutRoot(target) {
  const top = fs.existsSync(target) ? git(target, ['rev-parse', '--show-toplevel'], { allowFail: true }) : null;
  if (!top) throw new Problem(`not a git checkout: ${target}`);
  return top.trim();
}

function resolveBase(root, asked) {
  const isCommit = (ref) => git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allowFail: true }) !== null;
  if (asked) {
    if (!isCommit(asked)) throw new Problem(`--base ${asked} is not a commit in ${root}`);
    return asked;
  }
  const found = ['origin/HEAD', 'origin/main', 'origin/master'].find(isCommit);
  if (!found) {
    throw new Problem(
      `no origin/HEAD, origin/main or origin/master in ${root}. Pass the branch this work will merge into: --base <ref>`,
    );
  }
  return found;
}

function wholeFile(root, file) {
  try {
    const full = path.join(root, file);
    const stat = fs.statSync(full);
    if (!stat.isFile() || stat.size > 1024 * 1024) return '';
    const buf = fs.readFileSync(full);
    return buf.subarray(0, 8000).includes(0) ? '' : buf.toString('utf8');
  } catch {
    return '';
  }
}

function addedLines(root, mergeBase, file) {
  const diff = git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', mergeBase, '--', file], { allowFail: true }) || '';
  return diff
    .split('\n')
    .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
    .map((line) => line.slice(1))
    .join('\n');
}

function changes(root, baseArg) {
  const base = resolveBase(root, baseArg);
  const branch = (git(root, ['branch', '--show-current']) || '').trim() || '(detached HEAD)';
  const mergeBase = (git(root, ['merge-base', base, 'HEAD'], { allowFail: true }) || '').trim();
  if (!mergeBase) throw new Problem(`${base} and the current branch (${branch}) share no history in ${root}`);

  const everything = zlist(git(root, ['diff', '--name-only', '-z', mergeBase]));
  const present = zlist(git(root, ['diff', '--name-only', '-z', '--diff-filter=ACMR', mergeBase]));
  const untracked = zlist(git(root, ['ls-files', '--others', '--exclude-standard', '-z']));
  // A review edits files. Whoever commits afterwards has to know which of them already held
  // work that was not committed, and once the review's own edits are in there is no telling.
  const dirty = new Set(zlist(git(root, ['diff', '--name-only', '-z', 'HEAD'])));
  if (everything.length + untracked.length === 0) {
    throw new Problem(
      `nothing has changed against ${base} in ${root} (branch ${branch}). That nearly always means the wrong ` +
        'checkout: if the work is in a worktree or an agent env, pass its path as <target>.',
    );
  }

  const files = [];
  for (const file of present) {
    const verdict = classify(file, { added: () => addedLines(root, mergeBase, file), whole: () => wholeFile(root, file) });
    if (verdict) files.push({ file, untracked: false, uncommitted: dirty.has(file), ...verdict });
  }
  for (const file of untracked) {
    const whole = () => wholeFile(root, file);
    const verdict = classify(file, { added: whole, whole });
    if (verdict) files.push({ file, untracked: true, ...verdict });
  }
  return {
    base,
    branch,
    mergeBase,
    total: everything.length + untracked.length,
    untracked: untracked.length,
    files,
    all: [...everything, ...untracked],
    deleted: new Set(everything.filter((file) => !present.includes(file))),
  };
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function dependencies(manifest, keys) {
  const names = new Set();
  for (const key of keys) for (const name of Object.keys((manifest && manifest[key]) || {})) names.add(name);
  return names;
}

// The state names are what SKILL.md's "Accessibility tests" section branches on.
const TESTS_NEXT = {
  'opted-out': 'nothing to do',
  present: 'add an assertion for each page or page state this change adds or alters',
  none: 'ask the user once, unless the plan already holds their answer; with nobody to ask, suggest it instead',
  'none-no-plugin': 'ask the user once, unless the plan already holds their answer; with nobody to ask, suggest it instead',
  'none-playwright': 'no question for this stack: one line in the report',
  'not-applicable': 'nothing to do',
};

function accessibilityTests(root, composer, npm) {
  const state = (name, detail) => ({ state: name, text: `${name}: ${detail}`, next: TESTS_NEXT[name] });

  if (fs.existsSync(path.join(root, OPT_OUT))) return state('opted-out', `this project said never (${OPT_OUT})`);

  const counted = git(root, ['grep', '-c', '--untracked', '-e', 'assertNoAccessibilityIssues', '--', '*.php', ':(exclude)vendor'], {
    allowFail: true,
  });
  const hits = (counted || '').split('\n').filter(Boolean).map((line) => {
    const at = line.lastIndexOf(':');
    return { file: line.slice(0, at), count: Number(line.slice(at + 1)) };
  });
  if (hits.length) {
    const calls = hits.reduce((sum, hit) => sum + hit.count, 0);
    const shown = hits.slice(0, 3).map((hit) => hit.file).join(', ') + (hits.length > 3 ? ', ...' : '');
    return state(
      'present',
      `${calls} assertNoAccessibilityIssues() call${calls === 1 ? '' : 's'} in ${hits.length} file${hits.length === 1 ? '' : 's'} (${shown})`,
    );
  }
  const js = A11Y_NPM.filter((name) => npm.has(name));
  if (js.length) return state('present', `${js.join(', ')} in package.json`);

  if (composer.has('laravel/framework') && composer.has('pestphp/pest')) {
    return composer.has('pestphp/pest-plugin-browser')
      ? state('none', 'Pest and its browser plugin are in composer.json, but no test calls assertNoAccessibilityIssues()')
      : state('none-no-plugin', 'Pest is in composer.json without its browser plugin (pestphp/pest-plugin-browser), which the assertion needs');
  }
  if (npm.has('@playwright/test')) {
    return state('none-playwright', 'the browser tests use @playwright/test, with no axe assertions (@axe-core/playwright adds them)');
  }
  return state('not-applicable', 'no Pest on Laravel and no Playwright tests here');
}

/*
 * Whether a person whose system is set to dark gets a dark page. Reading light-mode source never
 * shows this, and it is how a new page ends up unreadable for some of its users: the component
 * library switches to its dark styles and the hand-written markup around it does not follow.
 */
function darkMode(root) {
  const grep = (needle, globs) =>
    (git(root, ['grep', '-l', '--untracked', '-F', '-e', needle, '--', ...globs, ...NOT_OURS], { allowFail: true }) || '')
      .split('\n')
      .filter(Boolean);
  const flux = grep('@fluxAppearance', ['*.blade.php']);
  const styled = grep('dark:', TEMPLATE_GLOBS);
  const media = grep('prefers-color-scheme', STYLE_GLOBS);

  const signs = [];
  if (flux.length) signs.push(`@fluxAppearance in ${flux[0]} turns Flux dark on a dark system`);
  if (styled.length) signs.push(`dark: styles in ${plural(styled.length, 'template')} of the project's own`);
  if (media.length) signs.push(`prefers-color-scheme in ${media[0]}`);
  if (!signs.length) return { text: 'no sign of one', next: '' };

  if (flux.length && !styled.length && !media.length) {
    return {
      text: `yes, in Flux only: ${signs[0]}, and no template of the project's own has dark: styles`,
      next: 'Flux elements go dark while the page around them stays light: a project decision to raise once, unless it is already settled',
    };
  }
  return {
    text: `yes: ${signs.join('; ')}`,
    next: 'hand-written markup in the change needs its dark styles too, and manual QA looks at the changed pages in dark',
  };
}

function facts(root) {
  const composer = dependencies(readJson(path.join(root, 'composer.json')), ['require', 'require-dev']);
  const npm = dependencies(readJson(path.join(root, 'package.json')), ['dependencies', 'devDependencies', 'peerDependencies']);

  const libraries = [];
  const flux = composer.has('livewire/flux') || composer.has('livewire/flux-pro');
  if (flux) libraries.push(`Flux ${composer.has('livewire/flux-pro') ? 'with' : 'without'} Flux Pro (<flux:...>)`);
  const scopes = new Set();
  for (const name of npm) if (LIB_NPM.test(name)) scopes.add(name.startsWith('@') && name !== '@nuxt/ui' ? name.split('/')[0] : name);
  libraries.push(...[...scopes].sort());

  return {
    react: ['react', 'preact', 'next'].some((name) => npm.has(name)),
    libraries,
    flux,
    tailwind: [...npm].some((name) => name === 'tailwindcss' || name.startsWith('@tailwindcss/')),
    dark: darkMode(root),
    tests: accessibilityTests(root, composer, npm),
  };
}

function printFacts(out, f) {
  out('project facts');
  out(`  react                ${f.react ? 'yes' : 'no: rules that exist only because of React do not apply'}`);
  out(
    `  component libraries  ${
      f.libraries.length ? `${f.libraries.join(', ')}: the elements they render get the narrower check` : 'none found: every element gets every rule'
    }`,
  );
  if (f.flux) out(`                       -> how Flux takes names, labels and errors: ${FLUX_GUIDE}`);
  out(`  tailwind             ${f.tailwind ? 'yes' : 'no: read the Tailwind class names in the rules as the CSS they stand for'}`);
  out(`  dark mode            ${f.dark.text}`);
  if (f.dark.next) out(`                       -> ${f.dark.next}`);
  out(`  accessibility tests  ${f.tests.text}`);
  out(`                       -> ${f.tests.next}`);
}

function printChanges(out, root, c) {
  const count = (kinds) => c.files.filter((f) => kinds.includes(f.kind)).length;
  const web = count(['web', 'web?', 'copy', 'copy?']);
  const native = count(['native']);

  out('ui-review gate');
  out(`  target   ${root} (branch ${c.branch})`);
  out(`  base     ${c.base} (merge-base ${c.mergeBase.slice(0, 10)})`);
  out(`  changed  ${plural(c.total, 'file')}${c.untracked ? `, ${c.untracked} of them untracked` : ''}`);
  out('');

  const result = web ? 'REVIEW' : native ? 'NATIVE-ONLY' : 'SKIP';
  if (web) {
    out(`RESULT: REVIEW  ${plural(web, 'file')} to review${native ? `, plus ${plural(native, 'native UI file')} the web rules do not cover` : ''}`);
  } else if (native) {
    out(`RESULT: NATIVE-ONLY  ${plural(native, 'native UI file')}, no web UI: the web rules do not apply`);
  } else {
    out(`RESULT: SKIP  no UI files among ${plural(c.total, 'changed file')}`);
    // The names, so the answer can be checked at a glance without reading the diff.
    for (const file of c.all.slice(0, SKIP_LISTS)) out(`  ${file}${c.deleted.has(file) ? '  (deleted)' : ''}`);
    if (c.all.length > SKIP_LISTS) out(`  ... and ${c.all.length - SKIP_LISTS} more`);
  }
  const width = Math.max(0, ...c.files.map((f) => f.file.length));
  for (const f of c.files) {
    const notes = [f.why, f.untracked ? 'untracked: read the whole file' : '', f.uncommitted ? 'has uncommitted changes' : '']
      .filter(Boolean)
      .join('; ');
    out(`  ${f.kind.padEnd(7)} ${notes ? f.file.padEnd(width) : f.file}${notes ? `  ${notes}` : ''}`);
  }
  if (web) {
    out('');
    out('  kinds: web = template or style; web? and copy? = picked up from the changed lines, so check they are UI at all;');
    out('         copy = text a person reads; native = app UI the web rules do not cover');
    out(`  one file's changes:  git -C ${JSON.stringify(root)} diff ${c.mergeBase.slice(0, 10)} -- <file>`);
    out(
      `  for the report:      Reviewed: ${plural(web, 'UI file')} of ${c.total} changed, against ${c.base} (merge-base ${c.mergeBase.slice(0, 10)}).` +
        (native ? ` Native files not covered: ${native}.` : ''),
    );
    const picked = new Set(c.files.map((f) => f.file));
    const rest = c.all.filter((file) => !picked.has(file));
    if (rest.length) {
      const names = rest.slice(0, SKIP_LISTS).map((file) => `${file}${c.deleted.has(file) ? ' (deleted)' : ''}`);
      if (rest.length > SKIP_LISTS) names.push(`... and ${rest.length - SKIP_LISTS} more`);
      out(`  not reviewed:        ${names.join(', ')}`);
    }
    out('');
  }
  return result;
}

function run(argv, overrides = {}) {
  const out = overrides.out || ((line) => console.log(line));
  const args = [...argv];
  const take = (flag) => {
    const at = args.indexOf(flag);
    if (at === -1) return undefined;
    return args.splice(at, 2)[1];
  };
  const base = take('--base');
  const factsOnly = args.includes('--facts');
  const positional = args.filter((a) => !a.startsWith('-'));
  const unknown = args.find((a) => a.startsWith('-') && a !== '--facts');

  if (unknown || positional.length > 1 || (argv.includes('--base') && !base)) {
    out('usage: node gate.cjs [<target>] [--base <ref>]');
    out('       node gate.cjs [<target>] --facts');
    return 2;
  }

  try {
    const root = checkoutRoot(path.resolve(positional[0] || process.cwd()));
    // The facts steer a review. Where there is nothing to review they would only invite work
    // (the accessibility-tests question, say) on a change that has no UI in it.
    if (factsOnly || printChanges(out, root, changes(root, base)) === 'REVIEW') printFacts(out, facts(root));
    return 0;
  } catch (err) {
    if (!(err instanceof Problem)) throw err;
    out(`ERROR: ${err.message}`);
    return 2;
  }
}

if (require.main === module) process.exitCode = run(process.argv.slice(2));

module.exports = { run, classify, facts };
