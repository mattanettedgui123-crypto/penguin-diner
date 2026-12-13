/**
 * js/leaderboard.js
 * Local Top 10 persistence for Endless Mode and Career Mode.
 * Supports browser localStorage with an in-memory fallback for headless Node tests.
 */
(function (root) {
  'use strict';

  const PD = root.PD = root.PD || {};

  const ENDLESS_KEY = 'pd_leaderboard_endless_v1';
  const CAREER_KEY = 'pd_leaderboard_career_v1';
  const MAX_ENTRIES = 10;
  const DIFFICULTY_TAGS = { EASY: 'רגוע', NORMAL: 'רגיל', HARD: 'מאתגר' };

  function normalizeDifficulty(id) {
    return Object.prototype.hasOwnProperty.call(DIFFICULTY_TAGS, id) ? id : 'NORMAL';
  }

  function createMemoryStorage() {
    const map = new Map();
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k)
    };
  }

  function getDefaultStorage() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage !== null) {
        return localStorage;
      }
    } catch (_) {}
    return createMemoryStorage();
  }

  function formatDuration(seconds) {
    const total = Math.max(0, Math.floor(seconds || 0));
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function formatHebrewDate(dateObj = new Date()) {
    try {
      const d = String(dateObj.getDate()).padStart(2, '0');
      const m = String(dateObj.getMonth() + 1).padStart(2, '0');
      const y = dateObj.getFullYear();
      return `${d}/${m}/${y}`;
    } catch (_) {
      return '';
    }
  }

  class LeaderboardManager {
    constructor(storage) {
      this.storage = storage || getDefaultStorage();
    }

    _readList(key) {
      try {
        const raw = this.storage.getItem(key);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      } catch (_) {
        return [];
      }
    }

    _writeList(key, list) {
      try {
        this.storage.setItem(key, JSON.stringify(list));
      } catch (_) {}
    }

    getEndlessScores() {
      return this._readList(ENDLESS_KEY);
    }

    getCareerScores() {
      return this._readList(CAREER_KEY);
    }

    /**
     * Checks if an Endless run score qualifies for Top 10.
     * Ranked primarily by totalCashEarned (never reduced by upgrade spending).
     */
    qualifiesForEndless(totalCashEarned, timeSurvived = 0) {
      if ((totalCashEarned || 0) <= 0 && (timeSurvived || 0) < 5) return false;
      const list = this.getEndlessScores();
      if (list.length < MAX_ENTRIES) return true;
      const lowest = list[list.length - 1];
      if (totalCashEarned > lowest.totalCashEarned) return true;
      if (totalCashEarned === lowest.totalCashEarned && timeSurvived > (lowest.timeSurvived || 0)) {
        return true;
      }
      return false;
    }

    /**
     * Adds an Endless Mode score, sorts descending, trims to Top 10, and returns the saved entry.
     */
    recordEndlessScore({
      name,
      totalCashEarned,
      timeSurvived,
      customersServed,
      bestCombo,
      difficulty,
      dateStr
    }) {
      const cleanName = String(name || 'פינגווין אנונימי').trim().slice(0, 18) || 'פינגווין אנונימי';
      const entry = {
        id: 'end_' + Date.now() + '_' + Math.floor(Math.random() * 10000),
        name: cleanName,
        totalCashEarned: Math.max(0, Math.round(totalCashEarned || 0)),
        timeSurvived: Math.max(0, Math.floor(timeSurvived || 0)),
        customersServed: Math.max(0, Math.floor(customersServed || 0)),
        bestCombo: +(bestCombo || 1),
        difficulty: normalizeDifficulty(difficulty),
        dateStr: dateStr || formatHebrewDate(new Date())
      };

      const list = this.getEndlessScores();
      list.push(entry);
      list.sort((a, b) => {
        if (b.totalCashEarned !== a.totalCashEarned) return b.totalCashEarned - a.totalCashEarned;
        if (b.customersServed !== a.customersServed) return b.customersServed - a.customersServed;
        return b.timeSurvived - a.timeSurvived;
      });

      const trimmed = list.slice(0, MAX_ENTRIES);
      this._writeList(ENDLESS_KEY, trimmed);
      const rank = trimmed.findIndex((item) => item.id === entry.id);
      return {
        entry,
        rank: rank >= 0 ? rank + 1 : null,
        list: trimmed
      };
    }

    /**
     * Updates or inserts a Career Mode progress record into Top 10.
     * Ranked by highestDay descending, tie-broken by totalCashEarned descending.
     */
    recordCareerScore({
      runId,
      name,
      highestDay,
      totalCashEarned,
      bestCombo,
      difficulty,
      dateStr
    }) {
      const cleanName = String(name || 'שף הקרחון').trim().slice(0, 18) || 'שף הקרחון';
      const list = this.getCareerScores();
      let entry = runId ? list.find((e) => e.id === runId) : null;

      if (entry) {
        entry.name = cleanName;
        entry.highestDay = Math.max(entry.highestDay, Math.floor(highestDay || 1));
        entry.totalCashEarned = Math.max(entry.totalCashEarned, Math.round(totalCashEarned || 0));
        entry.bestCombo = Math.max(entry.bestCombo || 1, +(bestCombo || 1));
        entry.dateStr = dateStr || formatHebrewDate(new Date());
      } else {
        entry = {
          id: runId || ('car_' + Date.now() + '_' + Math.floor(Math.random() * 10000)),
          name: cleanName,
          highestDay: Math.max(1, Math.floor(highestDay || 1)),
          totalCashEarned: Math.max(0, Math.round(totalCashEarned || 0)),
          bestCombo: +(bestCombo || 1),
          difficulty: normalizeDifficulty(difficulty),
          dateStr: dateStr || formatHebrewDate(new Date())
        };
        list.push(entry);
      }

      list.sort((a, b) => {
        if (b.highestDay !== a.highestDay) return b.highestDay - a.highestDay;
        return b.totalCashEarned - a.totalCashEarned;
      });

      const trimmed = list.slice(0, MAX_ENTRIES);
      this._writeList(CAREER_KEY, trimmed);
      const rank = trimmed.findIndex((item) => item.id === entry.id);
      return {
        entry,
        rank: rank >= 0 ? rank + 1 : null,
        list: trimmed
      };
    }

    clearAll() {
      this._writeList(ENDLESS_KEY, []);
      this._writeList(CAREER_KEY, []);
    }
  }

  PD.LeaderboardManager = LeaderboardManager;
  PD.DIFFICULTY_TAGS = DIFFICULTY_TAGS;
  PD.normalizeDifficulty = normalizeDifficulty;
  PD.formatDuration = formatDuration;
  PD.formatHebrewDate = formatHebrewDate;
  PD.leaderboard = new LeaderboardManager();

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      LeaderboardManager,
      createMemoryStorage,
      formatDuration,
      formatHebrewDate
    };
  }
})(typeof window !== 'undefined' ? window : globalThis);
