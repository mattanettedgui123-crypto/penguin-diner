/**
 * js/shop.js
 * Upgrade catalog, stat modifiers, and purchase helper.
 * Strictly deducts costs ONLY from `currentCash` so `totalCashEarned` / `dayCashEarned` never drop.
 */
(function (root) {
  'use strict';

  const PD = root.PD = root.PD || {};

  const UPGRADE_CATALOG = [
    {
      id: 'skates',
      slotNumber: 1,
      keyCode: 'Digit1',
      name: 'גלגיליות קרח',
      icon: '⛸️',
      description: 'החלקה מהירה יותר ופניות חדות על הקרח (+18% מהירות לכל רמה)',
      maxLevel: 3,
      costs: [60, 130, 220]
    },
    {
      id: 'stove',
      slotNumber: 2,
      keyCode: 'Digit2',
      name: 'שף משודרג',
      icon: '🍳',
      description: 'קיצור זמן הבישול במטבח ב-20% לכל רמה',
      maxLevel: 3,
      costs: [75, 150, 250]
    },
    {
      id: 'chairs',
      slotNumber: 3,
      keyCode: 'Digit3',
      name: 'כריות וכיסאות נוחים',
      icon: '🪑',
      description: 'האטת ירידת הסבלנות של לקוחות סביב השולחנות (-16% לכל רמה)',
      maxLevel: 3,
      costs: [65, 140, 230]
    },
    {
      id: 'tv',
      slotNumber: 4,
      keyCode: 'Digit4',
      name: 'מוזיקה וטלוויזיה בתור',
      icon: '📺',
      description: 'בידור לממתינים בכניסה שמאט ירידת סבלנות בתור (-22% לכל רמה)',
      maxLevel: 2,
      costs: [80, 170]
    },
    {
      id: 'tray',
      slotNumber: 5,
      keyCode: 'Digit5',
      name: 'מגש משולש',
      icon: '🍽️',
      description: 'נשיאת 3 מנות במקביל במקום 2!',
      maxLevel: 1,
      costs: [200]
    }
  ];

  function createDefaultUpgrades() {
    return {
      skates: 0,
      stove: 0,
      chairs: 0,
      tv: 0,
      tray: 0
    };
  }

  function getUpgradeDef(upgradeIdOrSlot) {
    if (typeof upgradeIdOrSlot === 'number') {
      return UPGRADE_CATALOG.find((u) => u.slotNumber === upgradeIdOrSlot) || null;
    }
    return UPGRADE_CATALOG.find((u) => u.id === upgradeIdOrSlot) || null;
  }

  function getUpgradeCost(levels, upgradeIdOrSlot) {
    const def = getUpgradeDef(upgradeIdOrSlot);
    if (!def) return null;
    const currentLvl = levels[def.id] || 0;
    if (currentLvl >= def.maxLevel) return null;
    return def.costs[currentLvl];
  }

  function canPurchaseUpgrade(levels, currentCash, upgradeIdOrSlot) {
    const cost = getUpgradeCost(levels, upgradeIdOrSlot);
    if (cost === null) return false;
    return currentCash >= cost;
  }

  /**
   * Attempts to purchase an upgrade using `economyState.currentCash`.
   * Never mutates `economyState.totalCashEarned` or `economyState.dayCashEarned`.
   * Returns { ok, reason, def, newLevel, cost }.
   */
  function purchaseUpgrade(levels, economyState, upgradeIdOrSlot) {
    const def = getUpgradeDef(upgradeIdOrSlot);
    if (!def) {
      return { ok: false, reason: 'UNKNOWN_UPGRADE' };
    }
    const currentLvl = levels[def.id] || 0;
    if (currentLvl >= def.maxLevel) {
      return { ok: false, reason: 'MAX_LEVEL', def };
    }
    const cost = def.costs[currentLvl];
    if ((economyState.currentCash || 0) < cost) {
      return { ok: false, reason: 'INSUFFICIENT_CASH', def, cost };
    }

    economyState.currentCash -= cost;
    levels[def.id] = currentLvl + 1;

    return {
      ok: true,
      def,
      cost,
      newLevel: levels[def.id]
    };
  }

  /**
   * Computes concrete gameplay stats from current upgrade levels.
   */
  function getComputedStats(levels = createDefaultUpgrades()) {
    const skates = levels.skates || 0;
    const stove = levels.stove || 0;
    const chairs = levels.chairs || 0;
    const tv = levels.tv || 0;
    const tray = levels.tray || 0;

    return {
      waiterMaxSpeed: 280 * (1 + 0.18 * skates),
      waiterAccel: 1100 * (1 + 0.25 * skates),
      waiterFriction: 6.2 + 0.85 * skates,
      cookDuration: +(5.0 * Math.pow(0.8, stove)).toFixed(2),
      tablePatienceDecayMult: +(1 - 0.16 * chairs).toFixed(3),
      queuePatienceDecayMult: +(1 - 0.22 * tv).toFixed(3),
      trayCapacity: 2 + (tray > 0 ? 1 : 0)
    };
  }

  PD.UPGRADE_CATALOG = UPGRADE_CATALOG;
  PD.Shop = {
    UPGRADE_CATALOG,
    createDefaultUpgrades,
    getUpgradeDef,
    getUpgradeCost,
    canPurchaseUpgrade,
    purchaseUpgrade,
    getComputedStats
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PD.Shop;
  }
})(typeof window !== 'undefined' ? window : globalThis);
