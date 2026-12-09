# Flux: what it does for you and what it leaves to you

Read from Flux's own templates and script at version 2.21. Use these in place of a guess about how a prop becomes markup. When one of them decides a finding and the project is on another version, check the template: each is one short file. With no `vendor/` in the checkout, go by this file and say which fact you could not check.

- Free components: `vendor/livewire/flux/stubs/resources/views/flux/<name>`
- Pro components: `vendor/livewire/flux-pro/stubs/resources/views/flux/<name>`. The project facts say whether the project has Pro. A plan or a fix must not reach for a component the project does not have, so look in these two folders, not at a list from memory.
- A copy in the project's own `resources/views/flux/` replaces either one. It is the project's code, and gets every rule when the diff touches it.

## Names and labels

| Element | How it gets its name |
| --- | --- |
| `flux:input`, `flux:textarea`, `flux:select` | The `label` prop renders a visible label. Flux's script ties it to the control when the page loads, so the source has no `for` and `id` pair and needs none. |
| the same, with no `label` (a search box) | `aria-label="..."`. Every attribute except `class` lands on the control itself. |
| `flux:checkbox`, `flux:radio`, `flux:switch` | The `label` prop, the same way. |
| `flux:button` with text | Its text. |
| `flux:button` with only an icon | Nothing by itself: the icon is hidden from assistive technology. Either `aria-label="..."`, which lands on the `<button>`, or `tooltip="..."`: on a button with no text, Flux's script makes the tooltip the button's name, and people who can see the button get told what the icon does. Either one settles it. A review fix adds `aria-label`: a tooltip also changes what people see, which makes it a design choice. |
| `flux:modal` | It cannot be given one from the template. Attributes on `flux:modal` land on its wrapper, and only `class`, `style` and `autofocus` reach the `<dialog>`. Not a finding, and axe has no opinion on the name of a native `<dialog>`. Start the content with a `flux:heading` that has a `level`. |

The `name` attribute comes from `wire:model` without being written.

## Structure

- `flux:heading` renders a `<div>` unless it is given `level` (1 to 4). `size` only changes how it looks. A page whose headings are all `flux:heading` with no `level` has no headings.
- `flux:button` is a `<button type="button">` unless told otherwise, and an `<a>` when it has `href`. `flux:link` is an `<a>`.
- `flux:select` is a native `<select>` unless a `variant` says otherwise. The other variants are Pro.

## Errors

- A field that has `label` or `description` shows its own validation message under the control, announces it to screen readers, and marks the control invalid. Nothing to add.
- A field with neither shows no message at all: `<flux:input wire:model="code" aria-label="Code" />` fails validation without a word. Put `<flux:error name="code" />` where the message should appear.

## Already handled: do not check, do not report

- The focus ring on Flux's controls, and their hover, disabled and invalid styles.
- Keyboard handling inside `flux:dropdown`, `flux:menu` and the Pro pickers.
- `flux:modal` opens as a native modal dialog: focus moves into it, Escape closes it, and the page behind cannot be reached.
- `flux:button` shows it is busy while its `wire:click` or its form's submit is running.
- `flux:toast` is announced without moving focus.

A toast shows only on a page that renders `<flux:toast />`, normally once in the layout. `Flux::toast()` on a page without it does nothing and reports nothing, so check the layout when a change adds a toast call. The component is in the free package.

One thing here still earns a manual QA line, because it depends on how the page uses the component: where focus lands after a modal closes, when what opened it was a menu item or is gone afterwards (a deleted row).

## Dark mode

`@fluxAppearance` in a layout makes Flux follow the person's system. On a dark system it adds `class="dark"` to `<html>`, and every Flux element switches to its dark styles, unless the person chose light. Hand-written markup follows only where it carries `dark:` classes of its own. A layout that hard-codes a light page (`bg-white` on `<body>`) then shows Flux's white labels on a white background.

The project facts report dark mode as `yes` or `yes, in Flux only`. The second is that mismatch across the whole project. Whether to style the app for dark or keep it light is the project's decision: raise it, do not pick.
