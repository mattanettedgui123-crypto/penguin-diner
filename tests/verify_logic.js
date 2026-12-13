/**
 * tests/verify_logic.js
 * Self-contained verification suite for Penguin Diner core logic & architecture.
 * Works both as:
 *   1) Standalone Node script: `node tests/verify_logic.js`
 *   2) Browser / file:// self-test: `PD.runVerificationSuite()` or `index.html?verify=1`
 */
(function (root) {
  'use strict';

  const isNode = typeof process !== 'undefined' && process.versions && process.versions.node;

  if (isNode) {
    require('../js/audio.js');
    require('../js/pathfinding.js');
    require('../js/shop.js');
    require('../js/leaderboard.js');
    require('../js/customers.js');
    require('../js/waiter.js');
    require('../js/renderer.js');
    require('../js/game.js');
  }

  function assertOk(cond, msg) {
    if (!cond) {
      throw new Error('Assertion failed: ' + (msg || 'expected truthy value'));
    }
  }

  function assertEqual(actual, expected, msg) {
    if (actual !== expected) {
      throw new Error(
        `Assertion failed: ${msg || ''} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`
      );
    }
  }

  function runVerificationSuite() {
    const PD = root.PD;
    if (!PD) throw new Error('PD namespace not loaded');

    const results = [];
    function test(name, fn) {
      fn();
      results.push({ name, passed: true });
      if (typeof console !== 'undefined') {
        console.log(`  ✔ ${name}`);
      }
    }

    if (typeof console !== 'undefined') {
      console.log('=== Penguin Diner Logic Verification Suite ===');
    }

    // 1. A* Pathfinding & Anti-Corner-Clipping
    test('A* pathfinder reaches all 6 tables, 4 kitchen slots, and trash bin without corner clipping', () => {
      const pf = new PD.Pathfinder(PD.RINK_LAYOUT);
      const spawn = PD.RINK_LAYOUT.waiterSpawn;
      assertEqual(pf.isWalkable(spawn.col, spawn.row), true, 'Waiter spawn must be walkable');

      const targets = [
        ...PD.RINK_LAYOUT.tables.map((t) => ({ name: `Table ${t.id}`, col: t.serviceCol, row: t.serviceRow })),
        ...PD.RINK_LAYOUT.kitchenSlots.map((s) => ({ name: `Kitchen ${s.keyLabel}`, col: s.serviceCol, row: s.serviceRow })),
        { name: 'Trash Bin', col: PD.RINK_LAYOUT.trashBin.serviceCol, row: PD.RINK_LAYOUT.trashBin.serviceRow }
      ];

      for (const tgt of targets) {
        assertEqual(pf.isWalkable(tgt.col, tgt.row), true, `${tgt.name} service tile must be walkable`);
        const tilePath = pf.findTilePath(spawn.col, spawn.row, tgt.col, tgt.row);
        assertOk(tilePath.length > 0, `Must find non-empty path to ${tgt.name}`);

        let prev = { col: spawn.col, row: spawn.row };
        for (const step of tilePath) {
          assertEqual(pf.isWalkable(step.col, step.row), true, `Step on path to ${tgt.name} must be walkable`);
          const dc = step.col - prev.col;
          const dr = step.row - prev.row;
          assertOk(Math.abs(dc) <= 1 && Math.abs(dr) <= 1, 'Adjacent tile steps only');
          if (dc !== 0 && dr !== 0) {
            assertEqual(
              pf.isWalkable(prev.col + dc, prev.row) && pf.isWalkable(prev.col, prev.row + dr),
              true,
              `Diagonal move toward ${tgt.name} must never clip blocked obstacle corners`
            );
          }
          prev = step;
        }

        const startWorld = PD.tileToWorld(spawn.col, spawn.row);
        const smoothPath = pf.findWorldPath(startWorld.x, startWorld.y, tgt.col, tgt.row);
        assertOk(
          smoothPath.length >= 1 && smoothPath.length <= tilePath.length,
          'Smoothed path simplifies waypoints cleanly'
        );
      }
    });

    // 2. Waiter Smart Action Queue Cap (5) & Tray Capacity (2 -> 3)
    test('Waiter Smart Action Queue enforces max 5 actions and tray upgrade 2 -> 3 slots', () => {
      const pf = new PD.Pathfinder();
      const waiter = new PD.Waiter(pf);

      assertEqual(waiter.trayCapacity, 2, 'Initial tray capacity is 2');
      assertEqual(waiter.addDish('fish'), true);
      assertEqual(waiter.addDish('soup'), true);
      assertEqual(waiter.addDish('cake'), false, '3rd dish blocked before Extra Tray upgrade');

      waiter.setTrayCapacity(3);
      assertEqual(waiter.addDish('cake'), true, '3rd dish allowed after Extra Tray upgrade');

      for (let i = 1; i <= 5; i++) {
        const t = PD.RINK_LAYOUT.tables[i - 1];
        const res = waiter.enqueueAction({
          type: PD.ActionType.TABLE,
          targetId: t.id,
          serviceCol: t.serviceCol,
          serviceRow: t.serviceRow
        });
        assertEqual(res.queued, true, `Action #${i} should queue`);
      }

      const sixth = waiter.enqueueAction({
        type: PD.ActionType.TABLE,
        targetId: 6,
        serviceCol: PD.RINK_LAYOUT.tables[5].serviceCol,
        serviceRow: PD.RINK_LAYOUT.tables[5].serviceRow
      });
      assertEqual(sixth.queued, false, '6th queued action rejected');
      assertEqual(sixth.reason, 'QUEUE_FULL');

      waiter.clearQueue();
      assertEqual(waiter.actionQueue.length, 0, 'Backspace/clearQueue empties queue');
    });

    // 3. Clarification #1: Separate currentCash vs totalCashEarned & dayCashEarned
    test('Clarification #1: Buying upgrades deducts currentCash ONLY and never reduces totalCashEarned or dayCashEarned', () => {
      const game = new PD.GameCore();
      game.startEndlessRun();
      game.addEarnedCash(320);

      assertEqual(game.economy.currentCash, 320);
      assertEqual(game.economy.totalCashEarned, 320);
      assertEqual(game.economy.dayCashEarned, 320);

      const buy1 = game.buyUpgrade('skates'); // $60
      const buy2 = game.buyUpgrade('tray');   // $200
      assertEqual(buy1.ok, true);
      assertEqual(buy2.ok, true);

      assertEqual(game.economy.currentCash, 60, 'currentCash reduced by 60 + 200 = 260');
      assertEqual(game.economy.totalCashEarned, 320, 'totalCashEarned MUST remain 320');
      assertEqual(game.economy.dayCashEarned, 320, 'dayCashEarned MUST remain 320');
      assertEqual(game.waiter.trayCapacity, 3, 'Tray upgrade immediately expands waiter capacity to 3');
    });

    // 4. Clarification #2: Kitchen FIFO pendingOrders Queue when all 4 counter slots are full
    test('Clarification #2: Kitchen buffers excess orders in FIFO queue and auto-starts next dish when a slot frees up', () => {
      const game = new PD.GameCore();
      game.startNewCareer();
      game.entranceClosed = true;

      const orders = [
        { dish: 'fish', table: 1 },
        { dish: 'sushi', table: 2 },
        { dish: 'soup', table: 3 },
        { dish: 'cake', table: 4 },
        { dish: 'sushi', table: 5 }, // 5th -> FIFO #1
        { dish: 'fish', table: 6 }   // 6th -> FIFO #2
      ];

      // Put dummy customer at table 1 so Career closing check doesn't end day during isolated kitchen test
      game.tables[0].needsCleaning = true;
      game.tables[0].tipAmount = 10;

      orders.forEach((o, idx) => {
        const res = game.submitKitchenOrder(o.dish, o.table);
        assertEqual(res.startedImmediately, idx < 4);
      });

      assertEqual(game.kitchen.pendingOrders.length, 2);
      assertEqual(game.kitchen.pendingOrders[0].tableId, 5);
      assertEqual(game.kitchen.pendingOrders[1].tableId, 6);

      // Cook for 6 seconds (in 0.1s steps) so all 4 counter slots reach READY
      for (let i = 0; i < 60; i++) game.update(0.1);
      assertEqual(game.kitchen.slots[0].status, 'READY');

      // Snap waiter to slot 0 service tile and pick up ready dish
      const slot0 = PD.RINK_LAYOUT.kitchenSlots[0];
      const slot0Pos = PD.tileToWorld(slot0.serviceCol, slot0.serviceRow);
      game.waiter.x = slot0Pos.x;
      game.waiter.y = slot0Pos.y;
      game.handleKitchenSlotAction(0);
      game.update(0.05);

      assertOk(game.waiter.hasDish('fish'), 'Waiter picked up ready fish from slot 0');
      assertEqual(game.kitchen.pendingOrders.length, 1, 'One FIFO pending order popped');
      assertEqual(game.kitchen.slots[0].status, 'COOKING', 'Freed slot 0 auto-started next FIFO dish');
      assertEqual(game.kitchen.slots[0].dishId, 'sushi');
      assertEqual(game.kitchen.slots[0].tableId, 5);
      assertEqual(game.kitchen.pendingOrders[0].tableId, 6, '6th order remains next in FIFO queue');
    });

    // 5. Clarification #3: Immediate SEAT_TABLE dispatch, no duplicate seating, and Career 0:00 door closing
    test('Clarification #3: SEAT_TABLE dispatches front customer immediately without waiter travel or duplicate seating', () => {
      const game = new PD.GameCore();
      game.startNewCareer();

      const c1 = game.spawnCustomer('REGULAR', 'fish');
      const c2 = game.spawnCustomer('VIP', 'soup');
      assertEqual(game.waitingQueue.length, 2);

      const waiterStartX = game.waiter.x;
      const waiterStartY = game.waiter.y;

      const seatRes = game.handleTableAction(1);
      assertEqual(seatRes.ok, true);
      assertEqual(seatRes.action, 'SEATED_IMMEDIATELY');
      assertEqual(game.tables[0].customer, c1);
      assertEqual(c1.state, PD.CustomerState.WALKING_TO_TABLE);
      assertEqual(game.waitingQueue.length, 1);
      assertEqual(game.waiter.actionQueue.length, 0, 'Waiter is NOT forced to skate to entrance');
      assertEqual(game.waiter.x, waiterStartX);
      assertEqual(game.waiter.y, waiterStartY);

      // Clicking/pressing Table 1 again does NOT double-seat c2 onto Table 1
      const dupRes = game.handleTableAction(1);
      assertEqual(dupRes.action, 'QUEUED_TABLE_VISIT');
      assertEqual(game.tables[0].customer, c1, 'Table 1 remains bound exclusively to c1');
      assertEqual(game.waitingQueue.length, 1, 'c2 stays in waiting queue');
      assertEqual(game.waitingQueue[0], c2);
    });

    test('Clarification #3: Career Mode closes entrance at 0:00 and lets seated guests finish before ending day', () => {
      const game = new PD.GameCore();
      game.startCareerDay(1);

      const seatedGuest = game.spawnCustomer('REGULAR', 'soup');
      const unseatedQueueGuest = game.spawnCustomer('REGULAR', 'fish');
      assertOk(seatedGuest && unseatedQueueGuest);

      game.handleTableAction(1);
      for (let i = 0; i < 46; i++) game.update(0.1);
      assertEqual(seatedGuest.state, PD.CustomerState.READY_TO_ORDER);
      seatedGuest.takeOrder();
      seatedGuest.deliverDish('soup');
      assertEqual(seatedGuest.state, PD.CustomerState.EATING);

      // Advance shiftTimer past 0:00
      game.shiftTimer = 0.05;
      game.update(0.1);

      assertEqual(game.entranceClosed, true, 'Entrance closes at 0:00');
      assertEqual(game.waitingQueue.length, 0, 'Unseated queue cleared politely at closing');
      assertEqual(game.spawnCustomer(), null, 'No new spawns allowed after 0:00');
      assertEqual(game.status, 'PLAYING', 'Shift continues while seated guest finishes meal');

      // Let seated guest finish eating -> leaves tip
      for (let i = 0; i < 65; i++) game.update(0.1);
      assertEqual(game.tables[0].needsCleaning, true, 'Tip left on Table 1');
      assertEqual(game.status, 'PLAYING', 'Shift waits for tip collection before ending');

      // Collect tip at Table 1 -> Day ends cleanly
      const t1Anchor = PD.tileToWorld(game.tables[0].layout.serviceCol, game.tables[0].layout.serviceRow);
      game.waiter.x = t1Anchor.x;
      game.waiter.y = t1Anchor.y;
      game.handleTableAction(1);
      game.update(0.1);

      assertEqual(game.tables[0].needsCleaning, false);
      assertEqual(game.status, 'DAY_SUMMARY', 'Day ends right after last seated guest & tip complete');
    });

    // 6. Food Critic Bonus, Chaining Combos, Endless Difficulty & 3-Heart Game Over
    test('Food Critic fast service awards +$40 bonus and boosts room-wide patience by +25%', () => {
      const game = new PD.GameCore();
      game.startCareerDay(2);

      const cOther = game.spawnCustomer('REGULAR', 'fish');
      const cCritic = game.spawnCustomer('CRITIC', 'sushi');
      game.entranceClosed = true;

      game.handleTableAction(2); // seats cOther at Table 2
      game.handleTableAction(1); // seats cCritic at Table 1

      for (let i = 0; i < 46; i++) game.update(0.1);
      assertEqual(cCritic.state, PD.CustomerState.READY_TO_ORDER);
      cCritic.takeOrder();

      cOther.patience = 50;
      game.waiter.addDish('sushi');
      const t1Pos = PD.tileToWorld(game.tables[0].layout.serviceCol, game.tables[0].layout.serviceRow);
      game.waiter.x = t1Pos.x;
      game.waiter.y = t1Pos.y;
      game.handleTableAction(1);
      game.update(0.05);

      assertEqual(cCritic.state, PD.CustomerState.EATING);
      assertOk(game.economy.totalCashEarned >= 40, 'Critic +$40 bonus awarded');
      assertOk(game.criticAuraTimer > 7.5, 'Critic room-wide slow-decay aura activated');
      assertOk(cOther.patience > 70, 'Other customers received +25% patience boost');
    });

    test('Chaining combos scale x1.5 -> x2 -> x2.5 -> x3 and Endless 3 strikes end the run', () => {
      const game = new PD.GameCore();
      game.startEndlessRun();

      for (let i = 0; i < 4; i++) {
        game.tables[i].needsCleaning = true;
        game.tables[i].tipAmount = 20;
        const pos = PD.tileToWorld(game.tables[i].layout.serviceCol, game.tables[i].layout.serviceRow);
        game.waiter.x = pos.x;
        game.waiter.y = pos.y;
        game.handleTableAction(i + 1);
        game.update(0.05);
      }

      assertEqual(game.comboStreak, 4);
      assertEqual(game.comboMultiplier, 2.5);
      assertEqual(game.bestCombo, 2.5);

      const dEarly = PD.computeEndlessDifficulty(0, 0);
      const dMid = PD.computeEndlessDifficulty(90, 20);
      const dLate = PD.computeEndlessDifficulty(240, 55);
      assertOk(dEarly.spawnInterval > dMid.spawnInterval && dMid.spawnInterval >= dLate.spawnInterval);
      assertOk(dEarly.patienceScale < dMid.patienceScale && dMid.patienceScale < dLate.patienceScale);

      assertEqual(game.hearts, 3);
      for (let strike = 1; strike <= 3; strike++) {
        const angryGuest = game.spawnCustomer('VIP', 'fish');
        angryGuest.patience = 0.01;
        game.update(0.1);
        assertEqual(game.hearts, 3 - strike);
      }
      assertEqual(game.comboMultiplier, 1.0, 'Angry walkout resets combo');
      assertEqual(game.status, 'ENDLESS_OVER', 'Endless run ends when 3 hearts reach 0');
    });

    // 7. Local Leaderboard Top 10 & HTML/JS DOM ID Parity
    test('Local Leaderboard sorts Top 10 by totalCashEarned and HTML contains all bound DOM IDs', () => {
      const memStore = {
        _m: {},
        getItem(k) { return Object.prototype.hasOwnProperty.call(this._m, k) ? this._m[k] : null; },
        setItem(k, v) { this._m[k] = String(v); },
        removeItem(k) { delete this._m[k]; }
      };
      const lb = new PD.LeaderboardManager(memStore);

      for (let i = 1; i <= 12; i++) {
        lb.recordEndlessScore({
          name: `שחקן ${i}`,
          totalCashEarned: i * 50,
          timeSurvived: i * 20,
          customersServed: i * 3,
          bestCombo: 2.0
        });
      }

      const top = lb.getEndlessScores();
      assertEqual(top.length, 10, 'Trimmed strictly to Top 10');
      assertEqual(top[0].totalCashEarned, 600, 'Highest score ranked #1');
      assertEqual(top[9].totalCashEarned, 150, '10th score is $150');
      assertEqual(lb.qualifiesForEndless(140), false);
      assertEqual(lb.qualifiesForEndless(180), true);

      if (isNode) {
        const fs = require('fs');
        const path = require('path');
        const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
        const gameJs = fs.readFileSync(path.join(__dirname, '..', 'js', 'game.js'), 'utf8');
        const idMatches = [...gameJs.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)];
        assertOk(idMatches.length >= 25);
        for (const m of idMatches) {
          assertOk(html.includes(`id="${m[1]}"`), `index.html missing id="${m[1]}"`);
        }
      } else if (typeof document !== 'undefined' && PD.app && PD.app.el) {
        for (const [key, elem] of Object.entries(PD.app.el)) {
          assertOk(elem !== null, `BrowserGameApp DOM ref "${key}" must resolve to element`);
        }
      }
    });

    // 8. Difficulty levels
    test('Difficulty levels scale goals, hearts, patience drain, spawn rate and cash', () => {
      assertEqual(PD.computeCareerDailyGoal(1), 160, 'Normal Day 1 base target is $160');
      assertEqual(PD.computeCareerDailyGoal(1, 'EASY'), 136, 'Easy = 0.85x');
      assertEqual(PD.computeCareerDailyGoal(1, 'HARD'), 200, 'Hard = 1.25x');

      const hearts = { EASY: 4, NORMAL: 3, HARD: 2 };
      const drains = {};
      for (const id of ['EASY', 'NORMAL', 'HARD']) {
        const g = new PD.GameCore();
        g.setDifficulty(id);
        g.startEndlessRun();
        assertEqual(g.hearts, hearts[id], `${id} hearts`);
        assertEqual(g.maxHearts, hearts[id], `${id} maxHearts`);
        const c = g.spawnCustomer('REGULAR', 'fish');
        drains[id] = c.baseDrainPerSec;

        const c2 = new PD.GameCore();
        c2.setDifficulty(id);
        c2.startCareerDay(1);
        assertEqual(c2.dailyGoal, PD.computeCareerDailyGoal(1, id), `${id} career goal applied`);
      }
      assertOk(Math.abs(drains.EASY / drains.NORMAL - 0.75) < 1e-6, 'Easy drains at 0.75x');
      assertOk(Math.abs(drains.HARD / drains.NORMAL - 1.35) < 1e-6, 'Hard drains at 1.35x');

      const hard = new PD.GameCore();
      hard.setDifficulty('HARD');
      hard.startEndlessRun();
      hard.addEarnedCash(100);
      assertEqual(hard.economy.totalCashEarned, 120, 'Hard gives +20% cash');
      const easy = new PD.GameCore();
      easy.startEndlessRun();
      easy.addEarnedCash(100);
      assertEqual(easy.economy.totalCashEarned, 100, 'Normal cash unchanged');

      // Spawn rate: first respawn interval is shorter on Hard than Easy
      const spawnGap = (id) => {
        const g = new PD.GameCore();
        g.setDifficulty(id);
        g.startCareerDay(1);
        g._spawnTimer = 0.001;
        g.update(0.05);
        return g._spawnTimer;
      };
      assertOk(spawnGap('HARD') < spawnGap('NORMAL') && spawnGap('NORMAL') < spawnGap('EASY'), 'Spawn speed ordering');

      // Hard rush hour starts earlier and is denser
      assertOk(PD.DIFFICULTIES.HARD.rushWindow > PD.DIFFICULTIES.NORMAL.rushWindow);
      assertOk(PD.DIFFICULTIES.HARD.rushSpawnMult > PD.DIFFICULTIES.NORMAL.rushSpawnMult);

      // Leaderboard difficulty tags
      const mem = { _m: {}, getItem(k) { return k in this._m ? this._m[k] : null; }, setItem(k, v) { this._m[k] = String(v); }, removeItem(k) { delete this._m[k]; } };
      const lb = new PD.LeaderboardManager(mem);
      const e = lb.recordEndlessScore({ name: 'x', totalCashEarned: 50, timeSurvived: 20, difficulty: 'HARD' });
      assertEqual(e.entry.difficulty, 'HARD');
      const car = lb.recordCareerScore({ name: 'y', highestDay: 2, totalCashEarned: 80, difficulty: 'EASY' });
      assertEqual(car.entry.difficulty, 'EASY');
      const bad = lb.recordEndlessScore({ name: 'z', totalCashEarned: 60, timeSurvived: 20, difficulty: 'bogus' });
      assertEqual(bad.entry.difficulty, 'NORMAL', 'Unknown difficulty falls back to NORMAL');
    });

    // 9. Renderer smoke test with a recording no-op 2D context (no DOM needed)
    test('Renderer draws every scene state (menu-free play, tray, customers, FX) without throwing', () => {
      const grad = { addColorStop() {} };
      const ctx = new Proxy({}, {
        get(target, prop) {
          if (prop in target) return target[prop];
          if (prop === 'createLinearGradient' || prop === 'createRadialGradient' || prop === 'createPattern') return () => grad;
          if (prop === 'measureText') return () => ({ width: 10 });
          return () => {};
        },
        set(target, prop, value) { target[prop] = value; return true; }
      });
      const canvas = {
        width: 1280, height: 720,
        getContext: () => ctx,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 })
      };
      const renderer = new PD.Renderer(canvas, PD.RINK_LAYOUT);
      const game = new PD.GameCore();
      game.upgrades.tv = 2;
      game.upgrades.chairs = 3;
      game.startCareerDay(3);
      for (const id of ['REGULAR', 'VIP', 'RELAXED', 'CRITIC']) game.spawnCustomer(id, ['fish', 'sushi', 'soup', 'cake'][Math.floor(Math.random() * 4)]);
      game.handleTableAction(1);
      game.handleTableAction(2);
      game.handleTableAction(3);
      for (let i = 0; i < 50; i++) game.update(0.1);
      game.submitKitchenOrder('fish', 1);
      game.submitKitchenOrder('sushi', 2);
      game.waiter.addDish('soup');
      game.waiter.addDish('cake');
      game.waiter.setTrayCapacity(3);
      game.waiter.addDish('fish');
      game.handleTableAction(4);
      game.handleKitchenSlotAction(0);
      game.tables[3].needsCleaning = true;
      game.tables[3].tipAmount = 22;
      game.criticAuraTimer = 3;
      for (const c of game.waitingQueue) c.patience = 20;
      for (const t of game.tables) if (t.customer) t.customer.patience = 10;
      game.showKeycaps = true;
      renderer.spawnCoinBurst(300, 300);
      renderer.spawnHeartBurst(300, 300);
      renderer.spawnIceSpray(300, 300, 1, 0);
      for (let i = 0; i < 80; i++) {
        game.update(0.05);
        renderer.render(game, 0.05);
        if (i === 40) game.showKeycaps = false;
      }
      game.entranceClosed = true;
      renderer.render(game, 0.016);
      assertOk(renderer.time > 3, 'Renderer advanced animation time');
    });

    if (typeof console !== 'undefined') {
      console.log(`ALL ${results.length} VERIFICATION SUITES PASSED!`);
    }
    return { passed: true, count: results.length, results };
  }

  if (root.PD) {
    root.PD.runVerificationSuite = runVerificationSuite;
  }

  if (isNode) {
    runVerificationSuite();
  } else if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    window.addEventListener('DOMContentLoaded', () => {
      if (window.location.search.indexOf('verify=1') !== -1) {
        const badge = document.createElement('div');
        badge.id = 'verify-result-banner';
        try {
          const summary = runVerificationSuite();
          badge.setAttribute('data-status', 'PASS');
          badge.textContent = `VERIFY_PASS (${summary.count} suites)`;
        } catch (err) {
          badge.setAttribute('data-status', 'FAIL');
          badge.textContent = `VERIFY_FAIL: ${err && err.message ? err.message : String(err)}`;
        }
        document.body.appendChild(badge);
      }
    });
  }
})(typeof window !== 'undefined' ? window : globalThis);
