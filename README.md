# Canvas Notes

Notes on a near-infinite canvas. Click anywhere and write Markdown, put notes into groups, write
code as in an IDE, and embed live HTML files. It runs on your own computer, and every page is a
plain `.md` file in a folder of yours. No account, no cloud, nothing to build.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/canvas-light.png">
  <img src="docs/images/canvas-dark.png" alt="A page with three groups of notes: text with a task list, a chart from an embedded HTML file, a formula, and a block of Python code">
</picture>

- **A canvas, not a list.** Boxes go wherever you put them. They snap to each other with guide
  lines, and you can align, color, group, fold, undo.
- **Markdown as you know it**, with code, tables, task lists, math, images and `[[links]]`.
- **A real code editor** in every note: type ` ``` ` and write Python with completion, smart
  indentation and bracket matching.
- **Your files.** Open the same folder in Obsidian or any editor. Nothing is locked in.
- **On your phone too**, through your own computer. See [Open it on your phone](#open-it-on-your-phone).

## Install

There are two ways. Both take a few minutes.

### With Node.js (Mac, Windows, Linux)

1. Install [Node.js](https://nodejs.org), version 18 or later. There is nothing else to install.
2. Get Canvas Notes, and start it:

   ```sh
   git clone https://github.com/dok9612/canva_notes.git
   cd canva_notes
   node server.js --open
   ```

   No git? Choose **Code > Download ZIP** at the top of this page, and unzip it.

Your browser opens <http://127.0.0.1:4747/>. Leave the Terminal window open while you use the app,
and press Ctrl+C there to stop it. On a Mac you can also double-click `start.command`. (If macOS
refuses to open it, choose **Open Anyway** in System Settings > Privacy & Security.)

Your notes are saved in `Documents/Canvas Notes` in your home folder. For another folder:
`node server.js --open --vault "/path/to/folder"`

**To update:** `git pull`, then start it again. Your notes are not in this folder, so they stay as
they are.

### With Docker

You need only Docker: [Docker Desktop](https://docs.docker.com/desktop/) on a Mac or on Windows,
[Docker Engine](https://docs.docker.com/engine/install/) on Linux.

```sh
git clone https://github.com/dok9612/canva_notes.git
cd canva_notes
docker compose up -d
```

Open <http://localhost:4747>. Your notes are plain Markdown files in the folder `notes`, next to
`compose.yaml`. Only this computer can open the app.

- **Stop it:** `docker compose down`. Your notes stay.
- **Update it:** `git pull`, then `docker compose up -d --build`.
- **Use another folder or port, or set a password:** `cp .env.example .env`, edit `.env`, then run
  `docker compose up -d` again.
- **On Linux**, if `id -u` does not say 1000, put your own numbers in `.env` as `PUID` and `PGID`.

More settings, and help when something goes wrong: [docs/docker.md](docs/docker.md).

### Open it on your phone

[Tailscale](https://tailscale.com) connects your phone to your computer, encrypted, wherever you
are. Your notes stay on your computer, and nothing is put on the public internet. The free plan is
enough.

1. Install Tailscale on your computer and sign in. Then open its
   [DNS page](https://console.tailscale.com/admin/dns) and press Enable HTTPS.
2. Start Canvas Notes, and run `scripts/phone.sh`. It says what it will do, asks, and shows the
   address and a QR code.
3. Install Tailscale on your iPhone or Android phone, sign in to the same account, and scan the code.
4. Keep it at hand: **Share > Add to Home Screen** on an iPhone, **the menu > Add to Home screen**
   on Android.

Your computer has to be on, with Canvas Notes running. `scripts/phone.sh status` shows whether the
address is on, and `scripts/phone.sh off` turns it off. On Windows, run `tailscale serve --bg 4747`
instead.

If other people use your Tailscale network, [set a password](#password) first. Don't use
`tailscale funnel`: it opens the address to the whole internet.

Everything in Docker, and help when something goes wrong: [docs/tailscale.md](docs/tailscale.md).

## Using it

| To do this | Do this |
| --- | --- |
| Write | Click any empty spot and type. Click away, or press Escape, and it is rendered. Click it again to edit. |
| Move a box | Point at it, and drag the grip above it. It snaps to the boxes around it: dotted lines show what lines up, arrows show equal gaps. Hold Option (Alt) to place it freely. Escape puts it back. |
| Resize | Drag any side or corner. Shift on a corner keeps the proportions. Double-click the top or bottom edge of a text box to fit it to its text. |
| Color the edge | The ⋯ menu of a box: nine colors, and a solid, dashed or dotted line, or no edge at all. |
| Group notes | **Add group**, or select some boxes and press Cmd+G. Drag notes in and out. Click the title to rename it, and the arrow to fold it. **Ungroup** keeps the notes; deleting the group deletes them too. |
| Select several | Hold Shift, Cmd or Ctrl and drag a rectangle over them, or click them one by one. Drag one to move them all. With two or more you can align them, with three or more space them evenly. |
| Get around | Scroll, or drag empty canvas. The page grows to the right and down. |
| Zoom | Pinch, or Cmd+scroll, or Cmd+plus and minus. Cmd+0 goes back to 100%. Pinch or Cmd+scroll over an embedded file zooms only that file. |
| Add an image | Drop it on the page, or paste it. |
| Embed a web page | Drop a `.html` file on the page, or paste the file or its source. It runs in the box. |
| Paste text | Text copied from another app becomes Markdown: headings, lists, tables, code and math stay. |
| Link pages | Type `[[Page name]]`. A link to a page that does not exist yet creates it. |
| Undo | Cmd+Z, or the arrow in the top bar. Each page remembers its last 200 steps while the window is open. |

On Windows and Linux, use Ctrl where it says Cmd.

<img src="docs/images/guides.png" width="792" alt="Three notes in a row, Spring, Summer and Autumn. Autumn is being dragged: dotted lines show that it lines up with the others, and arrows show that the gaps are equal.">

### Writing

Markdown: headings, lists, task lists (tick them without editing), tables, quotes, code with
colors and a copy button, math (`$x^2$`, `$$…$$`), `==highlight==`, `[[links]]`, `![[image.png]]`
and simple HTML.

The editor does its part:

- **Code.** Type three backticks and you are inside a Python block, with the closing line already
  there. Type `js` and press Enter right after them for another language, or click the language
  above the block. Indentation, brackets, quotes and comments work as in an IDE. In Python you get
  suggestions that know what a variable is: after `nums = []`, `nums.` offers what a list can do.
- **Lists.** Enter makes the next item, with its number or an empty checkbox. Tab and Shift+Tab move
  items in and out, and the numbers stay right.
- **Links.** `[[` suggests your pages. Paste a web address over selected words and they become a link.
- **Several cursors.** Hold Option and click, or press Cmd+D to add the next place with the same word.

<img src="docs/images/editor.png" width="488" alt="A block of Python being written in a note. After “stiffness.” a list of suggestions shows what a Python list can do: append, pop, sort, extend, insert and more.">

The default language, suggestions, closing brackets and line numbers can be set in Settings.

The gear at the foot of the sidebar opens **Settings**: a dark or light theme or the one of your
device, snapping, the edges of boxes, and the editor.

### Pages, folders, search

- **Pages** are listed at the side. The title at the top is also where you rename the open page. The
  ⋯ menu of a page, or a right-click, has the rest: duplicate, move, export, delete.
- **Folders** can be nested three deep. Drag pages and folders to reorder them, or into another folder.
- **Search** (Cmd+K) looks in the names and in the text of all pages, and takes you to the box.
- **Links.** `[[Name]]` opens the page with that name outside all folders, or else the nearest one.
  `[[Folder/Name]]` opens exactly that one. Links keep working when you rename or move a page.
- **The trash** is at the foot of the sidebar. Deleted pages stay there until you empty it.

### Shortcuts

On Windows and Linux, Cmd is Ctrl and Option is Alt.

| On the canvas | |
| --- | --- |
| Cmd+Z, Shift+Cmd+Z | Undo, redo |
| Cmd+A | Select everything |
| Escape | Clear the selection; during a drag, put everything back |
| Arrow keys | Move the selected boxes (with Shift in small steps) |
| Delete | Delete the selected boxes |
| Cmd+D | Duplicate |
| Cmd+C, Cmd+X, Cmd+V | Copy, cut, paste boxes, also to another page |
| Cmd+G | Put the selected boxes in a group |
| Shift+Cmd+E | Next edge style |
| Cmd+plus, Cmd+minus, Cmd+0 | Zoom |

| Pages | |
| --- | --- |
| Cmd+K or Cmd+P | Search |
| Cmd+\\ | Hide or show the sidebar |
| F2, Delete | Rename, delete the page or folder that has the focus in the sidebar |
| Option+Up, Option+Down | Move it |

**Without a mouse:** Tab goes from box to box, and Enter opens the one you are at. On the grip above a
box, the arrow keys move it, Space selects it and Delete deletes it. **Move or resize…** in its ⋯ menu
does the rest.

| While writing | |
| --- | --- |
| Cmd+Enter or Escape | Finish |
| Cmd+B, Cmd+I, Cmd+E, Shift+Cmd+X | Bold, italic, code, strikethrough |
| Cmd+K | Link |
| Enter, Shift+Enter | Next item or indented line; a new line inside the item |
| Tab, Shift+Tab | Move an item, the selected lines or code in or out. Tab also takes a suggestion |
| Ctrl+Space | Suggestions |
| Cmd+/ | Comment on or off |
| Option+Up, Option+Down | Move the line. With Shift: copy it |
| Shift+Cmd+K | Delete the line |
| Cmd+D | Select the next place with the same word |
| Option+click, Option+Cmd+Up or Down | Another cursor |
| Shift+Option+drag | Select a column |

### On a phone

- **Boxes:** tap one to pick it, and once more to edit it. A long press opens its menu.
- **New box:** double-tap an empty spot, or use the + button.
- **Around the page:** one finger scrolls, two fingers zoom and move. **Fit to screen** is in the …
  menu at the top.
- **Several boxes:** hold an empty spot, then drag.
- **Embedded files:** tap one to use it, and **Done** to go back to the canvas.

### On two devices at once

What you change on one device appears on the others within about a second, also on the same page.

If the connection goes, keep writing on the page that is open. The browser keeps your changes and
saves them when your computer can be reached again. (Clearing the browser's data before that would
delete them.) Opening the app or another page does need the connection: there is no offline mode.

If two devices changed different notes, or different lines of one note, the changes simply come
together. If they changed the same line, the second version appears beside the note as **Other
version**: use it, keep both, or delete it. A page that was deleted on one device while you were
writing on it on another comes back with what you wrote.

## Import and export

The arrows at the foot of the sidebar open **Import and export**.

- **Export** everything, a folder or a page as a `.zip`, a page as `.md`, or print it or save it as a
  PDF. An export never holds the trash, the password or your settings.
- **Import** a `.zip` from Canvas Notes, a zipped Obsidian vault or another folder of Markdown files,
  or single `.md` and `.txt` files, up to 4 GB each. Pictures go to `assets`, and links are adjusted.
  You can also drop a `.zip` anywhere on the app, or notes on a folder in the sidebar.
- **If a name is taken**, both pages are kept, unless you choose to skip the new one or to replace
  yours. Then your old page goes to the trash.

## Password

Without a password, Canvas Notes answers only to this computer, and to your own Tailscale network if
you set that up. To ask for a password everywhere:

```sh
node server.js --set-password
```

It asks for one twice (at least 8 characters). If Canvas Notes is running, it takes over the password
within seconds, and every device has to sign in again. **Sign out** is in Settings.
`node server.js --clear-password` removes it. In Docker, set `NOTES_PASSWORD` in `.env`.

After five wrong tries a visitor has to wait a minute, and longer each time after that.

## Where your notes are

```
Canvas Notes/
  Welcome.md            one file for each page
  Work/Ideas.md         folders are folders
  assets/               images and HTML files that you added
  .trash/               what you deleted
  .canvas-notes/        the order of the pages, your settings, the password (scrambled)
```

A page is ordinary Markdown. Each box starts with a comment that says where it is, so the file still
reads well in any editor:

```markdown
<!-- box id=k3f9 x=80 y=120 w=480 color=blue -->
# A heading
Some text.

<!-- box id=p2 x=640 y=120 w=600 h=400 zoom=1.25 type=html -->
![[assets/demo.html]]

<!-- box id=g1 x=60 y=60 w=560 h=400 type=group title="Sprint ideas" color=green -->
```

| Attribute | Meaning |
| --- | --- |
| `id` | A name for the box, unique on the page |
| `x`, `y`, `w`, `h` | Place and size. A text box without `h` is as tall as its text |
| `type` | `html` for an embedded file, `group` for a group; nothing for text |
| `group` | The id of the group the box is in |
| `color` | `gray red orange yellow green teal blue purple pink` |
| `border` | `none solid dashed dotted` |
| `title`, `collapsed=1` | The title of a group, and whether it is folded |
| `zoom` | The zoom of an embedded file |
| `conflict` | The id of the note that this one is the other version of |

You can edit these files in another app while Canvas Notes is open. The page follows. A `.md` file
without such comments opens as one text box.

**Back up** this folder as you would any other. When you share your notes, or keep them in Git, leave
`.canvas-notes` out: with it, somebody could sign in without the password.

## Options

| Option | Environment | |
| --- | --- | --- |
| `--open` | | Open the browser |
| `--vault <folder>` | `NOTES_DIR` | The notes folder. Default: `Documents/Canvas Notes` |
| `--port <number>` | `PORT` | Default 4747, or the next free port |
| `--strict-port` | `STRICT_PORT=1` | That port or none |
| `--host <address>` | `HOST` | The address to listen on. Default `127.0.0.1`: only this computer |
| `--allow-host <name>` | `ALLOWED_HOSTS` | Another name that the app may be opened under, for example behind a proxy of your own |
| `--no-tailscale` | `ALLOW_TAILSCALE=0` | Refuse `*.ts.net` names |
| `--set-password`, `--clear-password` | `NOTES_PASSWORD` | See [Password](#password) |

## Safety

- Canvas Notes listens only on your own computer unless you change that, and it refuses requests that
  come from other websites.
- Embedded HTML files run their scripts in a sandbox. They cannot read your notes, change anything or
  act as the app. They can load scripts, styles and pictures that lie in the notes folder, and reach
  the internet as any web page can. So embed only files you trust.
- HTML inside a note is cleaned before it is shown. A picture from another website is loaded from
  there, so its owner can see that the note was opened.
- The app itself loads nothing from the internet, and sends nothing to anybody.
- Deleted pages go to the trash. Saves are written to a new file first, so a crash does not leave half
  a note.

Found a security problem? Please open an issue that only says so, without the details, so that they
can be sorted out in private first.

## With Claude Duet, on a Mac

[duet-clip](https://github.com/dok9612/duet-clip) is a small menu bar app that goes with Canvas
Notes. It starts Canvas Notes when you log in, and puts the HTML files that Claude Duet makes on your
clipboard, so one Cmd+V embeds them.

## Working on it

No build step: the server is `server.js` and `lib/`, the app is plain JavaScript modules in
`public/js/`, and the libraries are single files in `public/vendor/`.

```sh
npm run test:unit                                             # the server, and what needs no browser
npm i --no-save playwright && npx playwright install chromium  # once, for the browser tests
npm run test:ui                                               # every feature, in a real browser
```

The tests use temporary notes folders and never touch yours. `node test/run-ui.js groups snap` runs
only those two, and `SHOTS=/some/folder` saves pictures.

## License

[MIT](LICENSE). The libraries it comes with, and their licenses, are in
[THIRD_PARTY.md](THIRD_PARTY.md).
