# Penguin Diner (דיינר הפינגווינים) — Architecture & Design Plan

## 1. Architecture Overview & Zero-Build Execution
- **Zero-Build Compatibility (`file://` Ready):** All scripts share a single clean global namespace (`window.PD = window.PD || {}`) loaded sequentially via `<script defer src="...">` in `index.html`. No ES module `import`/`export`, bundlers, or external assets are used, guaranteeing instant execution by double-clicking `index.html`.
- **Headless Logic Decoupling & Node Verification:** Core simulation modules (`pathfinding.js`, `shop.js`, `leaderboard.js`, `customers.js`, `waiter.js`, and core state helpers in `game.js`) avoid hard DOM dependencies at load time and expose CommonJS hooks (`if (typeof module !== 'undefined') module.exports = ...`) so `tests/verify_logic.js` can deterministically test pathfinding, state machines, combos, upgrades, economy, and difficulty scaling in Node.js.
- **Game Loop & HiDPI Canvas:** Fixed virtual coordinate space of `1280 × 720` (16:9) scaled dynamically to fit the viewport while multiplying backing-store dimensions by `window.devicePixelRatio` for crisp vector graphics. `requestAnimationFrame` drives `update(dt)` (clamped to `dt <= 0.05s`) and `render(ctx)`.
- **Full Hebrew RTL Interface:** `index.html` runs under `<html lang="he" dir="rtl">` with natural Hebrew strings across all menus, HUD counters, upgrade cards, tutorial toasts, shortcut overlays, and leaderboards.

---

## 2. File Structure & Load Order
```text
Penguin Diner/
├── PLAN.md
├── index.html             # RTL Hebrew shell, HUD, Main Menu, Modals (Shop, Summary, Leaderboard, Help)
├── style.css              # Frost/ice glassmorphism theme, responsive 16:9 stage, RTL animations & badges
├── js/
│   ├── audio.js           # Web Audio API procedural SFX synthesizer & mute controller
│   ├── pathfinding.js     # 32x18 grid definition, 8-way A* search, line-of-sight corner smoothing
│   ├── shop.js            # Upgrade catalog, pricing, stat multipliers, purchase validation
│   ├── leaderboard.js     # localStorage Top 10 manager for Endless & Career modes
│   ├── customers.js       # Customer FSM, 4 archetypes, 4 dishes, patience & Food Critic buff logic
│   ├── waiter.js          # Ice-skating kinematics, 2->3 tray inventory, 5-slot Smart Action Queue
│   ├── renderer.js        # Procedural Canvas 2D penguins, food icons, ice rink, steam, popups, keycaps
│   └── game.js            # Mode rules (Career/Endless), Rush Hour, Combos, Mouse/Touch & Keyboard input
└── tests/
    └── verify_logic.js    # Standalone Node.js unit & integration verification script
```

---

## 3. Ice Rink Layout & A* Grid Pathfinding (`js/pathfinding.js`)
- **Grid Geometry:** `32 × 18` tiles (`40 × 40 px` each = `1280 × 720` virtual canvas).
- **Spatial Zones:**
  - **Entrance & Waiting Queue (Left, cols `1–3`, rows `5–12`):** Up to **4 waiting spots** with visual queue markers and an unlockable Waiting Area TV/Music prop.
  - **Kitchen Serving Counter (Top, cols `9–22`, rows `1–2`):** **4 dish slots** (`Q`, `W`, `E`, `R`) displaying cooking progress bars above the counter and steaming ready plates; dedicated walkable service strip at row `3`.
  - **6 Dining Tables (Center Rink, 3×2 grid):**
    - Top row: **Table 1** `(col 9, row 7)`, **Table 2** `(col 16, row 7)`, **Table 3** `(col 23, row 7)`
    - Bottom row: **Table 4** `(col 9, row 13)`, **Table 5** `(col 16, row 13)`, **Table 6** `(col 23, row 13)`
    - Each table occupies a `2×2` obstacle footprint surrounded by **3-tile-wide walkable ice aisles**, ensuring smooth skating corridors and zero deadlocks. Each table defines an adjacent walkable **service anchor tile**.
  - **Trash Bin (Top-Right near counter, col `26`, row `3`):** Dedicated walkable service tile for discarding unwanted dishes.
- **A* & Smooth Corner-Cutting:**
  - **8-Directional A\*:** Uses octile distance heuristic. Diagonal moves `(dx, dy)` are permitted **only** when both orthogonal neighbor cells `(x + dx, y)` and `(x, y + dy)` are walkable, strictly preventing table-corner clipping.
  - **Path Smoothing + Ice Momentum:** Raw A* tile paths pass through a line-of-sight string-puller (checking padded obstacle clearance) so the penguin glides along natural diagonals. Movement applies ice acceleration and low-friction deceleration (`velocity` steering toward target waypoint) emitting subtle ice-skate trail particles.

---

## 4. State Machines

### A. Customer Finite State Machine (`js/customers.js`)
```text
[WAITING_IN_LINE] ──(Seated at empty table)──> [WALKING_TO_TABLE]
        │                                              │
 (Patience == 0)                                (Arrives at seat)
        ▼                                              ▼
  [ANGRY_EXIT] <──(Patience == 0)── [READY_TO_ORDER] <──(2.2s)── [READING_MENU]
        ▲                                  │
        │                         (Waiter takes order -> Kitchen queues dish)
        │                                  ▼
        └─────────(Patience == 0)── [WAITING_FOR_FOOD]
                                           │
                               (Waiter delivers matching dish)
                                           ▼
                                       [EATING] ──(Finishes meal)──> [LEAVING_TIP] ──(Waiter collects & cleans)──> [CLEAN/EMPTY]
```
- **Patience Drain States:** Drains **only** during `WAITING_IN_LINE`, `READY_TO_ORDER`, and `WAITING_FOR_FOOD`. Visualized via a smooth green → amber → red bar + heart indicator. Reaching `0` triggers an angry squawk, storm-out animation, combo reset, and `-1 Heart` in Endless Mode.
- **4 Dishes:**
  1. `fish` — דג צלוי (Grilled Fish)
  2. `sushi` — סושי קרח (Glacier Sushi)
  3. `soup` — מרק חם (Hot Soup)
  4. `cake` — עוגת דגים (Fish Cake)
- **4 Customer Archetypes:**
  | Archetype | Hebrew Label | Patience Mult | Base Pay + Max Tip | Special Behavior |
  | :--- | :--- | :---: | :---: | :--- |
  | `REGULAR` | רגיל | `1.00x` | `$18 + $8` | Balanced baseline guest |
  | `VIP` | ממהר / VIP | `0.65x` | `$20 + $22` (2x tip) | Gold bow tie; drains fast, pays generously |
  | `RELAXED` | משפחה / רגוע | `1.45x` | `$20 + $10` | Cozy winter scarf; patient, eats `1.35x` slower |
  | `CRITIC` | מבקר מסעדות | `0.80x` | `$25 + $15` (+`$40` bonus) | Appears Day 2+ / Wave 2+; serving above 50% patience grants **+$40 bonus** & **+25% room-wide patience boost** |

### B. Waiter & Smart Action Queue (`js/waiter.js`)
- **Inventory:** Starts with **2 tray slots** (upgradeable to **3 slots** via *מגש משולש*). Each slot holds a prepared dish (`fish`, `sushi`, `soup`, `cake`).
- **Action Queue (Max 5):**
  - Queued items store `{ type, targetId, tileX, tileY, label }` and render numbered cyan rings (`1`–`5`) on the rink.
  - **Context-Aware Table Resolution** (works identically via Mouse Click or `Digit1`–`Digit6`, accounting for already-queued actions):
    1. **Table Empty & Waiting Customer Available:** Queues seating the front waiting customer (`SEAT_TABLE`). *(Also supports traditional click-customer then click-table).*
    2. **Table `READY_TO_ORDER`:** Queues `TAKE_ORDER` (spawns cooking job in first free/queued kitchen slot).
    3. **Table `WAITING_FOR_FOOD`:** Queues `DELIVER_FOOD` (delivers matching dish from waiter's current or en-route picked-up tray).
    4. **Table `LEAVING_TIP`:** Queues `COLLECT_TIP` (collects cash + tip, triggers combo check, cleans table).
  - **Kitchen Slot (`PICKUP_DISH`) & Trash (`DISCARD_DISH`):** Picks up ready dish into free tray slot, or discards oldest/unneeded carried dish at the trash bin.

---

## 5. Economy, Chaining Combos & Upgrade Balance

### Chaining Combos (`js/game.js`)
- Performing consecutive actions of the **same category** (`SEAT`, `ORDER`, `DELIVER`, or `COLLECT`) increments the active combo chain:
  - Chain 2 → **`x1.5`** (`+$5` action bonus / `1.5x` tip multiplier on collection)
  - Chain 3 → **`x2.0`**
  - Chain 4 → **`x2.5`**
  - Chain 5+ → **`x3.0`** (cap)
- Breaking the chain with a different action type resets the streak cleanly to 1; an angry customer walkout resets the streak to 0. Floating Hebrew popups (`קומבו x2!`, `+$36`) animate above the table.

### Upgrade Shop (`js/shop.js`)
| ID & Key | Hebrew Name | Max Lvl | Costs (Lvl 1 / 2 / 3) | Effect per Level |
| :--- | :--- | :---: | :---: | :--- |
| `1` `skates` | גלגיליות קרח | 3 | `$60 / $130 / $220` | `+18%` max skating speed & `+25%` turn responsiveness per level |
| `2` `stove` | שף משודרג | 3 | `$75 / $150 / $250` | `-20%` dish cooking duration per level (`5.0s` → `4.0s` → `3.2s` → `2.5s`) |
| `3` `chairs` | כריות וכיסאות נוחים | 3 | `$65 / $140 / $230` | `-16%` table patience decay rate per level |
| `4` `tv` | מוזיקה וטלוויזיה בתור | 2 | `$80 / $170` | `-22%` entrance queue patience decay rate per level |
| `5` `tray` | מגש משולש | 1 | `$200` | Expands waiter capacity from **2** to **3** carried dishes |

### Career Mode Progression
- **Shift Length:** `95s` on Day 1, scaling `+5s/day` up to `120s` (cap).
- **Rush Hour ("שעת עומס"):** Triggers with `25s` left on the shift clock—plays an upbeat alert chime, flashes a Hebrew banner, and boosts spawn rate by `1.65x` for a thrilling finale before the entrance closes at `0:00` (allowing remaining seated guests to finish or shift to conclude cleanly when timer ends).
- **Daily Targets:** Day 1: `$110`, Day 2: `$190`, Day 3: `$290`, Day `d`: `round(110 + (d - 1) * 95 + (d - 1)^2 * 15)`. Saved automatically to `localStorage` (`pd_career_save_v1`).

---

## 6. Endless Mode Difficulty Scaling Curve
- **Rules:** No shift clock; player starts with **3 Hearts (`3 פסילות`)**. Every angry walkout costs `1 Heart`. Run ends at `0 Hearts`.
- **Smooth Difficulty Index (`D`):**
  $$D(t, s) = 1 + \frac{t}{45} + \frac{s}{14}$$
  where $t$ = elapsed seconds and $s$ = customers served (`Wave = floor(D)` displayed in HUD).
  - **Spawn Interval:** $\max\big(2.4\text{s},\; \frac{7.2\text{s}}{1 + 0.22(D - 1)}\big)$
  - **Patience Decay Multiplier:** $\min\big(2.25,\; 1.0 + 0.11(D - 1)\big)$
  - **Archetype Mix Progression:**
    - Wave 1 ($D < 2$): `72%` Regular, `13%` VIP, `15%` Relaxed, `0%` Critic.
    - Wave 2+ ($D \ge 2$): Critic unlocks at `8%` (scaling up to `18%`), VIP scales up to `32%`, testing prioritization and combo discipline.
- **In-Run Quick Upgrades:** Spent directly from earned cash via the Quick-Buy drawer (`KeyU` + `1..5`, HUD button, or instant `Shift + 1..5`).

---

## 7. Keyboard Shortcut Bindings (`event.code` — Layout-Independent)
All shortcuts inspect `event.code` so Hebrew (`עברית`) and English OS layouts behave identically, and automatically yield whenever an `<input>` (e.g., Leaderboard nickname field) has focus:

| Physical `event.code` | Action |
| :--- | :--- |
| `Digit1` – `Digit6` | Context-aware smart action on **Tables 1–6** (or buy Upgrade 1–5 when Quick-Buy / Shop modal is open) |
| `KeyQ`, `KeyW`, `KeyE`, `KeyR` | Queue dish pickup from **Kitchen Slots 1–4** |
| `KeyT` | Queue discarding carried dish at **Trash Bin** |
| `Backspace` | Clear all pending actions in the Waiter Action Queue |
| `Space` / `KeyP` | Toggle **Pause / Resume** |
| `KeyU` | Toggle **Quick-Buy Upgrade Overlay** (Endless Mode) |
| `ShiftLeft`/`ShiftRight` + `Digit1`–`Digit5` | **Instant mid-run Quick-Buy** of Upgrades 1–5 during Endless gameplay (if affordable) |
| `KeyM` | Toggle Audio **Mute / Unmute** |
| `KeyH` | Toggle Hebrew **Keyboard Shortcut Cheat Sheet** overlay |

---

## 8. Local Leaderboard & Verification Plan
- **Leaderboard (`js/leaderboard.js`):** Separate `localStorage` keys for **Endless Top 10** (sorted by Total Cash Earned; stores Nickname, Cash, Time Survived `MM:SS`, Customers Served, Best Combo, Date) and **Career Top 10** (sorted by Highest Day, tie-broken by Total Cash). Qualifying Endless runs prompt for a Hebrew/English nickname and highlight the newly inserted row.
- **Automated Verification (`tests/verify_logic.js`):** Run via `node tests/verify_logic.js` to assert:
  1. A* pathfinding reaches all 6 table anchors, 4 kitchen slots, entrance queue, and trash bin without clipping obstacle corners.
  2. Waiter Action Queue enforces the 5-action cap, handles 2-slot → 3-slot tray upgrade, and executes context-aware table transitions.
  3. Customer FSM transitions accurately through all states, drains patience only in waiting states, triggers Food Critic room-wide buff, and triggers angry walkouts at 0 patience.
  4. Chaining combos (`x1.5` → `x3.0`), upgrade cost deductions/multipliers, Endless difficulty formulas, and Top-10 leaderboard sorting/truncation work accurately.
