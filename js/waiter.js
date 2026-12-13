/**
 * js/waiter.js
 * Waiter penguin with ice-skating momentum, 2->3 dish tray inventory,
 * skate-blade ice particle emitter, and 5-slot Smart Action Queue.
 */
(function (root) {
  'use strict';

  const PD = root.PD = root.PD || {};

  const MAX_ACTION_QUEUE = 5;

  const ActionType = {
    TABLE: 'TABLE',       // Context-evaluated on arrival at table
    PICKUP: 'PICKUP',     // Pick up ready dish from kitchen slot 0..3
    TRASH: 'TRASH'        // Discard unwanted dish at trash bin
  };

  class Waiter {
    constructor(pathfinder, spawnTile = { col: 15, row: 9 }) {
      this.pathfinder = pathfinder;
      this.spawnTile = spawnTile;
      this.reset();
    }

    reset() {
      const worldPos = PD.tileToWorld(this.spawnTile.col, this.spawnTile.row);
      this.x = worldPos.x;
      this.y = worldPos.y;
      this.vx = 0;
      this.vy = 0;
      this.facing = Math.PI * 0.5;
      this.skateCycle = 0;

      this.trayCapacity = 2;
      this.tray = []; // Array of dishIds, e.g. ['fish', 'soup']

      this.actionQueue = []; // Up to MAX_ACTION_QUEUE items (index 0 is active action)
      this.activePath = [];  // World waypoints [{x, y}, ...] for actionQueue[0]
      this.activeActionStarted = false;

      this.skateParticles = [];
      this._particleAccum = 0;
    }

    setTrayCapacity(cap) {
      this.trayCapacity = Math.max(2, Math.min(3, cap));
    }

    canCarryMore() {
      return this.tray.length < this.trayCapacity;
    }

    hasDish(dishId) {
      return this.tray.includes(dishId);
    }

    addDish(dishId) {
      if (this.tray.length >= this.trayCapacity) return false;
      this.tray.push(dishId);
      return true;
    }

    removeMatchingDish(dishId) {
      const idx = this.tray.indexOf(dishId);
      if (idx === -1) return null;
      return this.tray.splice(idx, 1)[0];
    }

    discardOneDish(preferredUnneededIds = null) {
      if (this.tray.length === 0) return null;
      if (Array.isArray(preferredUnneededIds) && preferredUnneededIds.length > 0) {
        for (const id of preferredUnneededIds) {
          const idx = this.tray.indexOf(id);
          if (idx !== -1) {
            return this.tray.splice(idx, 1)[0];
          }
        }
      }
      // Otherwise discard oldest carried dish (FIFO)
      return this.tray.shift();
    }

    clearQueue() {
      this.actionQueue = [];
      this.activePath = [];
      this.activeActionStarted = false;
    }

    /**
     * Enqueues a waiter movement/interaction task up to MAX_ACTION_QUEUE (5).
     * Avoids accidental immediate duplicate of the exact same target at the tail of the queue.
     */
    enqueueAction(action) {
      if (this.actionQueue.length >= MAX_ACTION_QUEUE) {
        return { queued: false, reason: 'QUEUE_FULL' };
      }

      const last = this.actionQueue[this.actionQueue.length - 1];
      if (
        last &&
        last.type === action.type &&
        last.targetId === action.targetId
      ) {
        return { queued: false, reason: 'DUPLICATE_TAIL' };
      }

      const worldAnchor = PD.tileToWorld(action.serviceCol, action.serviceRow);
      const item = {
        type: action.type,
        targetId: action.targetId,
        serviceCol: action.serviceCol,
        serviceRow: action.serviceRow,
        markerX: action.markerX !== undefined ? action.markerX : worldAnchor.x,
        markerY: action.markerY !== undefined ? action.markerY : worldAnchor.y,
        label: action.label || ''
      };

      this.actionQueue.push(item);
      if (this.actionQueue.length === 1) {
        this._planActiveAction();
      }

      return { queued: true, position: this.actionQueue.length, item };
    }

    _planActiveAction() {
      if (this.actionQueue.length === 0) {
        this.activePath = [];
        this.activeActionStarted = false;
        return;
      }
      const head = this.actionQueue[0];
      this.activeActionStarted = true;
      this.activePath = this.pathfinder.findWorldPath(
        this.x,
        this.y,
        head.serviceCol,
        head.serviceRow
      );
      if (this.activePath.length === 0) {
        const dest = PD.tileToWorld(head.serviceCol, head.serviceRow);
        this.activePath = [dest];
      }
    }

    /**
     * Updates skating kinematics with ice momentum, particles, and waypoint arrival.
     * Invokes `onArriveAction(actionItem)` whenever the waiter reaches the current queued target.
     */
    update(dt, stats, onArriveAction) {
      const maxSpeed = (stats && stats.waiterMaxSpeed) || 280;
      const accel = (stats && stats.waiterAccel) || 1100;
      const friction = (stats && stats.waiterFriction) || 6.2;

      if (this.actionQueue.length > 0) {
        if (!this.activeActionStarted) {
          this._planActiveAction();
        }

        if (this.activePath.length > 0) {
          const wp = this.activePath[0];
          const dx = wp.x - this.x;
          const dy = wp.y - this.y;
          const dist = Math.hypot(dx, dy);
          const isFinalWaypoint = this.activePath.length === 1;
          const arrivalRadius = isFinalWaypoint ? 12 : 16;

          if (dist <= arrivalRadius) {
            this.activePath.shift();
          } else {
            // Smooth approach deceleration on final waypoint
            let targetSpeed = maxSpeed;
            if (isFinalWaypoint && dist < 56) {
              targetSpeed = Math.max(85, maxSpeed * (dist / 56));
            }
            const desiredVx = (dx / dist) * targetSpeed;
            const desiredVy = (dy / dist) * targetSpeed;

            const dvx = desiredVx - this.vx;
            const dvy = desiredVy - this.vy;
            const dvMag = Math.hypot(dvx, dvy);
            const maxDeltaV = accel * dt;

            if (dvMag <= maxDeltaV || dvMag < 0.001) {
              this.vx = desiredVx;
              this.vy = desiredVy;
            } else {
              this.vx += (dvx / dvMag) * maxDeltaV;
              this.vy += (dvy / dvMag) * maxDeltaV;
            }
          }
        }

        // Integrate position while avoiding obstacle penetration
        this._integrateMotion(dt);

        // Check if active path finished -> trigger action callback!
        if (this.activePath.length === 0) {
          const completed = this.actionQueue.shift();
          this.activeActionStarted = false;
          if (typeof onArriveAction === 'function' && completed) {
            onArriveAction(completed);
          }
          if (this.actionQueue.length > 0) {
            this._planActiveAction();
          }
        }
      } else {
        // Ice glide deceleration when idle
        const damp = Math.exp(-friction * dt);
        this.vx *= damp;
        this.vy *= damp;
        if (Math.hypot(this.vx, this.vy) < 4) {
          this.vx = 0;
          this.vy = 0;
        } else {
          this._integrateMotion(dt);
        }
      }

      // Update facing angle & skate animation cycle
      const speed = Math.hypot(this.vx, this.vy);
      if (speed > 12) {
        this.facing = Math.atan2(this.vy, this.vx);
        this.skateCycle += dt * (4 + speed * 0.032);
      }

      // Emit & update ice skate trail particles
      this._updateParticles(dt, speed);
    }

    _integrateMotion(dt) {
      const nextX = this.x + this.vx * dt;
      const nextY = this.y + this.vy * dt;
      const tileNextX = PD.worldToTile(nextX, this.y);
      const tileNextY = PD.worldToTile(this.x, nextY);

      if (this.pathfinder.isWalkable(tileNextX.col, tileNextX.row)) {
        this.x = nextX;
      } else {
        this.vx = 0;
      }

      if (this.pathfinder.isWalkable(tileNextY.col, tileNextY.row)) {
        this.y = nextY;
      } else {
        this.vy = 0;
      }
    }

    _updateParticles(dt, speed) {
      if (speed > 75) {
        this._particleAccum += dt * (speed / 24);
        while (this._particleAccum >= 1) {
          this._particleAccum -= 1;
          const perp = this.facing + Math.PI * 0.5;
          const side = (Math.random() > 0.5 ? 1 : -1) * 7;
          this.skateParticles.push({
            x: this.x - Math.cos(this.facing) * 10 + Math.cos(perp) * side,
            y: this.y + 14 - Math.sin(this.facing) * 6 + Math.sin(perp) * side * 0.5,
            vx: -this.vx * 0.08 + (Math.random() - 0.5) * 16,
            vy: -this.vy * 0.08 + (Math.random() - 0.5) * 16,
            life: 0.42,
            maxLife: 0.42,
            size: 2.2 + Math.random() * 2.0
          });
        }
      }

      for (let i = this.skateParticles.length - 1; i >= 0; i--) {
        const p = this.skateParticles[i];
        p.life -= dt;
        if (p.life <= 0) {
          this.skateParticles.splice(i, 1);
        } else {
          p.x += p.vx * dt;
          p.y += p.vy * dt;
        }
      }
    }
  }

  PD.MAX_ACTION_QUEUE = MAX_ACTION_QUEUE;
  PD.ActionType = ActionType;
  PD.Waiter = Waiter;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      MAX_ACTION_QUEUE,
      ActionType,
      Waiter
    };
  }
})(typeof window !== 'undefined' ? window : globalThis);
