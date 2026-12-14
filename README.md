# scheduling-and-tables

A small personal task board. It keeps two tables, Stories and Projects, in one
local web page, with a Now tab that shows the items marked Active or Monitor. The data
is a single JSON file on disk. There are no dependencies: it needs Node 24 or
later and nothing else.

The server runs only on `127.0.0.1` (default port 47821). It exits by itself
about 5 to 10 seconds after the page is closed. If the close signal is lost
(for example the browser crashes), it exits after about 60 to 65 seconds.

## Start it

- Double-click the `Task Board.lnk` shortcut. It runs `launcher.js`, starts the
  server if it is not already running, and opens the page.
- Or run `npm start` in this folder (the same `launcher.js`).

To create the shortcut in a folder of your choice:

```powershell
pwsh -File scripts/create-shortcut.ps1 -Destination C:\path\to\folder
```

It prints the path of the `Task Board.lnk` it created.

If the browser puts the board tab to sleep (Edge sleeping tabs, Chrome Memory
Saver, Firefox tab unloading), the page stops polling and the server exits after
about a minute. When the tab wakes, the page shows "Server stopped — run the Task
Board shortcut". Run the shortcut again: it starts a new server and opens the
board in a new tab. The old tab recovers by itself only if the new server gets
the same port (it keeps polling and the banner clears); otherwise close it and
use the new tab.

## Using the page

- The Now, Stories and Projects tabs are switched by the icons at the bottom.
- Click a cell to edit it. Status and Focus are dropdowns.
- `+ Add row` adds an item. The `×` button archives one (nothing is deleted).
- If a text edit cannot be saved, the red banner shows what you typed so you
  can copy it.
- If `data/tasks.json` is changed on disk, for example by hand, the page shows
  the change within about 2 seconds.

## Data

Everything lives in `data/`:

| Path | What |
| --- | --- |
| `data/tasks.json` | The tasks. Created empty on first start. |
| `data/backups/` | Backups of the file, newest 50 kept. |
| `data/config.json` | Optional settings (see below). |
| `data/tasks.example.json` | Example of the format, with made-up items. |

`tasks.json` holds `{ "schemaVersion": 1, "items": [...] }`. Each item has these
keys: `id`, `table`, `ref`, `title`, `status`, `focus`, `nextStep`, `links`,
`notes`, `created`, `updated`, `archived`. See `data/tasks.example.json`.

- `id`: 6 characters, `a-z` and `0-9`, unique in the file.
- `table`: `stories` or `projects`.
- `status`: `todo`, `in_progress`, `waiting`, `blocked` or `done`.
- `focus`: `none`, `active` or `monitor`.
- `created` and `updated`: UTC ISO timestamps, for example
  `2026-12-01T09:00:00.000Z`.
- `archived`: `true` or `false`.

Nothing under `data/` is committed, except `data/tasks.example.json`
(see `.gitignore`). Keep real task data out of the repository.

## Config

To override defaults, create `data/config.json` with only the keys you want to
change. The defaults are in `server/config.js`:

| Key | Default | Meaning |
| --- | --- | --- |
| `port` | `47821` | First port to try. |
| `portTries` | `10` | How many ports to try, counting up from `port`. |
| `pollMs` | `2000` | How often the data file is checked for changes. |
| `heartbeatMs` | `60000` | How long without a page heartbeat before the server counts it as gone. |
| `byeGraceMs` | `5000` | Grace period after the page says it is closing. |
| `startupGraceMs` | `120000` | How long the server waits for the first page to connect. |
| `tickMs` | `5000` | How often the server checks for idle shutdown. |
| `staleDays` | `7` | Days without an update before an item counts as stale. |
| `backupKeep` | `50` | Number of backups kept. |
| `maxClients` | `100` | Maximum connected pages. |
| `browser` | `null` | Path to a browser executable to open the page with; `null` uses the default browser. |

Unknown keys, or values of the wrong type, are ignored and noted in the log.
The file is read only when the server starts, so restart the server after
changing it. Keep `pollMs` well below `heartbeatMs`: the page's polling is its
heartbeat.
Logs are written to `logs/` (not committed).

## Tests

```
npm test
```

This uses the built-in Node test runner. It includes a memory soak test that
takes about 20 seconds.
