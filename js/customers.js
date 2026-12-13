/**
 * js/customers.js
 * Customer Finite State Machine, 4 Dishes, and 4 Customer Archetypes
 * (Regular, Impatient VIP, Relaxed Family, and Food Critic).
 */
(function (root) {
  'use strict';

  const PD = root.PD = root.PD || {};

  const CustomerState = {
    WAITING_IN_LINE: 'WAITING_IN_LINE',
    WALKING_TO_TABLE: 'WALKING_TO_TABLE',
    READING_MENU: 'READING_MENU',
    READY_TO_ORDER: 'READY_TO_ORDER',
    WAITING_FOR_FOOD: 'WAITING_FOR_FOOD',
    EATING: 'EATING',
    LEAVING_TIP: 'LEAVING_TIP',
    ANGRY_EXIT: 'ANGRY_EXIT',
    DONE: 'DONE'
  };

  const DISHES = [
    { id: 'fish', name: 'דג צלוי', shortName: 'דג', color: '#f59e0b' },
    { id: 'sushi', name: 'סושי קרח', shortName: 'סושי', color: '#ec4899' },
    { id: 'soup', name: 'מרק חם', shortName: 'מרק', color: '#10b981' },
    { id: 'cake', name: 'עוגת דגים', shortName: 'עוגה', color: '#8b5cf6' }
  ];

  const ARCHETYPES = {
    REGULAR: {
      id: 'REGULAR',
      name: 'רגיל',
      patienceSeconds: 34,
      eatSeconds: 5.5,
      menuSeconds: 2.1,
      basePrice: 18,
      maxTip: 9,
      tipMultiplier: 1.0,
      criticBonus: 0,
      bodyColor: '#1e293b',
      bellyColor: '#f8fafc',
      accentColor: '#38bdf8',
      accessory: 'none'
    },
    VIP: {
      id: 'VIP',
      name: 'ממהר / VIP',
      patienceSeconds: 22,
      eatSeconds: 4.8,
      menuSeconds: 1.6,
      basePrice: 20,
      maxTip: 11,
      tipMultiplier: 2.0, // 2x tip multiplier
      criticBonus: 0,
      bodyColor: '#1e1b4b',
      bellyColor: '#fef9c3',
      accentColor: '#fbbf24',
      accessory: 'crown'
    },
    RELAXED: {
      id: 'RELAXED',
      name: 'משפחה / רגוע',
      patienceSeconds: 48,
      eatSeconds: 7.4,
      menuSeconds: 2.6,
      basePrice: 20,
      maxTip: 10,
      tipMultiplier: 1.0,
      criticBonus: 0,
      bodyColor: '#134e4a',
      bellyColor: '#f0fdf4',
      accentColor: '#34d399',
      accessory: 'scarf'
    },
    CRITIC: {
      id: 'CRITIC',
      name: 'מבקר מסעדות',
      patienceSeconds: 27,
      eatSeconds: 5.2,
      menuSeconds: 1.9,
      basePrice: 25,
      maxTip: 15,
      tipMultiplier: 1.25,
      criticBonus: 40, // Awarded if served while patienceRatio >= 0.45
      bodyColor: '#4c1d95',
      bellyColor: '#fdf2f8',
      accentColor: '#f43f5e',
      accessory: 'monocle'
    }
  };

  let nextCustomerId = 1;

  function pickRandomDish(rng = Math.random) {
    const idx = Math.floor(rng() * DISHES.length) % DISHES.length;
    return DISHES[idx].id;
  }

  function getDishDef(dishId) {
    return DISHES.find((d) => d.id === dishId) || DISHES[0];
  }

  /**
   * Selects an archetype based on mode, day/wave, and difficulty index D.
   * Critic only spawns from Day 2+ (Career) or Wave 2+ (D >= 2 in Endless).
   */
  function pickArchetype({ mode = 'CAREER', day = 1, difficultyIndex = 1, rng = Math.random }) {
    const canSpawnCritic = mode === 'CAREER' ? day >= 2 : difficultyIndex >= 2.0;
    const progress = mode === 'CAREER' ? Math.max(0, day - 1) : Math.max(0, difficultyIndex - 1);

    const criticWeight = canSpawnCritic ? Math.min(0.18, 0.08 + progress * 0.018) : 0;
    const vipWeight = Math.min(0.32, 0.13 + progress * 0.028);
    const relaxedWeight = Math.max(0.12, 0.18 - progress * 0.008);
    const regularWeight = Math.max(0.32, 1 - criticWeight - vipWeight - relaxedWeight);

    const roll = rng();
    if (roll < criticWeight) return 'CRITIC';
    if (roll < criticWeight + vipWeight) return 'VIP';
    if (roll < criticWeight + vipWeight + relaxedWeight) return 'RELAXED';
    return 'REGULAR';
  }

  class Customer {
    constructor({
      archetypeId = 'REGULAR',
      dishId = null,
      x = 80,
      y = 500,
      patienceScale = 1.0,
      rng = Math.random
    } = {}) {
      this.id = nextCustomerId++;
      this.archetype = ARCHETYPES[archetypeId] || ARCHETYPES.REGULAR;
      this.archetypeId = this.archetype.id;
      this.desiredDish = dishId || pickRandomDish(rng);

      this.state = CustomerState.WAITING_IN_LINE;
      this.x = x;
      this.y = y;
      this.targetX = x;
      this.targetY = y;
      this.walkSpeed = 205;
      this.waddlePhase = rng() * Math.PI * 2;

      // Patience pool (100 max, drains per second depending on archetype & difficulty)
      this.maxPatience = 100;
      this.patience = 100;
      // Base drain per second = 100 / effectivePatienceSeconds
      this.baseDrainPerSec = (100 / this.archetype.patienceSeconds) * patienceScale;

      this.stateTimer = 0;
      this.tableId = null;
      this.seatX = x;
      this.seatY = y;
      this.queueIndex = 0;

      // Track whether fast service critic bonus was triggered upon food delivery
      this.earnedCriticBonus = false;
      this.patienceAtDelivery = 1;
      this.calculatedPayout = 0;
      this.exitTarget = { x: 60, y: 560 };
    }

    get patienceRatio() {
      return Math.max(0, Math.min(1, this.patience / this.maxPatience));
    }

    isDrainingPatience() {
      return (
        this.state === CustomerState.WAITING_IN_LINE ||
        this.state === CustomerState.READY_TO_ORDER ||
        this.state === CustomerState.WAITING_FOR_FOOD
      );
    }

    boostPatience(percentPoints = 25) {
      if (this.state === CustomerState.ANGRY_EXIT || this.state === CustomerState.DONE) return;
      this.patience = Math.min(this.maxPatience, this.patience + percentPoints);
    }

    assignQueueSpot(spot) {
      this.queueIndex = spot.index;
      this.targetX = spot.x;
      this.targetY = spot.y;
    }

    seatAtTable(tableDef) {
      if (this.state !== CustomerState.WAITING_IN_LINE) return false;
      this.tableId = tableDef.id;
      this.seatX = tableDef.seatX;
      this.seatY = tableDef.seatY;
      this.targetX = tableDef.seatX;
      this.targetY = tableDef.seatY;
      this.state = CustomerState.WALKING_TO_TABLE;
      // Small patience relief when finally seated
      this.boostPatience(10);
      return true;
    }

    takeOrder() {
      if (this.state !== CustomerState.READY_TO_ORDER) return null;
      this.state = CustomerState.WAITING_FOR_FOOD;
      this.boostPatience(12);
      return this.desiredDish;
    }

    deliverDish(dishId) {
      if (this.state !== CustomerState.WAITING_FOR_FOOD) {
        return { accepted: false };
      }
      if (dishId !== this.desiredDish) {
        return { accepted: false, wrongDish: true };
      }

      this.patienceAtDelivery = this.patienceRatio;
      const fastCritic =
        this.archetypeId === 'CRITIC' && this.patienceAtDelivery >= 0.45;
      this.earnedCriticBonus = fastCritic;

      this.state = CustomerState.EATING;
      this.stateTimer = this.archetype.eatSeconds;

      return {
        accepted: true,
        criticTriggered: fastCritic,
        criticBonus: fastCritic ? this.archetype.criticBonus : 0
      };
    }

    computePayout() {
      const tipRatio = Math.max(0.15, this.patienceRatio);
      const rawTip = this.archetype.maxTip * tipRatio * this.archetype.tipMultiplier;
      return Math.round(this.archetype.basePrice + rawTip);
    }

    /**
     * Advances customer movement, timers, and patience.
     * Returns an event descriptor when a notable transition occurs:
     *   { event: 'ANGRY_WALKOUT' | 'FINISHED_EATING' | 'EXITED', customer: this }
     */
    update(dt, {
      queueDecayMult = 1.0,
      tableDecayMult = 1.0,
      criticAuraActive = false
    } = {}) {
      if (this.state === CustomerState.DONE) return null;

      // Move smoothly toward target coordinates if not there
      const dx = this.targetX - this.x;
      const dy = this.targetY - this.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 1.5) {
        const step = Math.min(dist, this.walkSpeed * dt);
        this.x += (dx / dist) * step;
        this.y += (dy / dist) * step;
        this.waddlePhase += dt * 13;
      } else {
        this.x = this.targetX;
        this.y = this.targetY;
      }

      // State transitions
      if (this.state === CustomerState.WALKING_TO_TABLE) {
        if (dist <= 2.5) {
          this.state = CustomerState.READING_MENU;
          this.stateTimer = this.archetype.menuSeconds;
        }
        return null;
      }

      if (this.state === CustomerState.READING_MENU) {
        this.stateTimer -= dt;
        if (this.stateTimer <= 0) {
          this.state = CustomerState.READY_TO_ORDER;
        }
        return null;
      }

      if (this.state === CustomerState.EATING) {
        this.stateTimer -= dt;
        if (this.stateTimer <= 0) {
          this.calculatedPayout = this.computePayout();
          this.state = CustomerState.LEAVING_TIP;
          this.targetX = this.exitTarget.x;
          this.targetY = this.exitTarget.y;
          return { event: 'FINISHED_EATING', customer: this, payout: this.calculatedPayout };
        }
        return null;
      }

      if (this.state === CustomerState.LEAVING_TIP || this.state === CustomerState.ANGRY_EXIT) {
        if (dist <= 3) {
          this.state = CustomerState.DONE;
          return { event: 'EXITED', customer: this };
        }
        return null;
      }

      // Patience drain in WAITING_IN_LINE, READY_TO_ORDER, WAITING_FOR_FOOD
      if (this.isDrainingPatience()) {
        const zoneMult =
          this.state === CustomerState.WAITING_IN_LINE ? queueDecayMult : tableDecayMult;
        const auraMult = criticAuraActive ? 0.6 : 1.0;
        this.patience -= this.baseDrainPerSec * zoneMult * auraMult * dt;

        if (this.patience <= 0) {
          this.patience = 0;
          this.state = CustomerState.ANGRY_EXIT;
          this.walkSpeed = 255;
          this.targetX = this.exitTarget.x;
          this.targetY = this.exitTarget.y;
          return { event: 'ANGRY_WALKOUT', customer: this };
        }
      }

      return null;
    }
  }

  PD.CustomerState = CustomerState;
  PD.DISHES = DISHES;
  PD.ARCHETYPES = ARCHETYPES;
  PD.pickRandomDish = pickRandomDish;
  PD.getDishDef = getDishDef;
  PD.pickArchetype = pickArchetype;
  PD.Customer = Customer;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      CustomerState,
      DISHES,
      ARCHETYPES,
      pickRandomDish,
      getDishDef,
      pickArchetype,
      Customer
    };
  }
})(typeof window !== 'undefined' ? window : globalThis);
