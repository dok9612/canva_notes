# Canvas Notes

Local notes on a near-infinite canvas. Click anywhere to start a text box, write
Markdown, drop in images, and embed live HTML files. Every page is a plain `.md`
file in a folder on your Mac.

## Start

You need [Node.js](https://nodejs.org) 18 or newer. Nothing else to install.

- Double-click `start.command` in Finder, or
- in Terminal: `node server.js --open`

Your browser opens at `http://127.0.0.1:4747/`. Leave the Terminal window open
while you use the app; press Ctrl+C there to stop it.

The first time you double-click `start.command`, macOS may refuse because the
file was downloaded. Right-click it, choose Open, then Open again.

Notes are saved in `~/Documents/Canvas Notes`. To use another folder:

    node server.js --open --vault "/path/to/folder"

Other options: `--port 5000` (default 4747; the next free port is used if taken).

**Or let duet-clip run it.** With `~/github/duet-clip` installed, Canvas Notes starts
at login, and the clipboard icon in the menu bar has **Open Canvas Notes**. No Terminal
window needed. See that folder's README.

## Using it

| To do this | Do this |
| --- | --- |
| Write | Click any empty spot and type. Click away (or press Escape) to render. |
| Edit | Click a rendered box. |
| Move a box | Hover it and drag the grip above it. Arrow keys work when the grip has focus. |
| Resize | Drag a text box's right edge, or an embed's bottom-right corner. |
| Get around | Scroll in any direction; the page grows right and down. Drag empty canvas with the mouse to pan. |
| Add an image | Drop it on the page, or paste it while editing a box. |
| Embed HTML | Drop a `.html` file on the page, use Add file, or copy the file in Finder (or another app) and press Cmd+V on the page. Pasting the source of a whole HTML page works too. |
| Paste text | Copy formatted text in any app and press Cmd+V on the page: it lands as a Markdown text box where the pointer is. Dragging text in does the same at the drop point. |
| Zoom the canvas | Pinch, Cmd+scroll, or Cmd+plus / minus / 0 anywhere on the page but over an embedded file. Everything on the canvas grows or shrinks together around the pointer; the sidebar and the bar above stay as they are. The − 100% + buttons at the top do the same; click the percentage to go back to 100%. Each page keeps its own zoom in this browser (it is not written into the page file). |
| Zoom an embed | Pinch, Cmd+scroll, or Cmd+plus / minus / 0 over an embedded file zooms it the way Chrome zooms a page; the box stays the same size. The zoom is saved with the page. A badge shows it when it is not 100%; click the badge to go back. |
| Link pages | Type `[[Page name]]`. Clicking a link to a page that does not exist creates it. |
| Page actions | The ⋯ button next to a page (or right-click): rename, move, delete. |

Pasted text keeps its formatting as Markdown: headings, bold, italic, strikethrough,
links, lists (nested and numbered), task lists, code (inline and blocks), tables,
quotes and KaTeX math. Text copied from a native Mac app such as Claude Duet
arrives as rich text; it is converted the same way. Paste into a box you are
editing and the converted Markdown goes in at the cursor. Paste an HTML file
into a new, empty box and the box becomes the embed.

For HTML files made in Claude Duet, `~/github/duet-clip` puts the file on the
clipboard as soon as Duet saves, downloads or copies it, so Cmd+V is all that's left.

Markdown support: headings, lists, task lists (tick them without editing), tables,
code blocks with syntax highlighting and a copy button, math (`$x^2$`, `$$…$$`,
`\(…\)`, `\[…\]`), `==highlight==`, `[[wikilinks]]`, `![[image.png]]`, and inline HTML.

In the editor: Tab indents, Enter continues a list, Cmd+B and Cmd+I make bold and italic.

## Settings

The gear at the bottom of the sidebar opens Settings.

- **Appearance**: Dark (the default), Light, or Match my Mac.
- **Show embedded HTML files in this theme too** (on by default): an embedded
  file that has its own dark and light styles (`prefers-color-scheme`) is shown
  in the app's theme. Files without such styles are shown as written. The file
  on disk is never changed; the server adjusts the copy it sends to the embed.

Settings are saved in the notes folder, in `.canvas-notes/settings.json`.

## Where things are stored

    Canvas Notes/
      Welcome.md            one file per page
      assets/               images and HTML files you dropped in
      .trash/               deleted pages (delete from here to remove for good)
      .canvas-notes/        the order of pages in the sidebar, and your settings

A page file is ordinary Markdown. Each box starts with a comment line that holds
its position, so the file still reads well in Obsidian or any editor:

    <!-- box id=k3f9 x=80 y=120 w=480 -->
    # A heading
    Some text.

    <!-- box id=p2 x=640 y=120 w=600 h=400 zoom=1.25 type=html -->
    ![[assets/demo.html]]

`zoom` is left out when an embed is at 100%.

You can edit these files in another app while Canvas Notes is open; the page
updates when the file changes (unless you have unsaved edits in the app). A plain
`.md` file with no box lines opens as one text box.

## Safety

- The server listens only on this computer (`127.0.0.1`) and refuses requests
  from other websites.
- Embedded HTML files run their scripts in a sandbox with no access to the app,
  your notes, or the notes API. They can still reach the internet, as any web
  page can.
- HTML typed inside a note is sanitized before it is shown.

## Checking it works

`test/e2e.js` drives the app in a real browser and checks every feature. It needs
Playwright, which the app itself does not: `npm i -D playwright && npx playwright
install chromium`, then `npm test`. If Playwright is installed elsewhere, point
`NODE_PATH` at the `node_modules` folder that holds it. Set `SHOTS=/some/folder`
to also save screenshots.

## Bundled libraries

In `public/vendor/`: markdown-it 14.3.3 (MIT), highlight.js 11.12.0 (BSD-3-Clause),
KaTeX 0.16.47 (MIT), DOMPurify 3.5.1 (MPL-2.0 OR Apache-2.0; loaded only in browsers
without the built-in Sanitizer API).
