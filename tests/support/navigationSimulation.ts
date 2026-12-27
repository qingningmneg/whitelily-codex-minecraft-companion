import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import type { Bot } from "mineflayer";

const require = createRequire(import.meta.url);
const { Physics, PlayerState } = require("prismarine-physics");
const { Vec3 } = require("vec3");
const registry = require("prismarine-registry")("1.21.5");
const Block = require("prismarine-block")(registry);

/** Offline transport/world fixture. Navigation, collision shapes and physics are real SDK code. */
export function createNavigationSimulation() {
  const bot: any = new EventEmitter();
  Object.assign(bot, {
    version: "1.21.5",
    registry,
    entities: {},
    players: {},
    entity: {
      position: new Vec3(0.5, 64, 0.5),
      velocity: new Vec3(0, 0, 0),
      onGround: true,
      yaw: 0,
      pitch: 0,
      effects: {},
      attributes: {},
      isInWater: false,
      isInLava: false,
      isInWeb: false,
      isCollidedHorizontally: false,
      isCollidedVertically: true,
      elytraFlying: false,
    },
    inventory: { slots: Array(46).fill(null), items: () => [] },
    controlState: {
      forward: false,
      back: false,
      left: false,
      right: false,
      jump: false,
      sprint: false,
      sneak: false,
    },
    jumpTicks: 0,
    jumpQueued: false,
    fireworkRocketDuration: 0,
    game: { minY: -64, height: 384, gameMode: "survival", dimension: "overworld" },
    _client: Object.assign(new EventEmitter(), {
      write() {},
      end() {},
      socket: { end() {}, destroy() {} },
    }),
    supportFeature: () => false,
    end() {},
    health: 20,
    food: 20,
    time: { timeOfDay: 1000 },
    isRaining: false,
    thunderState: 0,
  });
  const world = {
    // This finite flat world has no obstacle above its ground plane.
    raycast: () => null,
    getBlock(position: any) {
      const p = position.floored();
      if (Math.abs(p.x) > 12 || Math.abs(p.z) > 12) return null;
      const kind = p.y <= 62 ? "stone" : p.y === 63 ? "grass_block" : "air";
      const block = Block.fromStateId(registry.blocksByName[kind].defaultState, 0);
      block.position = p;
      return block;
    },
  };
  bot.world = world;
  bot.blockAt = (position: any) => world.getBlock(position);
  bot.setControlState = (key: string, value: boolean) => {
    bot.controlState[key] = value;
  };
  bot.clearControlStates = () => {
    for (const key of Object.keys(bot.controlState)) bot.controlState[key] = false;
  };
  bot.look = async (yaw: number, pitch: number) => {
    bot.entity.yaw = yaw;
    bot.entity.pitch = pitch;
  };
  bot.lookAt = async (position: any) => {
    const delta = position.minus(bot.entity.position.offset(0, 1.62, 0));
    bot.entity.yaw = Math.atan2(-delta.x, -delta.z);
    bot.entity.pitch = Math.atan2(delta.y, Math.hypot(delta.x, delta.z));
  };
  bot.physics = Physics(registry, world);
  bot.loadPlugin = (plugin: (bot: Bot) => void) => plugin(bot);

  const previousClock = Object.getOwnPropertyDescriptor(performance, "now");
  const actualNow = performance.now.bind(performance);
  let clockInstalled = false;
  let activeClock = false;
  let clockReads = 0;
  let base = 0;
  const paths: Array<{ status: string; nodes: number | "unknown"; context: unknown }> = [];
  let reached = false;
  let goalStarts = 0;
  bot.on("path_update", (result: any) => {
    paths.push({
      status: result.status,
      nodes: Array.isArray(result.path) ? result.path.length : "unknown",
      context: result.context,
    });
  });
  bot.on("goal_reached", () => {
    reached = true;
  });
  bot.on("goal_updated", (goal: unknown) => {
    if (goal !== null) goalStarts++;
  });

  return {
    bot: bot as Bot,
    paths,
    get reached() {
      return reached;
    },
    get goalStarts() {
      return goalStarts;
    },
    addEntity(id: number, name: string, x: number, y: number, z: number) {
      const entity = { id, name, type: "other", position: new Vec3(x, y, z) };
      bot.entities[String(id)] = entity;
      return entity as Bot["entity"];
    },
    starveFirstSearchTick() {
      const getPath = bot.pathfinder.getPathTo;
      bot.pathfinder.getPathTo = (...args: unknown[]) => {
        if (!activeClock) {
          activeClock = true;
          base = actualNow();
        }
        return getPath(...args);
      };
      Object.defineProperty(performance, "now", {
        configurable: true,
        value: () => {
          if (!activeClock) return actualNow();
          clockReads++;
          if (clockReads <= 2) return base;
          if (clockReads === 3) return base + 41;
          return actualNow() + 41;
        },
      });
      clockInstalled = true;
    },
    async tick() {
      bot.physics.simulatePlayer(new PlayerState(bot, bot.controlState), world).apply(bot);
      bot.emit("physicsTick");
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
    close() {
      try {
        bot.pathfinder?.setGoal(null);
        bot.clearControlStates();
      } finally {
        if (clockInstalled) {
          if (previousClock) Object.defineProperty(performance, "now", previousClock);
          else Reflect.deleteProperty(performance, "now");
          clockInstalled = false;
        }
      }
    },
  };
}
