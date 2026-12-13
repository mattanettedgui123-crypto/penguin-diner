/**
 * js/game.js
 * Core simulation (GameCore) + Browser UI & Input Controller (BrowserGameApp).
 * Decouples simulation logic from DOM/Canvas so tests/verify_logic.js runs cleanly in Node.
 */
(function (root) {
  'use strict';

  const PD = root.PD = root.PD || {};

  const CAREER_SAVE_KEY = 'pd_career_save_v1';
  const DIFFICULTY_KEY = 'pd_difficulty_v1';

  /**
   * Selectable difficulty levels (Career + Endless).
   *  - patienceDrain: multiplier on customer patience drain speed
   *  - spawnSpeed:    multiplier on customer arrival rate
   *  - goalMult:      multiplier on Career daily revenue targets
   *  - hearts:        Endless Mode lives
   *  - rushSpawnMult: spawn-rate boost during Career Rush Hour
   *  - rushWindow:    seconds before closing when Rush Hour starts
   *  - cashMult:      multiplier on all earned cash
   */
  const DIFFICULTIES = {
    EASY: {
      id: 'EASY', label: 'רגוע', patienceDrain: 0.75, spawnSpeed: 0.85, goalMult: 0.85,
      hearts: 4, rushSpawnMult: 1.5, rushWindow: 22, cashMult: 1.0
    },
    NORMAL: {
      id: 'NORMAL', label: 'רגיל', patienceDrain: 1.0, spawnSpeed: 1.0, goalMult: 1.0,
      hearts: 3, rushSpawnMult: 1.65, rushWindow: 25, cashMult: 1.0
    },
    HARD: {
      id: 'HARD', label: 'מאתגר', patienceDrain: 1.35, spawnSpeed: 1.3, goalMult: 1.25,
      hearts: 2, rushSpawnMult: 2.1, rushWindow: 32, cashMult: 1.2
    }
  };

  function getDifficulty(id) {
    return DIFFICULTIES[id] || DIFFICULTIES.NORMAL;
  }

  function computeCareerDailyGoal(day, difficultyId = 'NORMAL') {
    const d = Math.max(1, day);
    const base = 160 + (d - 1) * 85 + Math.pow(d - 1, 1.45) * 18;
    return Math.round(base * getDifficulty(difficultyId).goalMult);
  }

  function computeCareerShiftDuration(day) {
    return Math.min(120, 95 + (Math.max(1, day) - 1) * 5);
  }

  /**
   * Continuous smoothly escalating Endless difficulty curve.
   */
  function computeEndlessDifficulty(elapsedSeconds, customersServed) {
    const D = 1 + (Math.max(0, elapsedSeconds) / 45) + (Math.max(0, customersServed) / 14);
    const wave = Math.max(1, Math.floor(D));
    const spawnInterval = Math.max(2.35, 7.2 / (1 + 0.22 * (D - 1)));
    const patienceScale = Math.min(2.25, 1.0 + 0.11 * (D - 1));
    return {
      difficultyIndex: +D.toFixed(3),
      wave,
      spawnInterval: +spawnInterval.toFixed(3),
      patienceScale: +patienceScale.toFixed(3)
    };
  }

  function streakToComboMultiplier(streak) {
    if (streak <= 1) return 1.0;
    if (streak === 2) return 1.5;
    if (streak === 3) return 2.0;
    if (streak === 4) return 2.5;
    return 3.0;
  }

  class GameCore {
    constructor({ layout = PD.RINK_LAYOUT, rng = Math.random, onEvent = null } = {}) {
      this.layout = layout;
      this.rng = rng;
      this.onEvent = onEvent; // Optional callback(type, payload) for audio/UI hooks

      this.pathfinder = new PD.Pathfinder(layout);
      this.waiter = new PD.Waiter(this.pathfinder, layout.waiterSpawn);

      this.difficultyId = 'NORMAL';
      this.difficulty = DIFFICULTIES.NORMAL;

      this.mode = 'CAREER'; // 'CAREER' | 'ENDLESS'
      this.status = 'MENU'; // 'MENU' | 'PLAYING' | 'PAUSED' | 'DAY_SUMMARY' | 'ENDLESS_OVER'
      this.showKeycaps = true;

      // Career persistence fields
      this.careerRunId = 'car_' + Date.now();
      this.day = 1;
      this.dailyGoal = computeCareerDailyGoal(1);
      this.shiftDuration = computeCareerShiftDuration(1);
      this.shiftTimer = this.shiftDuration;
      this.rushHourTriggered = false;
      this.rushHourActive = false;
      this.entranceClosed = false;

      // Economy: currentCash is spendable; totalCashEarned & dayCashEarned NEVER decrease on purchases
      this.economy = {
        currentCash: 0,
        dayCashEarned: 0,
        totalCashEarned: 0
      };

      this.upgrades = PD.Shop.createDefaultUpgrades();
      this.stats = PD.Shop.getComputedStats(this.upgrades);

      // Endless state
      this.hearts = this.difficulty.hearts;
      this.maxHearts = this.difficulty.hearts;
      this.elapsedTime = 0;
      this.wave = 1;
      this.customersServed = 0;
      this.angryWalkouts = 0;

      // Combo tracking
      this.lastComboCategory = null;
      this.comboStreak = 0;
      this.comboMultiplier = 1.0;
      this.bestCombo = 1.0;

      // Room buff from Food Critic
      this.criticAuraTimer = 0;

      // Entities
      this.tables = [];
      this.waitingQueue = [];
      this.departingCustomers = [];
      this.selectedQueueCustomerId = null;
      this.kitchen = {
        slots: [],
        pendingOrders: [] // FIFO queue when all 4 counter slots are full
      };
      this.popups = [];

      this._spawnTimer = 1.5;
      this._initTablesAndKitchen();
    }

    _emit(type, payload = {}) {
      if (typeof this.onEvent === 'function') {
        this.onEvent(type, payload);
      }
    }

    _initTablesAndKitchen() {
      this.tables = this.layout.tables.map((tLayout) => ({
        id: tLayout.id,
        layout: tLayout,
        customer: null,
        needsCleaning: false,
        tipAmount: 0
      }));

      this.kitchen.slots = this.layout.kitchenSlots.map((sLayout) => ({
        id: sLayout.id,
        layout: sLayout,
        status: 'EMPTY', // 'EMPTY' | 'COOKING' | 'READY'
        dishId: null,
        tableId: null,
        elapsed: 0,
        duration: 5.0
      }));
      this.kitchen.pendingOrders = [];
    }

    recomputeUpgradeStats() {
      this.stats = PD.Shop.getComputedStats(this.upgrades);
      this.waiter.setTrayCapacity(this.stats.trayCapacity);
    }

    /**
     * Adds earned revenue to spendable cash AND monotonic score counters.
     */
    addEarnedCash(amount) {
      const clean = Math.max(0, Math.round(amount * this.difficulty.cashMult));
      if (clean === 0) return 0;
      this.economy.currentCash += clean;
      this.economy.dayCashEarned += clean;
      this.economy.totalCashEarned += clean;
      return clean;
    }

    setDifficulty(id) {
      this.difficultyId = DIFFICULTIES[id] ? id : 'NORMAL';
      this.difficulty = DIFFICULTIES[this.difficultyId];
      this.dailyGoal = computeCareerDailyGoal(this.day, this.difficultyId);
      return this.difficulty;
    }

    /**
     * Purchases upgrade using `economy.currentCash` ONLY.
     * `totalCashEarned` and `dayCashEarned` remain completely untouched.
     */
    buyUpgrade(upgradeIdOrSlot) {
      const res = PD.Shop.purchaseUpgrade(this.upgrades, this.economy, upgradeIdOrSlot);
      if (res.ok) {
        this.recomputeUpgradeStats();
        this.addPopup(
          `שודרג: ${res.def.name} (רמה ${res.newLevel})`,
          this.waiter.x,
          this.waiter.y - 42,
          '#38bdf8',
          17
        );
        this._emit('UPGRADE_BOUGHT', res);
      }
      return res;
    }

    startNewCareer() {
      this.mode = 'CAREER';
      this.careerRunId = 'car_' + Date.now();
      this.day = 1;
      this.upgrades = PD.Shop.createDefaultUpgrades();
      this.economy.currentCash = 0;
      this.economy.totalCashEarned = 0;
      this.economy.dayCashEarned = 0;
      this.bestCombo = 1.0;
      this.startCareerDay(1);
    }

    startCareerDay(dayNumber = this.day) {
      this.mode = 'CAREER';
      this.day = Math.max(1, dayNumber);
      this.dailyGoal = computeCareerDailyGoal(this.day, this.difficultyId);
      this.shiftDuration = computeCareerShiftDuration(this.day);
      this.shiftTimer = this.shiftDuration;
      this.rushHourTriggered = false;
      this.rushHourActive = false;
      this.entranceClosed = false;

      this.economy.dayCashEarned = 0;
      this._resetFloorForRun();
      this.status = 'PLAYING';
      this._spawnTimer = 1.0; // First customer arrives quickly
      this._emit('SHIFT_START', { mode: 'CAREER', day: this.day });
    }

    startEndlessRun() {
      this.mode = 'ENDLESS';
      this.upgrades = PD.Shop.createDefaultUpgrades();
      this.economy.currentCash = 0;
      this.economy.dayCashEarned = 0;
      this.economy.totalCashEarned = 0;

      this.hearts = this.difficulty.hearts;
      this.maxHearts = this.difficulty.hearts;
      this.elapsedTime = 0;
      this.wave = 1;
      this.customersServed = 0;
      this.angryWalkouts = 0;
      this.bestCombo = 1.0;
      this.entranceClosed = false;
      this.rushHourActive = false;

      this._resetFloorForRun();
      this.status = 'PLAYING';
      this._spawnTimer = 0.9;
      this._emit('SHIFT_START', { mode: 'ENDLESS' });
    }

    _resetFloorForRun() {
      this._initTablesAndKitchen();
      this.recomputeUpgradeStats();
      this.waiter.reset();
      this.waiter.setTrayCapacity(this.stats.trayCapacity);

      this.waitingQueue = [];
      this.departingCustomers = [];
      this.selectedQueueCustomerId = null;
      this.popups = [];
      this.criticAuraTimer = 0;

      this.lastComboCategory = null;
      this.comboStreak = 0;
      this.comboMultiplier = 1.0;
    }

    addPopup(text, x, y, color = '#fef08a', size = 18) {
      this.popups.push({
        text,
        x,
        y,
        color,
        size,
        life: 1.25,
        maxLife: 1.25
      });
    }

    togglePause() {
      if (this.status === 'PLAYING') {
        this.status = 'PAUSED';
        return true;
      }
      if (this.status === 'PAUSED') {
        this.status = 'PLAYING';
        return false;
      }
      return false;
    }

    /**
     * Spawns a waiting customer into the entrance queue if space (< 4) and entrance is open.
     */
    spawnCustomer(forcedArchetypeId = null, forcedDishId = null) {
      if (this.entranceClosed) return null;
      if (this.waitingQueue.length >= this.layout.queueSpots.length) return null;

      let patienceScale = 1.0;
      let difficultyIndex = 1.0;

      if (this.mode === 'ENDLESS') {
        const diff = computeEndlessDifficulty(this.elapsedTime, this.customersServed);
        patienceScale = diff.patienceScale;
        difficultyIndex = diff.difficultyIndex;
      } else {
        patienceScale = Math.min(1.65, 1.0 + (this.day - 1) * 0.08);
        difficultyIndex = this.day;
      }
      patienceScale *= this.difficulty.patienceDrain;

      const archetypeId =
        forcedArchetypeId ||
        PD.pickArchetype({
          mode: this.mode,
          day: this.day,
          difficultyIndex,
          rng: this.rng
        });

      const spot = this.layout.queueSpots[this.waitingQueue.length];
      const customer = new PD.Customer({
        archetypeId,
        dishId: forcedDishId,
        x: this.layout.entranceDoor.x,
        y: this.layout.entranceDoor.y,
        patienceScale,
        rng: this.rng
      });
      customer.assignQueueSpot(spot);
      this.waitingQueue.push(customer);
      this._emit('CUSTOMER_SPAWNED', { customer });
      return customer;
    }

    _reindexWaitingQueue() {
      for (let i = 0; i < this.waitingQueue.length; i++) {
        this.waitingQueue[i].assignQueueSpot(this.layout.queueSpots[i]);
      }
    }

    selectWaitingCustomer(customerId) {
      const exists = this.waitingQueue.some((c) => c.id === customerId);
      this.selectedQueueCustomerId = exists ? customerId : null;
    }

    isTableAvailableForSeating(table) {
      return Boolean(table && table.customer === null && !table.needsCleaning);
    }

    /**
     * Context-aware Smart Table Action (triggered by clicking Table 1..6 or pressing Digit1..Digit6):
     * - If table is empty & clean AND waitingQueue has a guest:
     *     IMMEDIATELY dispatches the selected (or front-most) waiting customer to walk to that table
     *     without forcing the waiter to skate to the entrance, binding table.customer immediately
     *     so duplicate seating on the same table is impossible.
     * - Otherwise, queues a waiter skating visit to the table (up to 5 queued actions).
     */
    handleTableAction(tableId) {
      if (this.status !== 'PLAYING') return { ok: false, reason: 'NOT_PLAYING' };
      const table = this.tables.find((t) => t.id === tableId);
      if (!table) return { ok: false, reason: 'INVALID_TABLE' };

      // 1. Empty & clean table -> immediate customer seating dispatch!
      if (this.isTableAvailableForSeating(table)) {
        if (this.waitingQueue.length === 0) {
          this.addPopup('אין לקוחות בתור', table.layout.x, table.layout.y - 24, '#94a3b8', 14);
          return { ok: false, reason: 'NO_WAITING_CUSTOMER' };
        }

        let queueIdx = 0;
        if (this.selectedQueueCustomerId !== null) {
          const foundIdx = this.waitingQueue.findIndex(
            (c) => c.id === this.selectedQueueCustomerId
          );
          if (foundIdx >= 0) queueIdx = foundIdx;
        }

        const [customer] = this.waitingQueue.splice(queueIdx, 1);
        this.selectedQueueCustomerId = null;
        this._reindexWaitingQueue();

        // Bind immediately to block duplicate seating on this table
        table.customer = customer;
        customer.seatAtTable(table.layout);

        const chainBonus = this._registerCombo('SEAT', table.layout.x, table.layout.y - 28, true);
        if (chainBonus > 0) {
          this.addEarnedCash(chainBonus);
        }

        this._emit('CUSTOMER_SEATED', { table, customer });
        return { ok: true, action: 'SEATED_IMMEDIATELY', customer, table };
      }

      // 2. Occupied or dirty/tip table -> enqueue waiter visit
      const enqueueRes = this.waiter.enqueueAction({
        type: PD.ActionType.TABLE,
        targetId: table.id,
        serviceCol: table.layout.serviceCol,
        serviceRow: table.layout.serviceRow,
        markerX: table.layout.x,
        markerY: table.layout.y + 18,
        label: `שולחן ${table.id}`
      });

      if (!enqueueRes.queued && enqueueRes.reason === 'QUEUE_FULL') {
        this.addPopup('תור פעולות מלא (5/5)', this.waiter.x, this.waiter.y - 34, '#f59e0b', 14);
      }

      return { ok: enqueueRes.queued, action: 'QUEUED_TABLE_VISIT', ...enqueueRes };
    }

    /**
     * Queues picking up a dish from Kitchen Slot 0..3 (KeyQ / KeyW / KeyE / KeyR or click).
     */
    handleKitchenSlotAction(slotIndex) {
      if (this.status !== 'PLAYING') return { ok: false, reason: 'NOT_PLAYING' };
      const slot = this.kitchen.slots[slotIndex];
      if (!slot) return { ok: false, reason: 'INVALID_SLOT' };

      const enqueueRes = this.waiter.enqueueAction({
        type: PD.ActionType.PICKUP,
        targetId: slot.id,
        serviceCol: slot.layout.serviceCol,
        serviceRow: slot.layout.serviceRow,
        markerX: slot.layout.x,
        markerY: slot.layout.y + 34,
        label: `מטבח ${slot.layout.keyLabel}`
      });

      return { ok: enqueueRes.queued, action: 'QUEUED_PICKUP', ...enqueueRes };
    }

    /**
     * Queues discarding an unwanted dish at the Trash Bin (KeyT or click).
     */
    handleTrashAction() {
      if (this.status !== 'PLAYING') return { ok: false, reason: 'NOT_PLAYING' };
      const tb = this.layout.trashBin;
      const enqueueRes = this.waiter.enqueueAction({
        type: PD.ActionType.TRASH,
        targetId: 'trash',
        serviceCol: tb.serviceCol,
        serviceRow: tb.serviceRow,
        markerX: tb.x,
        markerY: tb.y + 34,
        label: 'פח אשפה'
      });

      return { ok: enqueueRes.queued, action: 'QUEUED_TRASH', ...enqueueRes };
    }

    clearWaiterQueue() {
      this.waiter.clearQueue();
      this.addPopup('תור פעולות נוקה', this.waiter.x, this.waiter.y - 30, '#cbd5e1', 14);
      this._emit('QUEUE_CLEARED');
    }

    /**
     * Submits a dish order to the kitchen:
     * Uses first EMPTY counter slot (0..3); if all 4 slots are occupied,
     * appends to `kitchen.pendingOrders` (FIFO) to start automatically when a slot frees up.
     */
    submitKitchenOrder(dishId, tableId) {
      const freeSlot = this.kitchen.slots.find((s) => s.status === 'EMPTY');
      if (freeSlot) {
        this._startCookingInSlot(freeSlot, dishId, tableId);
        return { startedImmediately: true, slotId: freeSlot.id };
      }
      this.kitchen.pendingOrders.push({ dishId, tableId });
      return { startedImmediately: false, pendingPosition: this.kitchen.pendingOrders.length };
    }

    _startCookingInSlot(slot, dishId, tableId) {
      slot.status = 'COOKING';
      slot.dishId = dishId;
      slot.tableId = tableId;
      slot.elapsed = 0;
      slot.duration = this.stats.cookDuration;
    }

    _pumpPendingKitchenOrders() {
      while (this.kitchen.pendingOrders.length > 0) {
        const freeSlot = this.kitchen.slots.find((s) => s.status === 'EMPTY');
        if (!freeSlot) break;
        const nextOrder = this.kitchen.pendingOrders.shift();
        this._startCookingInSlot(freeSlot, nextOrder.dishId, nextOrder.tableId);
      }
    }

    /**
     * Records an action toward Combo Chaining.
     * Consecutive identical actions (SEAT, ORDER, DELIVER, COLLECT) scale x1.5 -> x2 -> x2.5 -> x3.
     */
    _registerCombo(category, popupX, popupY, awardSmallActionBonus = false) {
      if (this.lastComboCategory === category) {
        this.comboStreak += 1;
      } else {
        this.lastComboCategory = category;
        this.comboStreak = 1;
      }

      this.comboMultiplier = streakToComboMultiplier(this.comboStreak);
      if (this.comboMultiplier > this.bestCombo) {
        this.bestCombo = this.comboMultiplier;
      }

      let bonus = 0;
      if (this.comboStreak >= 2) {
        if (awardSmallActionBonus) {
          bonus = Math.round((this.comboMultiplier - 1) * 6); // +$3 at x1.5, +$6 at x2.0, +$9 at x2.5, +$12 at x3.0
          this.addPopup(
            `קומבו x${this.comboMultiplier}! +$${bonus}`,
            popupX,
            popupY,
            '#38bdf8',
            17
          );
        } else {
          this.addPopup(
            `קומבו x${this.comboMultiplier}!`,
            popupX,
            popupY - 22,
            '#fbbf24',
            18
          );
        }
        this._emit('COMBO_CHAIN', {
          category,
          streak: this.comboStreak,
          multiplier: this.comboMultiplier
        });
      }
      return bonus;
    }

    _resetComboOnMistake() {
      this.lastComboCategory = null;
      this.comboStreak = 0;
      this.comboMultiplier = 1.0;
    }

    _executeWaiterArrival(actionItem) {
      if (actionItem.type === PD.ActionType.TABLE) {
        const table = this.tables.find((t) => t.id === actionItem.targetId);
        if (!table) return;
        this._interactWithTableOnArrival(table);
      } else if (actionItem.type === PD.ActionType.PICKUP) {
        const slot = this.kitchen.slots[actionItem.targetId];
        if (!slot) return;
        if (slot.status === 'READY') {
          if (this.waiter.addDish(slot.dishId)) {
            slot.status = 'EMPTY';
            slot.dishId = null;
            slot.tableId = null;
            slot.elapsed = 0;
            this._emit('DISH_PICKED_UP', { slotId: slot.id });
            // Automatically start next FIFO queued dish if any!
            this._pumpPendingKitchenOrders();
          } else {
            this.addPopup('המגש מלא!', slot.layout.x, slot.layout.y + 18, '#f59e0b', 15);
          }
        } else if (slot.status === 'COOKING') {
          this.addPopup('עדיין בבישול...', slot.layout.x, slot.layout.y + 18, '#94a3b8', 14);
        }
      } else if (actionItem.type === PD.ActionType.TRASH) {
        if (this.waiter.tray.length === 0) return;
        // Prefer discarding a dish that no active WAITING_FOR_FOOD customer needs
        const neededDishes = new Set();
        for (const t of this.tables) {
          if (t.customer && t.customer.state === PD.CustomerState.WAITING_FOR_FOOD) {
            neededDishes.add(t.customer.desiredDish);
          }
        }
        const unneeded = this.waiter.tray.filter((d) => !neededDishes.has(d));
        const removed = this.waiter.discardOneDish(unneeded);
        if (removed) {
          const dishDef = PD.getDishDef(removed);
          this.addPopup(`נזרק: ${dishDef.shortName}`, this.layout.trashBin.x, this.layout.trashBin.y + 12, '#cbd5e1', 15);
          this._emit('DISH_TRASHED', { dishId: removed });
        }
      }
    }

    _interactWithTableOnArrival(table) {
      // 1. Collect tip & clean table
      if (table.needsCleaning) {
        const baseTip = table.tipAmount;
        this._registerCombo('COLLECT', table.layout.x, table.layout.y - 22, false);
        // Apply combo multiplier boost on tip collection (+50% of multiplier bonus)
        const finalCash = this.addEarnedCash(baseTip * (1 + (this.comboMultiplier - 1) * 0.5));

        table.needsCleaning = false;
        table.tipAmount = 0;

        this.addPopup(`+$${finalCash}`, table.layout.x, table.layout.y - 20, '#4ade80', 20);
        this._emit('TIP_COLLECTED', { table, amount: finalCash, combo: this.comboMultiplier });
        return;
      }

      const cust = table.customer;
      if (!cust) return;

      // Grace window: if customer is <0.75s away from finishing READING_MENU, let order go through smoothly
      if (cust.state === PD.CustomerState.READING_MENU && cust.stateTimer <= 0.75) {
        cust.state = PD.CustomerState.READY_TO_ORDER;
      }

      // 2. Take order
      if (cust.state === PD.CustomerState.READY_TO_ORDER) {
        const dishId = cust.takeOrder();
        if (dishId) {
          const orderRes = this.submitKitchenOrder(dishId, table.id);
          const chainBonus = this._registerCombo('ORDER', table.layout.x, table.layout.y - 30, true);
          if (chainBonus > 0) this.addEarnedCash(chainBonus);

          const dishDef = PD.getDishDef(dishId);
          this.addPopup(
            orderRes.startedImmediately ? `הוזמן: ${dishDef.shortName}` : `בתור למטבח: ${dishDef.shortName}`,
            table.layout.x,
            table.layout.y - 16,
            '#bae6fd',
            14
          );
          this._emit('ORDER_TAKEN', { table, customer: cust, dishId, orderRes });
        }
        return;
      }

      // 3. Deliver food
      if (cust.state === PD.CustomerState.WAITING_FOR_FOOD) {
        if (this.waiter.hasDish(cust.desiredDish)) {
          const servedDish = this.waiter.removeMatchingDish(cust.desiredDish);
          const res = cust.deliverDish(servedDish);
          if (res.accepted) {
            this.customersServed += 1;
            const chainBonus = this._registerCombo('DELIVER', table.layout.x, table.layout.y - 30, true);
            if (chainBonus > 0) this.addEarnedCash(chainBonus);

            this._emit('FOOD_DELIVERED', { table, customer: cust, dishId: servedDish });

            // Food Critic fast-service room-wide buff & cash bonus!
            if (res.criticTriggered) {
              const criticCash = this.addEarnedCash(res.criticBonus);
              this.criticAuraTimer = 8.0;
              this._boostAllCustomersPatience(25);
              this.addPopup(
                `★ ביקורת נלהבת! +$${criticCash} ★`,
                table.layout.x,
                table.layout.y - 54,
                '#fbbf24',
                20
              );
              this._emit('CRITIC_BONUS', { bonus: res.criticBonus, table });
            }
          }
        } else {
          const dishDef = PD.getDishDef(cust.desiredDish);
          this.addPopup(`צריך ${dishDef.name}!`, table.layout.x, table.layout.y - 22, '#fca5a5', 14);
        }
      }
    }

    _boostAllCustomersPatience(amount = 25) {
      for (const c of this.waitingQueue) {
        c.boostPatience(amount);
      }
      for (const t of this.tables) {
        if (t.customer) {
          t.customer.boostPatience(amount);
        }
      }
    }

    _handleAngryWalkout(customer) {
      this.angryWalkouts += 1;
      this._resetComboOnMistake();
      this.addPopup('לקוח עזב בכעס! 💢', customer.x, customer.y - 35, '#ef4444', 18);
      this._emit('ANGRY_WALKOUT', { customer });

      if (this.mode === 'ENDLESS') {
        this.hearts = Math.max(0, this.hearts - 1);
        this._emit('HEART_LOST', { heartsRemaining: this.hearts });
        if (this.hearts <= 0) {
          this.status = 'ENDLESS_OVER';
          this._emit('ENDLESS_GAME_OVER', {
            totalCashEarned: this.economy.totalCashEarned,
            timeSurvived: this.elapsedTime,
            customersServed: this.customersServed,
            bestCombo: this.bestCombo,
            difficulty: this.difficultyId
          });
        }
      }
    }

    /**
     * Main simulation tick (dt in seconds).
     */
    update(rawDt) {
      if (this.status !== 'PLAYING') return;
      const dt = Math.min(0.1, Math.max(0, rawDt));

      this.elapsedTime += dt;
      if (this.criticAuraTimer > 0) {
        this.criticAuraTimer = Math.max(0, this.criticAuraTimer - dt);
      }

      // 1. Mode timers & customer spawning
      if (this.mode === 'CAREER') {
        if (!this.entranceClosed) {
          this.shiftTimer -= dt;

          // Trigger Rush Hour in the final seconds of the shift (window depends on difficulty)
          if (this.shiftTimer <= this.difficulty.rushWindow && !this.rushHourTriggered) {
            this.rushHourTriggered = true;
            this.rushHourActive = true;
            this.addPopup('⚡ שעת עומס! קצב לקוחות מוגבר! ⚡', 680, 170, '#fbbf24', 24);
            this._emit('RUSH_HOUR');
          }

          if (this.shiftTimer <= 0) {
            this.shiftTimer = 0;
            this.entranceClosed = true;
            this.rushHourActive = false;
            // Politely dismiss unseated entrance-queue guests when doors close so already-seated guests finish
            if (this.waitingQueue.length > 0) {
              for (const qCust of this.waitingQueue) {
                qCust.state = PD.CustomerState.LEAVING_TIP;
                qCust.targetX = this.layout.entranceDoor.x;
                qCust.targetY = this.layout.entranceDoor.y;
                this.departingCustomers.push(qCust);
              }
              this.waitingQueue = [];
              this.selectedQueueCustomerId = null;
            }
            this.addPopup('הכניסה נסגרה — מסיימים לשרת את השולחנות!', 680, 170, '#38bdf8', 20);
            this._emit('ENTRANCE_CLOSED');
          }
        }
      } else {
        // Endless wave update
        const diff = computeEndlessDifficulty(this.elapsedTime, this.customersServed);
        if (diff.wave > this.wave) {
          this.wave = diff.wave;
          this.addPopup(`🌊 גל ${this.wave}!`, 680, 170, '#38bdf8', 23);
          this._emit('NEW_WAVE', { wave: this.wave });
        }
      }

      // Spawn timer
      if (!this.entranceClosed) {
        this._spawnTimer -= dt;
        if (this._spawnTimer <= 0) {
          this.spawnCustomer();
          if (this.mode === 'ENDLESS') {
            const diff = computeEndlessDifficulty(this.elapsedTime, this.customersServed);
            this._spawnTimer = diff.spawnInterval / this.difficulty.spawnSpeed;
          } else {
            const baseInterval = Math.max(3.6, 7.0 - (this.day - 1) * 0.45) / this.difficulty.spawnSpeed;
            this._spawnTimer = this.rushHourActive
              ? baseInterval / this.difficulty.rushSpawnMult
              : baseInterval;
          }
        }
      }

      // 2. Kitchen cooking progress
      for (const slot of this.kitchen.slots) {
        if (slot.status === 'COOKING') {
          slot.elapsed += dt;
          if (slot.elapsed >= slot.duration) {
            slot.elapsed = slot.duration;
            slot.status = 'READY';
            this._emit('DISH_READY', { slot });
          }
        }
      }

      // 3. Waiter movement & queued actions
      this.waiter.update(dt, this.stats, (completedAction) => {
        this._executeWaiterArrival(completedAction);
      });
      if (Math.hypot(this.waiter.vx, this.waiter.vy) > 130) {
        this._emit('WAITER_SKATING');
      }

      const decayOpts = {
        queueDecayMult: this.stats.queuePatienceDecayMult,
        tableDecayMult: this.stats.tablePatienceDecayMult,
        criticAuraActive: this.criticAuraTimer > 0
      };

      // 4. Waiting queue customers
      for (let i = this.waitingQueue.length - 1; i >= 0; i--) {
        const cust = this.waitingQueue[i];
        const ev = cust.update(dt, decayOpts);
        if (ev && ev.event === 'ANGRY_WALKOUT') {
          this.waitingQueue.splice(i, 1);
          if (this.selectedQueueCustomerId === cust.id) {
            this.selectedQueueCustomerId = null;
          }
          this._reindexWaitingQueue();
          this.departingCustomers.push(cust);
          this._handleAngryWalkout(cust);
          if (this.status !== 'PLAYING') return;
        }
      }

      // 5. Seated / walking-to-table customers
      for (const table of this.tables) {
        if (!table.customer) continue;
        const cust = table.customer;
        const ev = cust.update(dt, decayOpts);
        if (!ev) continue;

        if (ev.event === 'FINISHED_EATING') {
          table.needsCleaning = true;
          table.tipAmount = ev.payout;
          table.customer = null;
          this.departingCustomers.push(cust);
          this._emit('CUSTOMER_LEFT_TIP', { table, payout: ev.payout });
        } else if (ev.event === 'ANGRY_WALKOUT') {
          table.customer = null;
          this.departingCustomers.push(cust);
          this._handleAngryWalkout(cust);
          if (this.status !== 'PLAYING') return;
        }
      }

      // 6. Departing customers animation cleanup
      for (let i = this.departingCustomers.length - 1; i >= 0; i--) {
        const cust = this.departingCustomers[i];
        cust.update(dt, decayOpts);
        if (cust.state === PD.CustomerState.DONE) {
          this.departingCustomers.splice(i, 1);
        }
      }

      // 7. Floating popups
      for (let i = this.popups.length - 1; i >= 0; i--) {
        this.popups[i].life -= dt;
        if (this.popups[i].life <= 0) {
          this.popups.splice(i, 1);
        }
      }

      // 8. Check Career end-of-day completion once entrance is closed & all seated guests/tips finished
      if (this.mode === 'CAREER' && this.entranceClosed) {
        const anyActiveTable = this.tables.some(
          (t) => t.customer !== null || t.needsCleaning
        );
        if (!anyActiveTable) {
          const passed = this.economy.dayCashEarned >= this.dailyGoal;
          this.status = 'DAY_SUMMARY';
          this._emit('CAREER_DAY_ENDED', {
            day: this.day,
            passed,
            dayCashEarned: this.economy.dayCashEarned,
            dailyGoal: this.dailyGoal,
            currentCash: this.economy.currentCash,
            totalCashEarned: this.economy.totalCashEarned
          });
        }
      }
    }
  }

  /**
   * Browser UI & Input Controller binding GameCore, Renderer, Audio, Leaderboard, and RTL DOM.
   */
  class BrowserGameApp {
    constructor() {
      this.canvas = document.getElementById('game-canvas');
      if (!this.canvas) return;

      this.quickBuyOpen = false;
      this.helpOpen = false;
      this.shopModalOpen = false;
      this.leaderboardOpen = false;
      this.activeLeaderboardTab = 'ENDLESS';
      this.lastHighlightedScoreId = null;

      this.core = new GameCore({
        onEvent: (type, payload) => this._handleGameEvent(type, payload)
      });
      this.renderer = new PD.Renderer(this.canvas, PD.RINK_LAYOUT);

      this._cacheDom();
      this._applyDifficulty(this._readSavedDifficulty());
      this._bindUiEvents();
      this._bindCanvasInput();
      this._bindKeyboardShortcuts();

      this._refreshCareerContinueButton();
      this._syncMuteButtons();

      this.lastFrameTime = performance.now();
      requestAnimationFrame((ts) => this._loop(ts));
    }

    _cacheDom() {
      this.el = {
        hud: document.getElementById('hud-bar'),
        hudModeBadge: document.getElementById('hud-mode-badge'),
        hudDifficulty: document.getElementById('hud-difficulty-badge'),
        difficultySelector: document.getElementById('difficulty-selector'),
        hudDayWave: document.getElementById('hud-day-wave'),
        hudTimerWrap: document.getElementById('hud-timer-wrap'),
        hudTimer: document.getElementById('hud-timer'),
        hudGoalWrap: document.getElementById('hud-goal-wrap'),
        hudGoal: document.getElementById('hud-goal'),
        hudHeartsWrap: document.getElementById('hud-hearts-wrap'),
        hudHearts: document.getElementById('hud-hearts'),
        hudCash: document.getElementById('hud-cash'),
        hudTotalScore: document.getElementById('hud-total-score'),
        hudCombo: document.getElementById('hud-combo'),
        btnQuickBuyHud: document.getElementById('btn-quick-buy-hud'),
        btnToggleKeycaps: document.getElementById('btn-toggle-keycaps'),
        btnMute: document.getElementById('btn-mute'),
        btnHelp: document.getElementById('btn-help'),
        btnPause: document.getElementById('btn-pause'),
        tutorialBanner: document.getElementById('tutorial-banner'),

        // Modals
        mainMenuModal: document.getElementById('modal-main-menu'),
        btnContinueCareer: document.getElementById('btn-continue-career'),
        btnNewCareer: document.getElementById('btn-new-career'),
        btnStartEndless: document.getElementById('btn-start-endless'),
        btnOpenLeaderboardMenu: document.getElementById('btn-open-leaderboard-menu'),
        btnOpenHelpMenu: document.getElementById('btn-open-help-menu'),

        pauseModal: document.getElementById('modal-pause'),
        btnResume: document.getElementById('btn-resume'),
        btnRestartDay: document.getElementById('btn-restart-day'),
        btnQuitToMenu: document.getElementById('btn-quit-menu'),

        summaryModal: document.getElementById('modal-day-summary'),
        summaryTitle: document.getElementById('summary-title'),
        summarySubtitle: document.getElementById('summary-subtitle'),
        summaryDayEarned: document.getElementById('summary-day-earned'),
        summaryDayGoal: document.getElementById('summary-day-goal'),
        summaryWallet: document.getElementById('summary-wallet'),
        summaryServed: document.getElementById('summary-served'),
        summaryCombo: document.getElementById('summary-combo'),
        btnSummaryOpenShop: document.getElementById('btn-summary-open-shop'),
        btnSummaryNextDay: document.getElementById('btn-summary-next-day'),
        btnSummaryRetryDay: document.getElementById('btn-summary-retry-day'),

        shopModal: document.getElementById('modal-shop'),
        shopWalletAmount: document.getElementById('shop-wallet-amount'),
        shopItemsContainer: document.getElementById('shop-items-container'),
        btnShopContinue: document.getElementById('btn-shop-continue'),

        quickBuyDrawer: document.getElementById('quick-buy-overlay'),
        quickBuyWallet: document.getElementById('quick-buy-wallet'),
        quickBuyItems: document.getElementById('quick-buy-items'),
        btnCloseQuickBuy: document.getElementById('btn-close-quick-buy'),

        endlessOverModal: document.getElementById('modal-endless-over'),
        endlessTotalEarned: document.getElementById('endless-total-earned'),
        endlessTimeSurvived: document.getElementById('endless-time-survived'),
        endlessServedCount: document.getElementById('endless-served-count'),
        endlessBestCombo: document.getElementById('endless-best-combo'),
        nicknameFormWrap: document.getElementById('nickname-form-wrap'),
        nicknameInput: document.getElementById('nickname-input'),
        btnSaveEndlessScore: document.getElementById('btn-save-endless-score'),
        btnPlayEndlessAgain: document.getElementById('btn-play-endless-again'),
        btnEndlessToLeaderboard: document.getElementById('btn-endless-to-leaderboard'),
        btnEndlessToMenu: document.getElementById('btn-endless-to-menu'),

        leaderboardModal: document.getElementById('modal-leaderboard'),
        tabLbEndless: document.getElementById('tab-lb-endless'),
        tabLbCareer: document.getElementById('tab-lb-career'),
        leaderboardTableWrap: document.getElementById('leaderboard-table-wrap'),
        btnCloseLeaderboard: document.getElementById('btn-close-leaderboard'),

        helpModal: document.getElementById('modal-help'),
        btnCloseHelp: document.getElementById('btn-close-help')
      };
    }

    _readSavedDifficulty() {
      try {
        const v = localStorage.getItem(DIFFICULTY_KEY);
        if (v && DIFFICULTIES[v]) return v;
      } catch (_) {}
      return 'NORMAL';
    }

    _applyDifficulty(id, persist = false) {
      this.core.setDifficulty(id);
      if (persist) {
        try { localStorage.setItem(DIFFICULTY_KEY, this.core.difficultyId); } catch (_) {}
      }
      if (this.el.difficultySelector) {
        this.el.difficultySelector.querySelectorAll('[data-difficulty]').forEach((btn) => {
          const active = btn.getAttribute('data-difficulty') === this.core.difficultyId;
          btn.classList.toggle('active', active);
          btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
      }
    }

    _bindUiEvents() {
      window.addEventListener('resize', () => this.renderer.resize());

      if (this.el.difficultySelector) {
        this.el.difficultySelector.querySelectorAll('[data-difficulty]').forEach((btn) => {
          btn.addEventListener('click', () => {
            this._applyDifficulty(btn.getAttribute('data-difficulty'), true);
            PD.audio.playPop(500);
          });
        });
      }

      this.el.btnContinueCareer.addEventListener('click', () => {
        PD.audio.ensureContext();
        if (this._loadCareerProgress()) {
          this._hideAllModals();
          this.core.startCareerDay(this.core.day);
        }
      });

      this.el.btnNewCareer.addEventListener('click', () => {
        PD.audio.ensureContext();
        this._clearCareerProgress();
        this._hideAllModals();
        this.core.startNewCareer();
        this._saveCareerProgress();
      });

      this.el.btnStartEndless.addEventListener('click', () => {
        PD.audio.ensureContext();
        this._hideAllModals();
        this.core.startEndlessRun();
      });

      this.el.btnOpenLeaderboardMenu.addEventListener('click', () => {
        this._openLeaderboard('ENDLESS');
      });

      this.el.btnOpenHelpMenu.addEventListener('click', () => {
        this._toggleHelpModal(true);
      });

      // HUD buttons
      this.el.btnQuickBuyHud.addEventListener('click', () => {
        if (this.core.mode === 'ENDLESS') {
          this._toggleQuickBuy();
        }
      });

      this.el.btnToggleKeycaps.addEventListener('click', () => {
        this.core.showKeycaps = !this.core.showKeycaps;
        this.el.btnToggleKeycaps.classList.toggle('active', this.core.showKeycaps);
      });

      this.el.btnMute.addEventListener('click', () => {
        PD.audio.toggleMute();
        this._syncMuteButtons();
      });

      this.el.btnHelp.addEventListener('click', () => {
        this._toggleHelpModal();
      });

      this.el.btnPause.addEventListener('click', () => {
        this._togglePauseModal();
      });

      // Pause modal
      this.el.btnResume.addEventListener('click', () => {
        this._togglePauseModal(false);
      });

      this.el.btnRestartDay.addEventListener('click', () => {
        this._hideAllModals();
        if (this.core.mode === 'CAREER') {
          this.core.startCareerDay(this.core.day);
        } else {
          this.core.startEndlessRun();
        }
      });

      this.el.btnQuitToMenu.addEventListener('click', () => {
        this.core.status = 'MENU';
        this._hideAllModals();
        this._refreshCareerContinueButton();
        this.el.mainMenuModal.classList.remove('hidden');
      });

      // Career day summary & shop
      this.el.btnSummaryOpenShop.addEventListener('click', () => {
        this.el.summaryModal.classList.add('hidden');
        this._openShopModal();
      });

      this.el.btnSummaryNextDay.addEventListener('click', () => {
        this.el.summaryModal.classList.add('hidden');
        this.core.startCareerDay(this.core.day);
      });

      this.el.btnSummaryRetryDay.addEventListener('click', () => {
        this.el.summaryModal.classList.add('hidden');
        this.core.startCareerDay(this.core.day);
      });

      this.el.btnShopContinue.addEventListener('click', () => {
        this.shopModalOpen = false;
        this.el.shopModal.classList.add('hidden');
        this._saveCareerProgress();
        this.core.startCareerDay(this.core.day);
      });

      this.el.btnCloseQuickBuy.addEventListener('click', () => {
        this._toggleQuickBuy(false);
      });

      // Endless game over & nickname save
      this.el.btnSaveEndlessScore.addEventListener('click', () => {
        this._submitEndlessLeaderboardEntry();
      });

      this.el.nicknameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this._submitEndlessLeaderboardEntry();
        }
      });

      this.el.btnPlayEndlessAgain.addEventListener('click', () => {
        this._hideAllModals();
        this.core.startEndlessRun();
      });

      this.el.btnEndlessToLeaderboard.addEventListener('click', () => {
        this.el.endlessOverModal.classList.add('hidden');
        this._openLeaderboard('ENDLESS');
      });

      this.el.btnEndlessToMenu.addEventListener('click', () => {
        this.core.status = 'MENU';
        this._hideAllModals();
        this._refreshCareerContinueButton();
        this.el.mainMenuModal.classList.remove('hidden');
      });

      // Leaderboard modal
      this.el.tabLbEndless.addEventListener('click', () => {
        this.activeLeaderboardTab = 'ENDLESS';
        this._renderLeaderboardTable();
      });

      this.el.tabLbCareer.addEventListener('click', () => {
        this.activeLeaderboardTab = 'CAREER';
        this._renderLeaderboardTable();
      });

      this.el.btnCloseLeaderboard.addEventListener('click', () => {
        this.leaderboardOpen = false;
        this.el.leaderboardModal.classList.add('hidden');
      });

      this.el.btnCloseHelp.addEventListener('click', () => {
        this._toggleHelpModal(false);
      });
    }

    _bindCanvasInput() {
      this.canvas.addEventListener('pointerdown', (e) => {
        PD.audio.ensureContext();
        if (this.core.status !== 'PLAYING') return;
        const pt = this.renderer.clientToVirtual(e.clientX, e.clientY);
        this._handleVirtualPointClick(pt.x, pt.y);
      });
    }

    _handleVirtualPointClick(x, y) {
      // 1. Check waiting queue customer click (optional explicit customer selection)
      for (const cust of this.core.waitingQueue) {
        if (Math.hypot(x - cust.x, y - cust.y) <= 34) {
          this.core.selectWaitingCustomer(cust.id);
          PD.audio.playPop(600);
          return;
        }
      }

      // 2. Check Kitchen Slots (Q, W, E, R)
      for (const slot of PD.RINK_LAYOUT.kitchenSlots) {
        if (Math.abs(x - slot.x) <= 32 && Math.abs(y - slot.y) <= 30) {
          this.core.handleKitchenSlotAction(slot.id);
          PD.audio.playPop(540);
          return;
        }
      }

      // 3. Check Trash Bin
      const tb = PD.RINK_LAYOUT.trashBin;
      if (Math.abs(x - tb.x) <= 28 && Math.abs(y - tb.y) <= 28) {
        this.core.handleTrashAction();
        PD.audio.playPop(420);
        return;
      }

      // 4. Check 6 Dining Tables
      for (const tLayout of PD.RINK_LAYOUT.tables) {
        if (Math.hypot(x - tLayout.x, y - (tLayout.y - 4)) <= 48 ||
            Math.hypot(x - tLayout.seatX, y - tLayout.seatY) <= 32) {
          this.core.handleTableAction(tLayout.id);
          return;
        }
      }
    }

    /**
     * Physical event.code keyboard shortcut handler (works identically when OS layout is Hebrew).
     * Automatically disabled when typing inside an <input> / <textarea>.
     */
    _bindKeyboardShortcuts() {
      window.addEventListener('keydown', (e) => {
        const activeTag = document.activeElement ? document.activeElement.tagName : '';
        if (
          activeTag === 'INPUT' ||
          activeTag === 'TEXTAREA' ||
          (document.activeElement && document.activeElement.isContentEditable)
        ) {
          return;
        }

        const code = e.code;

        // Global audio mute (KeyM) & keyboard cheat sheet (KeyH)
        if (code === 'KeyM') {
          e.preventDefault();
          PD.audio.toggleMute();
          this._syncMuteButtons();
          return;
        }

        if (code === 'KeyH') {
          e.preventDefault();
          this._toggleHelpModal();
          return;
        }

        // Direct 1..5 purchase when Shop Modal or Endless Quick-Buy Overlay is open
        if (this.shopModalOpen || this.quickBuyOpen) {
          if (/^Digit[1-5]$/.test(code)) {
            e.preventDefault();
            const slotNum = Number(code.slice(5));
            this._attemptBuyUpgradeFromUI(slotNum);
            return;
          }
          if (code === 'KeyU' && this.quickBuyOpen) {
            e.preventDefault();
            this._toggleQuickBuy(false);
            return;
          }
          if (code === 'Escape') {
            e.preventDefault();
            if (this.quickBuyOpen) this._toggleQuickBuy(false);
            return;
          }
        }

        // Escape closes help/leaderboard or toggles pause
        if (code === 'Escape') {
          if (this.helpOpen) {
            this._toggleHelpModal(false);
            return;
          }
          if (this.leaderboardOpen) {
            this.leaderboardOpen = false;
            this.el.leaderboardModal.classList.add('hidden');
            return;
          }
        }

        // Toggle Pause (Space or KeyP) during active run
        if (code === 'Space' || code === 'KeyP') {
          if (this.core.status === 'PLAYING' || this.core.status === 'PAUSED') {
            e.preventDefault();
            this._togglePauseModal();
            return;
          }
        }

        // Toggle Quick-Buy Overlay in Endless Mode (KeyU)
        if (code === 'KeyU' && this.core.mode === 'ENDLESS' &&
            (this.core.status === 'PLAYING' || this.core.status === 'PAUSED')) {
          e.preventDefault();
          this._toggleQuickBuy();
          return;
        }

        // Active gameplay shortcuts
        if (this.core.status !== 'PLAYING') return;

        // Instant Shift + Digit1..Digit5 mid-run quick-buy in Endless Mode
        if (e.shiftKey && /^Digit[1-5]$/.test(code) && this.core.mode === 'ENDLESS') {
          e.preventDefault();
          const slotNum = Number(code.slice(5));
          this._attemptBuyUpgradeFromUI(slotNum);
          return;
        }

        // Context-aware Table Actions: Digit1..Digit6
        if (!e.shiftKey && /^Digit[1-6]$/.test(code)) {
          e.preventDefault();
          const tableId = Number(code.slice(5));
          this.core.handleTableAction(tableId);
          return;
        }

        // Quick Dish Pickup: KeyQ, KeyW, KeyE, KeyR -> slots 0..3
        const kitchenKeyMap = { KeyQ: 0, KeyW: 1, KeyE: 2, KeyR: 3 };
        if (Object.prototype.hasOwnProperty.call(kitchenKeyMap, code)) {
          e.preventDefault();
          this.core.handleKitchenSlotAction(kitchenKeyMap[code]);
          PD.audio.playPop(540);
          return;
        }

        // Trash Bin: KeyT
        if (code === 'KeyT') {
          e.preventDefault();
          this.core.handleTrashAction();
          PD.audio.playPop(420);
          return;
        }

        // Clear pending action queue: Backspace
        if (code === 'Backspace') {
          e.preventDefault();
          this.core.clearWaiterQueue();
        }
      });
    }

    _handleGameEvent(type, payload) {
      switch (type) {
        case 'CUSTOMER_SEATED':
          PD.audio.playSeat();
          break;
        case 'ORDER_TAKEN':
          PD.audio.playPop(560);
          break;
        case 'DISH_READY':
          PD.audio.playKitchenBell();
          break;
        case 'DISH_PICKED_UP':
        case 'FOOD_DELIVERED':
          PD.audio.playServe();
          break;
        case 'DISH_TRASHED':
          PD.audio.playTrash();
          break;
        case 'TIP_COLLECTED':
          PD.audio.playCash(payload.combo || 1);
          if (payload.table) {
            this.renderer.spawnCoinBurst(
              payload.table.layout.x,
              payload.table.layout.y - 14,
              Math.min(18, 7 + Math.round((payload.amount || 0) / 4))
            );
          }
          if (this.quickBuyOpen) this._renderShopCards(this.el.quickBuyItems, true);
          break;
        case 'COMBO_CHAIN':
          if (this.quickBuyOpen) this._renderShopCards(this.el.quickBuyItems, true);
          break;
        case 'WAITER_SKATING':
          PD.audio.playSkateSwoosh();
          break;
        case 'CRITIC_BONUS':
          PD.audio.playCriticBonus();
          // Heart sparkles over every guest whose patience was boosted
          for (const c of this.core.waitingQueue) this.renderer.spawnHeartBurst(c.x, c.y - 52, 3);
          for (const t of this.core.tables) {
            if (t.customer) this.renderer.spawnHeartBurst(t.customer.x, t.customer.y - 52, 3);
          }
          if (payload.table) this.renderer.spawnCoinBurst(payload.table.layout.x, payload.table.layout.y - 20, 8);
          if (this.quickBuyOpen) this._renderShopCards(this.el.quickBuyItems, true);
          break;
        case 'RUSH_HOUR':
          PD.audio.playRushHour();
          break;
        case 'ANGRY_WALKOUT':
          PD.audio.playAngrySquawk();
          break;
        case 'HEART_LOST':
          PD.audio.playHeartLost();
          break;
        case 'UPGRADE_BOUGHT':
          PD.audio.playUpgrade();
          if (this.shopModalOpen) this._renderShopCards(this.el.shopItemsContainer, false);
          if (this.quickBuyOpen) this._renderShopCards(this.el.quickBuyItems, true);
          if (this.core.mode === 'CAREER') this._saveCareerProgress();
          break;
        case 'CAREER_DAY_ENDED':
          PD.audio.playFanfare(payload.passed);
          this._onCareerDayEnded(payload);
          break;
        case 'ENDLESS_GAME_OVER':
          PD.audio.playFanfare(false);
          this._onEndlessGameOver(payload);
          break;
      }
    }

    _onCareerDayEnded(payload) {
      if (payload.passed) {
        // Advance saved day to next day & record Career Leaderboard milestone
        const completedDay = this.core.day;
        PD.leaderboard.recordCareerScore({
          runId: this.core.careerRunId,
          difficulty: this.core.difficultyId,
          name: `קריירה - יום ${completedDay}`,
          highestDay: completedDay,
          totalCashEarned: this.core.economy.totalCashEarned,
          bestCombo: this.core.bestCombo
        });
        this.core.day = completedDay + 1;
        this._saveCareerProgress();

        this.el.summaryTitle.textContent = `🎉 משמרת יום ${completedDay} הושלמה בהצלחה!`;
        this.el.summarySubtitle.textContent = 'עמדת ביעד היומי! אפשר לשדרג את המסעדה לקראת מחר.';
        this.el.btnSummaryOpenShop.classList.remove('hidden');
        this.el.btnSummaryNextDay.classList.remove('hidden');
        this.el.btnSummaryRetryDay.classList.add('hidden');
      } else {
        this.el.summaryTitle.textContent = `❄️ משמרת יום ${payload.day} לא הגיעה ליעד`;
        this.el.summarySubtitle.textContent = 'לא נורא! הכסף שצברת נשמר בארנק — שדרג ונסה שוב את היום.';
        this._saveCareerProgress();
        this.el.btnSummaryOpenShop.classList.remove('hidden');
        this.el.btnSummaryNextDay.classList.add('hidden');
        this.el.btnSummaryRetryDay.classList.remove('hidden');
      }

      this.el.summaryDayEarned.textContent = `$${payload.dayCashEarned}`;
      this.el.summaryDayGoal.textContent = `$${payload.dailyGoal}`;
      this.el.summaryWallet.textContent = `$${this.core.economy.currentCash}`;
      this.el.summaryServed.textContent = String(this.core.customersServed);
      this.el.summaryCombo.textContent = `x${this.core.bestCombo}`;
      this.el.summaryModal.classList.remove('hidden');
    }

    _onEndlessGameOver(payload) {
      this._toggleQuickBuy(false);
      this.el.endlessTotalEarned.textContent = `$${payload.totalCashEarned}`;
      this.el.endlessTimeSurvived.textContent = PD.formatDuration(payload.timeSurvived);
      this.el.endlessServedCount.textContent = String(payload.customersServed);
      this.el.endlessBestCombo.textContent = `x${payload.bestCombo}`;

      const qualifies = PD.leaderboard.qualifiesForEndless(
        payload.totalCashEarned,
        payload.timeSurvived
      );
      if (qualifies) {
        this.el.nicknameFormWrap.classList.remove('hidden');
        this.el.btnSaveEndlessScore.disabled = false;
        setTimeout(() => {
          this.el.nicknameInput.focus();
          this.el.nicknameInput.select();
        }, 60);
      } else {
        this.el.nicknameFormWrap.classList.add('hidden');
      }

      this.el.endlessOverModal.classList.remove('hidden');
    }

    _submitEndlessLeaderboardEntry() {
      const name = this.el.nicknameInput.value.trim() || 'פינגווין אלוף';
      const saved = PD.leaderboard.recordEndlessScore({
        name,
        totalCashEarned: this.core.economy.totalCashEarned,
        timeSurvived: this.core.elapsedTime,
        customersServed: this.core.customersServed,
        bestCombo: this.core.bestCombo,
        difficulty: this.core.difficultyId
      });
      this.lastHighlightedScoreId = saved.entry.id;
      this.el.nicknameFormWrap.classList.add('hidden');
      this.el.endlessOverModal.classList.add('hidden');
      this._openLeaderboard('ENDLESS');
    }

    _openShopModal() {
      this.shopModalOpen = true;
      this._renderShopCards(this.el.shopItemsContainer, false);
      this.el.shopModal.classList.remove('hidden');
    }

    _toggleQuickBuy(forceState) {
      if (this.core.mode !== 'ENDLESS') return;
      const next = typeof forceState === 'boolean' ? forceState : !this.quickBuyOpen;
      this.quickBuyOpen = next;
      if (next) {
        this._renderShopCards(this.el.quickBuyItems, true);
        this.el.quickBuyDrawer.classList.remove('hidden');
      } else {
        this.el.quickBuyDrawer.classList.add('hidden');
      }
    }

    _attemptBuyUpgradeFromUI(slotNum) {
      const res = this.core.buyUpgrade(slotNum);
      if (!res.ok) {
        if (res.reason === 'INSUFFICIENT_CASH') {
          this.core.addPopup('אין מספיק כסף בארנק!', this.core.waiter.x, this.core.waiter.y - 38, '#fca5a5', 15);
        } else if (res.reason === 'MAX_LEVEL') {
          this.core.addPopup('שדרוג ברמה מקסימלית!', this.core.waiter.x, this.core.waiter.y - 38, '#fde047', 15);
        }
      }
      this._updateHud();
    }

    _renderShopCards(container, compact = false) {
      if (!container) return;
      if (this.el.shopWalletAmount) {
        this.el.shopWalletAmount.textContent = `$${this.core.economy.currentCash}`;
      }
      if (this.el.quickBuyWallet) {
        this.el.quickBuyWallet.textContent = `$${this.core.economy.currentCash}`;
      }

      container.innerHTML = '';
      for (const def of PD.UPGRADE_CATALOG) {
        const lvl = this.core.upgrades[def.id] || 0;
        const cost = PD.Shop.getUpgradeCost(this.core.upgrades, def.id);
        const isMax = cost === null;
        const affordable = !isMax && this.core.economy.currentCash >= cost;

        const card = document.createElement('div');
        card.className = 'shop-card' + (compact ? ' compact' : '') + (isMax ? ' maxed' : '');

        const pips = Array.from({ length: def.maxLevel }, (_, idx) =>
          `<span class="lvl-pip ${idx < lvl ? 'filled' : ''}"></span>`
        ).join('');

        card.innerHTML = `
          <div class="shop-card-header">
            <span class="shop-key-badge">${def.slotNumber}</span>
            <span class="shop-icon">${def.icon}</span>
            <div class="shop-title-group">
              <h4>${def.name}</h4>
              <div class="lvl-pips">${pips}</div>
            </div>
          </div>
          <p class="shop-desc">${def.description}</p>
          <button type="button" class="btn-buy ${affordable ? 'affordable' : ''}" ${(!affordable || isMax) ? 'disabled' : ''}>
            ${isMax ? 'מקסימום ✔' : `קנה ב-$${cost}`}
          </button>
        `;

        const btn = card.querySelector('.btn-buy');
        btn.addEventListener('click', () => {
          this._attemptBuyUpgradeFromUI(def.slotNumber);
        });

        container.appendChild(card);
      }
    }

    _openLeaderboard(tab = 'ENDLESS') {
      this.activeLeaderboardTab = tab;
      this.leaderboardOpen = true;
      this._renderLeaderboardTable();
      this.el.leaderboardModal.classList.remove('hidden');
    }

    _diffTagHtml(id) {
      const d = DIFFICULTIES[id] || DIFFICULTIES.NORMAL;
      return `<span class="diff-tag diff-${d.id.toLowerCase()}">${d.label}</span>`;
    }

    _renderLeaderboardTable() {
      this.el.tabLbEndless.classList.toggle('active', this.activeLeaderboardTab === 'ENDLESS');
      this.el.tabLbCareer.classList.toggle('active', this.activeLeaderboardTab === 'CAREER');

      if (this.activeLeaderboardTab === 'ENDLESS') {
        const scores = PD.leaderboard.getEndlessScores();
        if (scores.length === 0) {
          this.el.leaderboardTableWrap.innerHTML =
            '<p class="empty-lb">עדיין אין שיאים במצב אינסופי — צא למשמרת הראשונה!</p>';
          return;
        }
        const rows = scores.map((s, idx) => {
          const hi = s.id === this.lastHighlightedScoreId ? 'highlight-row' : '';
          return `
            <tr class="${hi}">
              <td>${idx + 1}</td>
              <td>${this._escapeHtml(s.name)}</td>
              <td>${this._diffTagHtml(s.difficulty)}</td>
              <td class="cash-cell">$${s.totalCashEarned}</td>
              <td>${PD.formatDuration(s.timeSurvived)}</td>
              <td>${s.customersServed}</td>
              <td>x${s.bestCombo}</td>
              <td>${this._escapeHtml(s.dateStr || '')}</td>
            </tr>
          `;
        }).join('');

        this.el.leaderboardTableWrap.innerHTML = `
          <table class="lb-table">
            <thead>
              <tr>
                <th>#</th>
                <th>כינוי</th>
                <th>קושי</th>
                <th>סה״כ הרווחת</th>
                <th>זמן הישרדות</th>
                <th>לקוחות</th>
                <th>שיא קומבו</th>
                <th>תאריך</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        `;
      } else {
        const scores = PD.leaderboard.getCareerScores();
        if (scores.length === 0) {
          this.el.leaderboardTableWrap.innerHTML =
            '<p class="empty-lb">עדיין אין שיאים במצב קריירה — השלם את היום הראשון!</p>';
          return;
        }
        const rows = scores.map((s, idx) => `
          <tr>
            <td>${idx + 1}</td>
            <td>${this._escapeHtml(s.name)}</td>
            <td>${this._diffTagHtml(s.difficulty)}</td>
            <td>יום ${s.highestDay}</td>
            <td class="cash-cell">$${s.totalCashEarned}</td>
            <td>x${s.bestCombo || 1}</td>
            <td>${this._escapeHtml(s.dateStr || '')}</td>
          </tr>
        `).join('');

        this.el.leaderboardTableWrap.innerHTML = `
          <table class="lb-table">
            <thead>
              <tr>
                <th>#</th>
                <th>ריצה</th>
                <th>קושי</th>
                <th>יום שיא</th>
                <th>סה״כ הכנסות</th>
                <th>שיא קומבו</th>
                <th>תאריך</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        `;
      }
    }

    _togglePauseModal(forceOpen) {
      if (this.core.status !== 'PLAYING' && this.core.status !== 'PAUSED') return;
      const shouldPause = typeof forceOpen === 'boolean' ? forceOpen : this.core.status === 'PLAYING';
      if (shouldPause) {
        this.core.status = 'PAUSED';
        this.el.pauseModal.classList.remove('hidden');
      } else {
        this.core.status = 'PLAYING';
        this.el.pauseModal.classList.add('hidden');
      }
    }

    _toggleHelpModal(forceOpen) {
      const next = typeof forceOpen === 'boolean' ? forceOpen : !this.helpOpen;
      this.helpOpen = next;
      this.el.helpModal.classList.toggle('hidden', !next);
    }

    _hideAllModals() {
      this.shopModalOpen = false;
      this.quickBuyOpen = false;
      this.helpOpen = false;
      this.leaderboardOpen = false;

      [
        this.el.mainMenuModal,
        this.el.pauseModal,
        this.el.summaryModal,
        this.el.shopModal,
        this.el.quickBuyDrawer,
        this.el.endlessOverModal,
        this.el.leaderboardModal,
        this.el.helpModal
      ].forEach((m) => m && m.classList.add('hidden'));
    }

    _syncMuteButtons() {
      if (!this.el.btnMute) return;
      this.el.btnMute.textContent = PD.audio.muted ? '🔇 מושתק' : '🔊 סאונד';
      this.el.btnMute.classList.toggle('muted', PD.audio.muted);
    }

    _saveCareerProgress() {
      try {
        const data = {
          careerRunId: this.core.careerRunId,
          day: this.core.day,
          currentCash: this.core.economy.currentCash,
          totalCashEarned: this.core.economy.totalCashEarned,
          upgrades: this.core.upgrades,
          bestCombo: this.core.bestCombo,
          difficulty: this.core.difficultyId
        };
        localStorage.setItem(CAREER_SAVE_KEY, JSON.stringify(data));
      } catch (_) {}
      this._refreshCareerContinueButton();
    }

    _loadCareerProgress() {
      try {
        const raw = localStorage.getItem(CAREER_SAVE_KEY);
        if (!raw) return false;
        const data = JSON.parse(raw);
        if (!data || typeof data.day !== 'number') return false;
        this.core.careerRunId = data.careerRunId || ('car_' + Date.now());
        this.core.day = Math.max(1, data.day);
        this.core.economy.currentCash = Math.max(0, data.currentCash || 0);
        this.core.economy.totalCashEarned = Math.max(0, data.totalCashEarned || 0);
        this.core.upgrades = Object.assign(PD.Shop.createDefaultUpgrades(), data.upgrades || {});
        this.core.bestCombo = Math.max(1, data.bestCombo || 1);
        this.core.recomputeUpgradeStats();
        if (data.difficulty && DIFFICULTIES[data.difficulty]) {
          this._applyDifficulty(data.difficulty, true);
        }
        return true;
      } catch (_) {
        return false;
      }
    }

    _clearCareerProgress() {
      try {
        localStorage.removeItem(CAREER_SAVE_KEY);
      } catch (_) {}
      this._refreshCareerContinueButton();
    }

    _refreshCareerContinueButton() {
      if (!this.el.btnContinueCareer) return;
      try {
        const raw = localStorage.getItem(CAREER_SAVE_KEY);
        if (raw) {
          const data = JSON.parse(raw);
          if (data && data.day >= 1) {
            this.el.btnContinueCareer.classList.remove('hidden');
            this.el.btnContinueCareer.textContent = `▶ המשך קריירה (יום ${data.day} • ארנק $${data.currentCash || 0})`;
            return;
          }
        }
      } catch (_) {}
      this.el.btnContinueCareer.classList.add('hidden');
    }

    _updateHud() {
      const c = this.core;
      const isEndless = c.mode === 'ENDLESS';

      this.el.hudModeBadge.textContent = isEndless ? 'מצב אינסופי' : 'מצב קריירה';
      if (this.el.hudDifficulty) {
        this.el.hudDifficulty.textContent = `קושי: ${c.difficulty.label}`;
        this.el.hudDifficulty.className = `diff-pill diff-${c.difficultyId.toLowerCase()}`;
      }
      this.el.hudDayWave.textContent = isEndless ? `גל ${c.wave}` : `יום ${c.day}`;

      this.el.hudTimerWrap.classList.toggle('hidden', isEndless);
      this.el.hudGoalWrap.classList.toggle('hidden', isEndless);
      this.el.hudHeartsWrap.classList.toggle('hidden', !isEndless);
      this.el.btnQuickBuyHud.classList.toggle('hidden', !isEndless);

      if (!isEndless) {
        this.el.hudTimer.textContent = c.entranceClosed
          ? 'סגירה'
          : PD.formatDuration(Math.ceil(c.shiftTimer));
        this.el.hudTimer.classList.toggle('rush', c.rushHourActive);
        this.el.hudGoal.textContent = `$${c.economy.dayCashEarned} / $${c.dailyGoal}`;
        this.el.hudGoal.classList.toggle('goal-met', c.economy.dayCashEarned >= c.dailyGoal);
      } else {
        const heartsStr =
          '❤️'.repeat(c.hearts) + '🖤'.repeat(Math.max(0, c.maxHearts - c.hearts));
        this.el.hudHearts.textContent = `${heartsStr} (${PD.formatDuration(c.elapsedTime)})`;
      }

      this.el.hudCash.textContent = `$${c.economy.currentCash}`;
      this.el.hudTotalScore.textContent = `$${c.economy.totalCashEarned}`;
      this.el.hudCombo.textContent = c.comboMultiplier > 1 ? `x${c.comboMultiplier}` : 'x1';
      this.el.hudCombo.classList.toggle('combo-hot', c.comboMultiplier >= 1.5);

      if (this.quickBuyOpen && this.el.quickBuyWallet) {
        this.el.quickBuyWallet.textContent = `$${c.economy.currentCash}`;
      }

      // Contextual Hebrew tutorial hint bar
      if (this.el.tutorialBanner) {
        if (c.entranceClosed) {
          this.el.tutorialBanner.textContent = 'הדלתות נסגרו! סיים להגיש ולאסוף טיפים מכל השולחנות כדי לסיים את היום.';
        } else if (c.waitingQueue.length > 0 && c.tables.some((t) => c.isTableAvailableForSeating(t))) {
          this.el.tutorialBanner.textContent = 'טיפ: לחץ על שולחן פנוי (או מקשים 1–6) כדי להושיב לקוח מיד! מקשי Q/W/E/R אוספים מנות מהמטבח.';
        } else if (isEndless) {
          this.el.tutorialBanner.textContent = 'טיפ אינסופי: לחץ U לשדרוג מהיר (או Shift+1..5 לקנייה מיידית) • שרשר פעולות זהות לקומבו כפול!';
        } else {
          this.el.tutorialBanner.textContent = 'שרשר פעולות זהות ברצף (למשל איסוף טיפים או הגשת מנות) לבניית קומבו עד x3! (H לעזרה במקלדת)';
        }
      }
    }

    _escapeHtml(str) {
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    _loop(timestamp) {
      const dt = Math.min(0.05, Math.max(0.001, (timestamp - this.lastFrameTime) / 1000));
      this.lastFrameTime = timestamp;

      this.core.update(dt);
      this._updateHud();
      this.renderer.render(this.core, dt);

      requestAnimationFrame((ts) => this._loop(ts));
    }
  }

  PD.DIFFICULTIES = DIFFICULTIES;
  PD.getDifficulty = getDifficulty;
  PD.GameCore = GameCore;
  PD.BrowserGameApp = BrowserGameApp;
  PD.computeCareerDailyGoal = computeCareerDailyGoal;
  PD.computeCareerShiftDuration = computeCareerShiftDuration;
  PD.computeEndlessDifficulty = computeEndlessDifficulty;
  PD.streakToComboMultiplier = streakToComboMultiplier;

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    window.addEventListener('DOMContentLoaded', () => {
      PD.app = new BrowserGameApp();
    });
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      DIFFICULTIES,
      getDifficulty,
      GameCore,
      computeCareerDailyGoal,
      computeCareerShiftDuration,
      computeEndlessDifficulty,
      streakToComboMultiplier
    };
  }
})(typeof window !== 'undefined' ? window : globalThis);
