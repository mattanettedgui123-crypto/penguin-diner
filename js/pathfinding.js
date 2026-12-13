/**
 * js/pathfinding.js
 * 32x18 Ice Rink layout (1280x720 virtual resolution, 40x40px tiles),
 * 8-directional A* pathfinder with strict anti-corner-clipping,
 * and line-of-sight waypoint smoothing for natural ice skating.
 */
(function (root) {
  'use strict';

  const PD = root.PD = root.PD || {};

  const TILE_SIZE = 40;
  const GRID_COLS = 32;
  const GRID_ROWS = 18;
  const VIRTUAL_WIDTH = GRID_COLS * TILE_SIZE;   // 1280
  const VIRTUAL_HEIGHT = GRID_ROWS * TILE_SIZE;  // 720

  /**
   * Static layout coordinates for the Ice Rink Restaurant:
   * - Top HUD occupies row 0 visually (row 0 blocked wall/railing)
   * - Kitchen counter occupies cols 9..22, rows 1..2; waiter service strip at row 3
   * - Trash bin at col 26, row 2; waiter service tile at col 26, row 3
   * - Entrance & waiting queue on the left: cols 1..3, rows 6..12 (4 waiting spots)
   * - 6 Dining tables (2x2 footprint each) with wide 3-4 tile skating aisles:
   *     Table 1: cols 9..10,  rows 6..7   (service tile: col 9,  row 8)
   *     Table 2: cols 16..17, rows 6..7   (service tile: col 16, row 8)
   *     Table 3: cols 23..24, rows 6..7   (service tile: col 23, row 8)
   *     Table 4: cols 9..10,  rows 12..13 (service tile: col 9,  row 11)
   *     Table 5: cols 16..17, rows 12..13 (service tile: col 16, row 11)
   *     Table 6: cols 23..24, rows 12..13 (service tile: col 23, row 11)
   */
  const RINK_LAYOUT = {
    tileSize: TILE_SIZE,
    cols: GRID_COLS,
    rows: GRID_ROWS,
    width: VIRTUAL_WIDTH,
    height: VIRTUAL_HEIGHT,

    waiterSpawn: { col: 15, row: 9 },

    entranceDoor: { x: 70, y: 520 },
    queueSpots: [
      { index: 0, x: 110, y: 270, col: 2, row: 6 },
      { index: 1, x: 110, y: 340, col: 2, row: 8 },
      { index: 2, x: 110, y: 410, col: 2, row: 10 },
      { index: 3, x: 110, y: 480, col: 2, row: 12 }
    ],

    kitchenSlots: [
      { id: 0, keyLabel: 'Q', keyCode: 'KeyQ', col: 11, row: 2, serviceCol: 11, serviceRow: 3, x: 11 * 40 + 20, y: 2 * 40 + 22 },
      { id: 1, keyLabel: 'W', keyCode: 'KeyW', col: 14, row: 2, serviceCol: 14, serviceRow: 3, x: 14 * 40 + 20, y: 2 * 40 + 22 },
      { id: 2, keyLabel: 'E', keyCode: 'KeyE', col: 17, row: 2, serviceCol: 17, serviceRow: 3, x: 17 * 40 + 20, y: 2 * 40 + 22 },
      { id: 3, keyLabel: 'R', keyCode: 'KeyR', col: 20, row: 2, serviceCol: 20, serviceRow: 3, x: 20 * 40 + 20, y: 2 * 40 + 22 }
    ],

    trashBin: {
      keyLabel: 'T',
      keyCode: 'KeyT',
      col: 26,
      row: 2,
      serviceCol: 26,
      serviceRow: 3,
      x: 26 * 40 + 20,
      y: 2 * 40 + 22
    },

    tables: [
      {
        id: 1,
        number: 1,
        keyCode: 'Digit1',
        blockCols: [9, 10],
        blockRows: [6, 7],
        serviceCol: 10,
        serviceRow: 8,
        seatX: 9 * 40 + 8,
        seatY: 6 * 40 + 40,
        x: 10 * 40,
        y: 7 * 40
      },
      {
        id: 2,
        number: 2,
        keyCode: 'Digit2',
        blockCols: [16, 17],
        blockRows: [6, 7],
        serviceCol: 17,
        serviceRow: 8,
        seatX: 16 * 40 + 8,
        seatY: 6 * 40 + 40,
        x: 17 * 40,
        y: 7 * 40
      },
      {
        id: 3,
        number: 3,
        keyCode: 'Digit3',
        blockCols: [23, 24],
        blockRows: [6, 7],
        serviceCol: 24,
        serviceRow: 8,
        seatX: 23 * 40 + 8,
        seatY: 6 * 40 + 40,
        x: 24 * 40,
        y: 7 * 40
      },
      {
        id: 4,
        number: 4,
        keyCode: 'Digit4',
        blockCols: [9, 10],
        blockRows: [12, 13],
        serviceCol: 10,
        serviceRow: 11,
        seatX: 9 * 40 + 8,
        seatY: 12 * 40 + 40,
        x: 10 * 40,
        y: 13 * 40
      },
      {
        id: 5,
        number: 5,
        keyCode: 'Digit5',
        blockCols: [16, 17],
        blockRows: [12, 13],
        serviceCol: 17,
        serviceRow: 11,
        seatX: 16 * 40 + 8,
        seatY: 12 * 40 + 40,
        x: 17 * 40,
        y: 13 * 40
      },
      {
        id: 6,
        number: 6,
        keyCode: 'Digit6',
        blockCols: [23, 24],
        blockRows: [12, 13],
        serviceCol: 24,
        serviceRow: 11,
        seatX: 23 * 40 + 8,
        seatY: 12 * 40 + 40,
        x: 24 * 40,
        y: 13 * 40
      }
    ]
  };

  function tileToWorld(col, row) {
    return {
      x: col * TILE_SIZE + TILE_SIZE * 0.5,
      y: row * TILE_SIZE + TILE_SIZE * 0.5
    };
  }

  function worldToTile(x, y) {
    const col = Math.max(0, Math.min(GRID_COLS - 1, Math.floor(x / TILE_SIZE)));
    const row = Math.max(0, Math.min(GRID_ROWS - 1, Math.floor(y / TILE_SIZE)));
    return { col, row };
  }

  class Pathfinder {
    constructor(layout = RINK_LAYOUT) {
      this.layout = layout;
      this.cols = layout.cols;
      this.rows = layout.rows;
      this.grid = this._buildGrid();
    }

    _buildGrid() {
      // 0 = walkable ice, 1 = blocked obstacle
      const g = Array.from({ length: this.rows }, () => new Array(this.cols).fill(0));

      // Outer rink perimeter walls (row 0..1 top wall, row 17 bottom wall, col 0..3 left waiting lounge barrier, col 31 right wall)
      for (let c = 0; c < this.cols; c++) {
        g[0][c] = 1;
        g[1][c] = 1;
        g[this.rows - 1][c] = 1;
      }
      for (let r = 0; r < this.rows; r++) {
        g[r][0] = 1;
        g[r][1] = 1;
        g[r][2] = 1;
        g[r][3] = 1; // Waiting area barrier rope along col 3
        g[r][this.cols - 1] = 1;
      }

      // Kitchen serving counter block: cols 9..22, row 2
      for (let c = 9; c <= 22; c++) {
        g[2][c] = 1;
      }

      // Trash bin footprint: col 26, row 2
      g[2][this.layout.trashBin.col] = 1;

      // 6 Dining tables (2x2 blocks)
      for (const table of this.layout.tables) {
        for (const r of table.blockRows) {
          for (const c of table.blockCols) {
            g[r][c] = 1;
          }
        }
      }

      return g;
    }

    isWalkable(col, row) {
      if (col < 0 || col >= this.cols || row < 0 || row >= this.rows) return false;
      return this.grid[row][col] === 0;
    }

    /**
     * If start or target lands on a blocked cell, snap to nearest walkable neighbor.
     */
    nearestWalkable(col, row) {
      if (this.isWalkable(col, row)) return { col, row };
      for (let radius = 1; radius <= 4; radius++) {
        for (let dr = -radius; dr <= radius; dr++) {
          for (let dc = -radius; dc <= radius; dc++) {
            const nc = col + dc;
            const nr = row + dr;
            if (this.isWalkable(nc, nr)) {
              return { col: nc, row: nr };
            }
          }
        }
      }
      return { col: this.layout.waiterSpawn.col, row: this.layout.waiterSpawn.row };
    }

    /**
     * 8-way A* pathfinding with octile heuristic and strict anti-corner-clipping.
     * Returns array of tile coordinates [{ col, row }, ...] including target (excluding start if length > 1).
     */
    findTilePath(startCol, startRow, goalCol, goalRow) {
      const start = this.nearestWalkable(startCol, startRow);
      const goal = this.nearestWalkable(goalCol, goalRow);

      if (start.col === goal.col && start.row === goal.row) {
        return [{ col: goal.col, row: goal.row }];
      }

      const total = this.cols * this.rows;
      const gScore = new Float64Array(total).fill(Infinity);
      const fScore = new Float64Array(total).fill(Infinity);
      const cameFrom = new Int32Array(total).fill(-1);
      const closed = new Uint8Array(total);
      const inOpen = new Uint8Array(total);

      const idx = (c, r) => r * this.cols + c;
      const octile = (c1, r1, c2, r2) => {
        const dx = Math.abs(c1 - c2);
        const dy = Math.abs(r1 - r2);
        return (dx + dy) + (Math.SQRT2 - 2) * Math.min(dx, dy);
      };

      const startIdx = idx(start.col, start.row);
      const goalIdx = idx(goal.col, goal.row);

      gScore[startIdx] = 0;
      fScore[startIdx] = octile(start.col, start.row, goal.col, goal.row);

      const openList = [startIdx];
      inOpen[startIdx] = 1;

      const dirs = [
        { dc: 0, dr: -1, cost: 1 },
        { dc: 1, dr: 0, cost: 1 },
        { dc: 0, dr: 1, cost: 1 },
        { dc: -1, dr: 0, cost: 1 },
        { dc: 1, dr: -1, cost: Math.SQRT2 },
        { dc: 1, dr: 1, cost: Math.SQRT2 },
        { dc: -1, dr: 1, cost: Math.SQRT2 },
        { dc: -1, dr: -1, cost: Math.SQRT2 }
      ];

      while (openList.length > 0) {
        // Pick lowest fScore in openList (grid is only 576 cells, linear scan is <0.02ms)
        let bestPos = 0;
        let current = openList[0];
        let bestF = fScore[current];
        for (let i = 1; i < openList.length; i++) {
          const cand = openList[i];
          if (fScore[cand] < bestF) {
            bestF = fScore[cand];
            current = cand;
            bestPos = i;
          }
        }

        if (current === goalIdx) {
          const path = [];
          let curr = goalIdx;
          while (curr !== -1 && curr !== startIdx) {
            const r = Math.floor(curr / this.cols);
            const c = curr % this.cols;
            path.push({ col: c, row: r });
            curr = cameFrom[curr];
          }
          path.reverse();
          return path;
        }

        openList.splice(bestPos, 1);
        inOpen[current] = 0;
        closed[current] = 1;

        const cCol = current % this.cols;
        const cRow = Math.floor(current / this.cols);

        for (let d = 0; d < dirs.length; d++) {
          const { dc, dr, cost } = dirs[d];
          const nc = cCol + dc;
          const nr = cRow + dr;
          if (!this.isWalkable(nc, nr)) continue;

          // Strict anti-corner-clipping for diagonal moves
          if (dc !== 0 && dr !== 0) {
            if (!this.isWalkable(cCol + dc, cRow) || !this.isWalkable(cCol, cRow + dr)) {
              continue;
            }
          }

          const nIdx = idx(nc, nr);
          if (closed[nIdx]) continue;

          const tentativeG = gScore[current] + cost;
          if (tentativeG < gScore[nIdx]) {
            cameFrom[nIdx] = current;
            gScore[nIdx] = tentativeG;
            fScore[nIdx] = tentativeG + octile(nc, nr, goal.col, goal.row);
            if (!inOpen[nIdx]) {
              openList.push(nIdx);
              inOpen[nIdx] = 1;
            }
          }
        }
      }

      return [];
    }

    /**
     * Checks whether a capsule/circle of radius `clearancePx` moving in a straight line
     * from (x1, y1) to (x2, y2) stays exclusively within walkable tiles.
     */
    hasClearLineOfSight(x1, y1, x2, y2, clearancePx = 14) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const dist = Math.hypot(dx, dy);
      if (dist < 1) return true;

      const steps = Math.ceil(dist / 8);
      const offsets = [
        [0, 0],
        [clearancePx, 0],
        [-clearancePx, 0],
        [0, clearancePx],
        [0, -clearancePx],
        [clearancePx * 0.7, clearancePx * 0.7],
        [-clearancePx * 0.7, clearancePx * 0.7],
        [clearancePx * 0.7, -clearancePx * 0.7],
        [-clearancePx * 0.7, -clearancePx * 0.7]
      ];

      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const sx = x1 + dx * t;
        const sy = y1 + dy * t;
        for (let k = 0; k < offsets.length; k++) {
          const px = sx + offsets[k][0];
          const py = sy + offsets[k][1];
          const col = Math.floor(px / TILE_SIZE);
          const row = Math.floor(py / TILE_SIZE);
          if (!this.isWalkable(col, row)) {
            return false;
          }
        }
      }
      return true;
    }

    /**
     * Smooth world-space path from pixel (startX, startY) to target tile (goalCol, goalRow)
     * using A* followed by string-pulling line-of-sight corner smoothing.
     */
    findWorldPath(startX, startY, goalCol, goalRow) {
      const startTile = worldToTile(startX, startY);
      const rawTiles = this.findTilePath(startTile.col, startTile.row, goalCol, goalRow);
      if (rawTiles.length === 0) return [];

      const rawPoints = [{ x: startX, y: startY }];
      for (const t of rawTiles) {
        rawPoints.push(tileToWorld(t.col, t.row));
      }

      // String-pulling simplification
      const smoothed = [];
      let anchorIndex = 0;
      while (anchorIndex < rawPoints.length - 1) {
        let furthest = anchorIndex + 1;
        for (let probe = rawPoints.length - 1; probe > anchorIndex + 1; probe--) {
          if (this.hasClearLineOfSight(
            rawPoints[anchorIndex].x,
            rawPoints[anchorIndex].y,
            rawPoints[probe].x,
            rawPoints[probe].y,
            14
          )) {
            furthest = probe;
            break;
          }
        }
        smoothed.push({ x: rawPoints[furthest].x, y: rawPoints[furthest].y });
        anchorIndex = furthest;
      }

      return smoothed;
    }
  }

  PD.RINK_LAYOUT = RINK_LAYOUT;
  PD.TILE_SIZE = TILE_SIZE;
  PD.GRID_COLS = GRID_COLS;
  PD.GRID_ROWS = GRID_ROWS;
  PD.VIRTUAL_WIDTH = VIRTUAL_WIDTH;
  PD.VIRTUAL_HEIGHT = VIRTUAL_HEIGHT;
  PD.tileToWorld = tileToWorld;
  PD.worldToTile = worldToTile;
  PD.Pathfinder = Pathfinder;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      RINK_LAYOUT,
      TILE_SIZE,
      GRID_COLS,
      GRID_ROWS,
      VIRTUAL_WIDTH,
      VIRTUAL_HEIGHT,
      tileToWorld,
      worldToTile,
      Pathfinder
    };
  }
})(typeof window !== 'undefined' ? window : globalThis);
