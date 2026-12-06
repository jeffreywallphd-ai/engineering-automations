# Dependency Radar (prototype)

A web app that flags which downstream tasks may be affected when a task is delayed. Each alert explains the dependency chain behind it.
It recommends only: owners confirm the impact and approve any schedule change.

## Run it
Double-click `index.html`. No install or server is needed; the sample data is bundled in `data.js`.

To serve it instead (from the `BA5200 - P4` folder):
```
python -m http.server 8765 --directory dependency-radar
```
Then open http://localhost:8765.

### What you need
| Task | Needs |
|---|---|
| Use the app | A current desktop or mobile browser. Nothing else. |
| Load a different workbook in the app | Internet once, to fetch the spreadsheet reader (SheetJS 0.18.5 from cdnjs). |
| Rebuild `data.js` from the workbook | Python 3 with `openpyxl` (`pip install openpyxl`). |
| Run the engine tests | Node.js (any current version). |

The full requirements, with priorities and status, are in `../requirements.md`.

## Navigation (Jira-style)
The left sidebar has two groups. **Planning** is the project views; **Dependency Radar** is the add-on.

**Planning**
- **Board**: task cards in To do / In progress / Done columns. A delayed task stays in its normal column (In progress once started) but the whole card is tinted red, with a small flag and the message, for example `Delayed: finishes 8 workdays late (May 24)`. Each card shows the stage tag, the impact badge (`Simulated +8d`, `+8d slip`, `Absorbed`), links in/out (`2↑ 1↓`), the forecast finish (red if it moves) and the assignee avatar. Hover a card to outline the task it waits on ("blocks it") and the tasks that wait on it ("waits on it"). You can group the board by stage or team; each lane collapses. Drag a card to another column (To do / In progress / Done) to change its status, or change it from the status picker at the top of the task panel. **Reset all to To do** moves every task back to To do, and **Restore statuses** undoes all status changes. Status changes are saved in this browser only; the workbook is not edited, and the Test scenarios page always scores against the workbook as it is.
- **Legend**: a strip above the Board explains the red delayed cards, the coloured left edges (simulated delay, will slip, absorbed by slack) and the link counts.
- **Timeline**: forecast bars against baseline bars, grouped by stage.
- **List**: a table of all tasks, plus every dependency with its handoff.

**Dependency Radar**
- **Impact analysis**: enter delays, choose a delay set, or load a test scenario. You get the alerts with their dependency chains, KPIs, and the notifications sent to each owner.
- **Data checks**: schedule problems that can hide or fake an impact.
- **Test scenarios**: scores the engine against the workbook's answer key.
- **Notifications**: the inbox of notifications sent to task owners. See *Notifications* below.

**Everywhere**
- **Task detail panel**: click any card, row, chip or task ID to open it. It shows the task's impact and why, any data checks, a **Simulate delay** form, details, the description, and **Is blocked by** / **Blocks** lists with the handoff behind each link.
- **Delay options and the simulation bar**: the app opens with every task on schedule; nothing is delayed until you add a delay. The bar at the top of every view has **Try a delay:** buttons: **On schedule**, **Development delays** (tasks 13, 15 and 17), **Launch-phase delays** (tasks 16, 22 and 24) and **Go/no-go slip (hidden dependency)** (task 21, whose impact on task 23 is recorded only in Notes; turn on "Also use dependencies found in task Notes" on Impact analysis to catch it). Choosing an option flags those tasks as delayed in red, with the owner's reason, and runs the impact analysis. You can also add delays by hand from any task. The options come from the workbook's **Delay Sets** sheet.
- **Filters** (Board, Timeline, List): search, owner avatars, team, and "Only affected tasks".
- **Shortcuts**: `/` searches, `Esc` closes the panel, `Enter` or `Space` opens a focused card or row, and the browser back button works because each view and open task has its own URL (for example `#/board/15`).

## Notifications
Every time a simulated delay affects downstream tasks, the owner of each affected task is sent a notification automatically; there is no button to press. This happens when you pick a delay option, add or remove a delay, load a test scenario, or change the Notes setting. Notifications are sent only when the delays change, so choosing the same delay option twice in a row does not send duplicates. Each notification says what is delayed, which of the owner's tasks are affected, by how much, and the dependency chain. The same messages are shown under *Notifications sent to owners* on Impact analysis, with a **Copy message** button.
- The **Notifications** page (sidebar, or the bell at the top right) lists them newest first. The bell and sidebar show the unread count; opening a notification marks it read.
- Filter by owner or to unread only, mark read or unread, delete one, or delete all.
- Notifications are saved in this browser for the loaded workbook (up to 200). Nothing is sent outside the app.
- **Why not email?** In production these notifications should be emailed through a mail server; there wasn't enough time to build that into the prototype, so they are delivered to an in-app inbox instead.

## Changing the data
- **Quick:** click **Load workbook (.xlsx)** and pick a workbook with the same sheets. This needs internet once to load the spreadsheet reader. The file is read in the browser and never uploaded. **Reset to sample data** goes back to the bundled workbook and clears status changes, after asking you to confirm.
- **Make it the default:** edit `../Example Data - Dependency Radar.xlsx`, then run `python export_data.py` (or `python export_data.py path/to/other.xlsx`) to rebuild `data.js`. The Scenarios and Scenario Detail sheets (the answer key) do not update themselves, so change them by hand to match any schedule edits.

## Files
| File | Purpose |
|---|---|
| `engine.js` | Impact logic: workday math, forward-pass forecast, driving-path explanations, data checks, scoring |
| `app.js` | UI |
| `data.js` | Bundled sample data (generated) |
| `export_data.py` | Workbook → `data.js` |
| `test_engine.js` | `node test_engine.js` prints scenario scores and checks the explanation chains against the key |
| `index.html`, `styles.css` | Page shell and styles (light and dark, following the system setting) |

## Expected test result
`node test_engine.js` on the bundled data should show:
- Predecessor IDs only: scenarios 1–6, 8 and 9 Pass; scenario 7 Partial (the planted Notes-only dependency 21 → 23 is the expected miss).
- With Notes dependencies: all 9 Pass, with every expected slip matching (62 answer-key rows).
- Explanation chains: 58 match the key; the 3 differences are the expected scenario 7 rows.

## How impacts are computed
- Workdays are Mon–Fri (holidays ignored); all links are finish-to-start with no lag.
- A delayed task's new finish date is pushed through its successors. A task never starts before its baseline start, so slack can absorb a delay.
- Completed tasks keep their actual dates, and started tasks keep their actual start.
- When several delays combine, a task slips by its latest predecessor, not the sum of the delays.
- Dependencies written only in task Notes are ignored unless you turn on "Also use dependencies found in task Notes".
- **Will slip**: the task's finish moves. **Absorbed by slack**: the task is downstream, but its slack absorbs the delay, so its finish does not move.
- The explanation follows the *driving* chain: at each step, the predecessor that is actually holding the task up.
