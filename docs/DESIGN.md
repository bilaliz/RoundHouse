# How RoundHouse looks

A railway roundhouse is where engines stand in stalls around a turntable, ready to be sent out. The look comes from there: signal lamps, sidings and stock colours, railway-sign lettering, and lists set like a timetable. It should feel like a well-made tool someone uses all day, not like a landing page.

## Colour

Every colour is a variable at the top of `public/app.css`, and every theme sets all of them (see Themes below). Never write a colour in a page's own style file: no hex, no `rgba()`, no `white`. A softer or stronger one is `color-mix()` of two variables.

| Variable | Job |
|---|---|
| `--bg`, `--surface`, `--surface-2`, `--surface-3` | The ground, a list or panel on it, a hovered row or inset, a filled neutral |
| `--text`, `--text-2`, `--text-3` | What you came to read, supporting words, column headings and hints |
| `--accent`, `--accent-press`, `--accent-soft`, `--on-accent` | What can be pressed, and what is chosen. Nothing else. Pressed or pointed at; a faint fill; text on it |
| `--green`, `--amber`, `--red` | Works, needs care, failed. Always beside a word, never colour alone |
| `--on-red` | Text on a red button. White is not readable on every red |
| `--yard` and its family | The colour field: the sidebar and what is running. No other page area is a colour field |
| `--yard-lit`, `--yard-hot` | On the yard: running right now; nearly full |
| `--c1` … `--c5` | Chart series, in this order. The same in every theme |
| `--code-k`, `-s`, `-c`, `-n`, `-f`, `-p` | Code in an answer: keyword, string, comment, number, function, property |
| `--log-bg`, `--log-text` | A log, dark in light and dark alike |
| `--scrim`; `--shade`, `--on-shade` | Dims the page behind a dialog; a dark patch on a picture, and what is written on it |
| `--line`, `--line-strong`, `--shadow-2`, `--shadow-3` | Lines between things, borders of controls; what floats |

An engine's own `tint` is not used for decoration. It may tell engines apart inside a chart.

## Themes

A person can choose light, dark or the computer's own setting, one of nine ready-made themes, or colours of their own (Settings, Appearance). A page, a feature or an engine added later needs to do nothing for this, as long as it keeps to four rules:

1. **Colours only from the variables above**, each for its own job. Text is `--text`, `--text-2` or `--text-3` on `--bg` or a `--surface`; those pairs are readable in every theme. Text on `--accent` is `--on-accent` and on `--red` it is `--on-red`, never white. `--text-2` on `--accent` is nobody's pair, so nobody checked it.
2. **Never `@media (prefers-color-scheme)`**: the person may have chosen otherwise. A variable already has the right value. If a page truly must know, the root has `data-mode="light"` or `"dark"`. A chart drawn by script uses `var(--c1)` in the SVG, not a value it read once.
3. **Corners from `--r-s`, `--r-m`, `--r-l`, letters from `--font`, `--display`, `--mono`.** All of them can change.
4. **Styles in style files.** Text size and spacing are worked out from the style rules, so a size written on an element by script does not follow Compact.

On the sidebar and the yard, `--text`, `--accent`, `--line` and the others mean the yard's own colours, so a part put there is readable without knowing where it is.

How it works, in `public/features/theme-core.js`: a theme is six colours for light and six for dark (sidebar, background, lists and panels, text, buttons and links, running highlight). All the others are worked out from them and moved, hue unchanged, until they can be read: at least 4.5:1, and 7:1 in High contrast. A ready-made theme may set a worked-out colour by hand (`fixed`); in a person's own copy that holds until they change a colour it comes from. The file is loaded in `<head>`, before the style sheet, and sets the variables on the root element from a copy kept in the browser, so nothing is drawn in the wrong colours. RoundHouse keeps the choices (`lib/features/theme.js`), and other open windows follow within two seconds.

- **The first theme in `READY` is the one everybody starts with**: Clear signals, because its blue, orange and state colours can be told apart by colour-blind eyes too. `app.css` holds the same colours.
- **A new ready-made theme** is one entry in `READY`. `test/unit/theme.test.js` measures it in light and dark. Give it a character of its own, not one more accent, and no company's name.
- **A theme may have more than colours**: `display` (its letters for titles and figures, unless the person chose others), `prefers: 'dark'` (the side shown while the person leaves it to the computer) and `rain` (falling code behind the sidebar, `theme-rain.js`). Code rain has all three. Anything that moves can be stood still in Settings, stops when the computer asks for less motion, and stays dim enough behind words to read them.
- **A new colour variable** goes into `derive()`, into both blocks in `app.css` and, if it is text, into `pairs()`. The test says when one is missing.
- **A shared theme is data.** Only known names and `#rrggbb` are taken; anything else is refused. Values reach the page through `style.setProperty` and names as text, never as a style sheet or markup.
- **Text size** is a zoom on the parts of the page (`--zoom`). `theme.js` corrects `vh`, `vw` and the widths in `@media` for it, in every rule there is. What opens beside a button hangs from `body` in a wrapper of its own and is placed in window pixels, as `combo()` does it.
- **Compact** takes a third off the room above and below things. Buttons keep their height.
- **The way back** when the page cannot be read: open the address with `#appearance-reset` and press Enter. The Appearance group itself switches to readable colours while the page's are not.

## Lettering

- `--display` (Bahnschrift, or DIN on a Mac) is for page titles, section titles and figures worth comparing. Everything else is `--font`. `--mono` is only for text a person may copy or type: addresses, paths, commands, flags.
- Five sizes: 12, 14, 16, 20 and 32. 14 is the size of the app. 12 is for column headings, units and side notes, never for something a person must read to decide.
- Three weights: 400, 500, 600.
- Sentence case everywhere. No capitals for labels, no spaced-out letters.

## Space and shape

- Steps of 4: 4, 8, 12, 16, 24, 32, 48. Tight inside a group, wide between groups.
- Radius 6 on controls, 8 on a panel or list. Circles only for status dots and switches.
- One 1px line separates; a shadow only lifts what floats over the page (menu, dialog, sheet).
- A box never sits inside a box. Inside a panel, use a line or space.

## Patterns

**A list of alike things is one table**, with column headings, one line for each thing, and figures lined up on the right in tabular numbers. Not a grid of cards, not a stack of separate boxes, and not a title with a string of facts under it joined by dots. The Home page's model list is the example (`home-row`, `home-cols`). A row can open in place for the details most people do not need.

**Facts are not strung together with middle dots.** Give each its own column, or write a short sentence, or set them apart with space.

**One main button in view.** `btn primary` is the one thing the page is for. A button repeated on each row is outlined, and fills when its row is pointed at. Rare actions go behind "More" or inside the opened row.

**Words before badges.** A state is a dot and a word. Tags, file sizes, versions and dates are plain text. A box round a word means it can be pressed.

**Icons** only where they are faster to find than the word (the sidebar, search, copy, close). Not in front of every heading or button.

**A page opens with** its title, one line saying what it is for, then the thing itself. No introduction panels. Say a thing once: an address or a warning never appears twice on a page.

**An empty place** says what will be here and gives the button that fills it.

**Movement** answers a press or shows work in progress. Nothing fades or slides in by itself. All of it stops under `prefers-reduced-motion`.

**Explanations** (`gl-term`) stay quiet until their row is pointed at.

## Always

Works from 375 wide with no sideways scrolling of the page, by keyboard with a visible focus ring, and in light and dark. Text is at least 4.5:1 on its ground. Things to press are at least 32 high, 40 on a phone.
