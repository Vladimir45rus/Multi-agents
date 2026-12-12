/**
 * Office life: the layer that makes idle agents behave like people.
 *
 * The engine's own idle loop only wanders to a random walkable tile and back to
 * its chair. This scheduler sits on top of it and gives idle agents a reason:
 * walk to the coffee machine, stand at the whiteboard, or find a colleague and
 * talk about football, the weekend or the release that keeps slipping. It never
 * touches the render code — it only calls `walkToTile`, faces characters at each
 * other and publishes speech bubbles that the React overlay draws.
 *
 * Rules of engagement:
 *  - an agent that starts working (`isActive`) immediately drops its plan, so a
 *    live task always wins over small talk;
 *  - a plan holds a character still by keeping `wanderTimer` long — the idle FSM
 *    would otherwise send it walking away mid-sentence;
 *  - after a plan ends the agent gets a cooldown, so the office does not turn
 *    into a talking queue.
 */

import type { OfficeState } from './engine/officeState';
import { getCatalogEntry } from './layout/furnitureCatalog';
import { DialogueMemory, type Dialogue } from './dialogue';
import { roleLines, soloLines, type Locale } from './lifeLines';
import type { Character } from './types';
import { CharacterState, Direction, TILE_SIZE } from './types';

/** A tile on the office grid (the engine's `Tile` is not exported as a type). */
type Tile = { col: number; row: number };

export type BubbleTone = 'chat' | 'coffee' | 'idea' | 'gossip' | 'clean' | 'boss';

export interface OfficeBubble {
  agentId: number;
  text: string;
  tone: BubbleTone;
  /** Wall-clock ms after which the bubble disappears. */
  until: number;
}

/** Background roles that are not agents (cast NPCs). */
export type NpcRole = 'cleaner' | 'boss' | 'gossip' | 'extra' | 'guard' | 'courier';

export type LifeAgent = {
  id: number;
  name: string;
  isActive: boolean;
  /** Present on cast NPCs — they get their own behaviour instead of small talk. */
  npcRole?: NpcRole;
};

/** A coffee stain / dropped cup on the floor. */
export type Stain = { id: number; col: number; row: number; createdAt: number };

type SpotKind = 'coffee' | 'whiteboard' | 'smoke';

type Phase = 'walk' | 'hold' | 'talk';

type Plan = {
  kind: 'coffee' | 'whiteboard' | 'chat' | 'clean' | 'boss' | 'courier' | 'guard' | 'smoke';
  phase: Phase;
  /** When the current phase gives up (wall clock, ms). */
  until: number;
  target?: Tile;
  partnerId?: number;
  /** Two composed exchanges (four lines) make one conversation. */
  dialogues?: Dialogue[];
  /** Force a topic id ('gossip' for the office gossips). */
  forceTopic?: string;
  /** Boss: 'patrol' walks to a random person first, 'office' ends at the desk. */
  stage?: 'patrol' | 'office';
  /** Courier: 0 — у охраны, 1 — ждёт ответа, 2 — уходит ко входу. */
  courierStage?: 0 | 1 | 2;
  /** Which stain the cleaner is going to wash. */
  stainId?: number;
  /** 0 — the initiator speaks, 1 — the partner answers. */
  turn?: 0 | 1;
  nextLineAt?: number;
  linesPlayed?: number;
};

/** A character is "inside" — standing, not walking. */
function isStanding(ch: Character): boolean {
  return ch.state !== CharacterState.WALK && ch.path.length === 0;
}

function directionBetween(from: Tile, to: Tile): Direction {
  const dc = to.col - from.col;
  const dr = to.row - from.row;
  if (Math.abs(dc) >= Math.abs(dr)) return dc >= 0 ? Direction.RIGHT : Direction.LEFT;
  return dr >= 0 ? Direction.DOWN : Direction.UP;
}

const HOLD_PIN = 999;
const COOLDOWN_MS = 25_000;
const TALK_LINES = 4;

export class OfficeLife {
  private readonly office: OfficeState;
  private locale: Locale;
  private agents: LifeAgent[] = [];
  private readonly walkable = new Set<string>();
  private readonly coffeeSpots: Tile[] = [];
  private readonly boardSpots: Tile[] = [];
  /** Где уборщице есть что мыть: урны, кофемашины, санузел. */
  private readonly dirtySpots: Tile[] = [];
  /** Опорные точки сценок: вход и пост охраны. */
  private readonly entrance: Tile | null;
  private readonly guardPost: Tile | null;
  private readonly cleanerBase: Tile | null;
  private readonly smoking: Tile | null;
  /** Пятна на полу: их ставит кто-то неаккуратный, их вымывает уборщица. */
  private readonly stains: Stain[] = [];
  private nextStainId = 1;

  /** Кабинет начальника: рабочий стол с самым большим col (правый край). */
  private bossDesk: Tile | null = null;

  private readonly plans = new Map<number, Plan>();
  private readonly cooldownUntil = new Map<number, number>();
  private readonly bubbles = new Map<number, OfficeBubble>();
  /** Solo lines recently spoken, so the office does not echo itself. */
  private readonly recentSolo = new Set<string>();
  /** Composed dialogues, with a durable memory of what was already said. */
  private readonly memory = new DialogueMemory();

  constructor(office: OfficeState, options?: { locale?: Locale }) {
    this.office = office;
    this.locale = options?.locale ?? 'ru';
    for (const tile of office.walkableTiles) this.walkable.add(`${tile.col},${tile.row}`);

    const landmarks = office.getLayout().landmarks;
    this.entrance = landmarks?.entrance ?? null;
    this.guardPost = landmarks?.guardPost ?? null;
    this.cleanerBase = landmarks?.cleanerBase ?? null;
    this.smoking = landmarks?.smoking ?? null;
    this.collectSpots();
  }

  /** Stains the cleaner still has to wash. */
  activeStains(): Stain[] {
    return this.stains.map((stain) => ({ ...stain }));
  }

  /**
   * Recompute everything derived from the layout after the user edited a wall,
   * a floor or a door. Plans are dropped: a path may no longer exist.
   */
  refreshFromLayout(): void {
    this.walkable.clear();
    for (const tile of this.office.walkableTiles) this.walkable.add(`${tile.col},${tile.row}`);
    this.coffeeSpots.length = 0;
    this.boardSpots.length = 0;
    this.dirtySpots.length = 0;
    this.bossDesk = null;
    this.collectSpots();
    this.plans.clear();
    this.bubbles.clear();
    this.stains.length = 0;
  }

  setLocale(locale: Locale): void {
    this.locale = locale;
  }

  /**
   * Push the current roster in. Anyone who disappeared — or went back to work —
   * loses their plan immediately, so a live task always wins over small talk.
   */
  setAgents(agents: LifeAgent[]): void {
    this.agents = agents;
    const byId = new Map(agents.map((agent) => [agent.id, agent]));
    for (const id of [...this.plans.keys()]) {
      const agent = byId.get(id);
      if (!agent || agent.isActive) this.release(id, Date.now(), 0);
    }
  }

  /** Bubbles that are still on screen, in stable order. */
  activeBubbles(now = Date.now()): OfficeBubble[] {
    for (const [id, bubble] of [...this.bubbles]) {
      if (bubble.until <= now) this.bubbles.delete(id);
    }
    return [...this.bubbles.values()].sort((left, right) => left.agentId - right.agentId);
  }

  /** One scheduler step. Called from a React interval, not from the render loop. */
  tick(now = Date.now()): void {
    this.prune(now);
    this.pruneStains(now);
    for (const [id, plan] of [...this.plans]) this.advance(id, plan, now);
    this.maybeSpill(now);
    this.considerNewPlans(now);
  }

  /** A stain nobody reached in three minutes dries out (otherwise it lives forever). */
  private pruneStains(now: number): void {
    for (let index = this.stains.length - 1; index >= 0; index--) {
      if (now - this.stains[index].createdAt > 180_000) this.stains.splice(index, 1);
    }
  }

  /** Someone clumsy drops coffee: the cleaner will have to deal with it. */
  private maybeSpill(now: number): void {
    if (this.stains.length >= 5) return;
    // ~ once every 25 seconds at a 450 ms tick.
    if (Math.random() > 0.018) return;

    const candidates = [...this.office.characters.values()].filter((ch) => {
      if (ch.isSubagent) return false;
      const role = this.agents.find((agent) => agent.id === ch.id)?.npcRole;
      // The cleaner, the courier and the guard are never the ones spilling.
      return role !== 'cleaner' && role !== 'courier' && role !== 'guard';
    });
    if (candidates.length === 0) return;

    const ch = this.pick(candidates);
    // A stain on a seat tile would never be reachable: spill on the floor around.
    const around: Tile[] = [
      { col: ch.tileCol, row: ch.tileRow },
      { col: ch.tileCol + 1, row: ch.tileRow },
      { col: ch.tileCol - 1, row: ch.tileRow },
      { col: ch.tileCol, row: ch.tileRow + 1 },
      { col: ch.tileCol, row: ch.tileRow - 1 },
    ].filter((tile) => this.isWalkable(tile));
    const spot = around[0] ?? null;
    if (!spot) return;
    if (this.stains.some((stain) => stain.col === spot.col && stain.row === spot.row)) return;

    this.stains.push({ id: this.nextStainId++, col: spot.col, row: spot.row, createdAt: now });
    const oops = this.locale === 'en' ? ['Oops…', 'Oh no.', 'Not again…'] : ['Ой…', 'Ой, блин.', 'Опять…'];
    this.say(ch.id, this.pick(oops), 'chat', now);
  }

  // ── Spots ──────────────────────────────────────────────────────

  private collectSpots(): void {
    for (const item of this.office.getLayout().furniture) {
      const entry = getCatalogEntry(item.type);
      const width = entry?.footprintW ?? 1;
      const height = entry?.footprintH ?? 1;
      const around: Tile[] = [];
      for (let dc = 0; dc < width; dc++) {
        around.push({ col: item.col + dc, row: item.row + height });
        around.push({ col: item.col + dc, row: item.row - 1 });
      }
      for (let dr = 0; dr < height; dr++) {
        around.push({ col: item.col - 1, row: item.row + dr });
        around.push({ col: item.col + width, row: item.row + dr });
      }
      const free = around.filter((tile) => this.isWalkable(tile));
      if (item.type === 'COFFEE') this.coffeeSpots.push(...free);
      if (item.type === 'WHITEBOARD') this.boardSpots.push(...free);
      if (item.type === 'BIN' || item.type === 'COFFEE' || item.type === 'TOILET' || item.type === 'SINK') {
        this.dirtySpots.push(...free);
      }
      // Самый правый стол — кабинет начальника.
      if (item.type === 'DESK_FRONT' && free.length > 0) {
        const best = free.reduce((left, right) => (right.col > left.col ? right : left));
        if (!this.bossDesk || best.col > this.bossDesk.col) this.bossDesk = best;
      }
    }
  }

  private isWalkable(tile: Tile): boolean {
    return this.walkable.has(`${tile.col},${tile.row}`);
  }

  // ── Plan lifecycle ─────────────────────────────────────────────

  private prune(now: number): void {
    for (const [id, plan] of [...this.plans]) {
      const ch = this.office.characters.get(id);
      if (!ch || ch.isActive || ch.isSubagent) {
        this.release(id, now, 0);
        continue;
      }
      if (now > plan.until) this.release(id, now);
    }
    for (const [id, bubble] of [...this.bubbles]) {
      if (bubble.until <= now) this.bubbles.delete(id);
    }
  }

  private release(id: number, now: number, cooldownMs = COOLDOWN_MS): void {
    this.plans.delete(id);
    this.bubbles.delete(id);
    if (cooldownMs > 0) {
      this.cooldownUntil.set(id, now + cooldownMs * (0.7 + Math.random() * 0.8));
    }
    const ch = this.office.characters.get(id);
    if (ch && !ch.isActive) ch.wanderTimer = 1 + Math.random() * 3;
  }

  private advance(id: number, plan: Plan, now: number): void {
    const ch = this.office.characters.get(id);
    if (!ch) return;

    if (plan.phase === 'walk') {
      const arrived =
        plan.target !== undefined && ch.tileCol === plan.target.col && ch.tileRow === plan.target.row;
      if (!arrived) {
        // Walking can stall (a chair got taken, a path was cut); give up quietly.
        if (now > plan.until) this.release(id, now, 5_000);
        return;
      }
      plan.phase = 'hold';
      plan.until = now + (plan.kind === 'chat' ? 20_000 : 8_000 + Math.random() * 6_000);
      plan.nextLineAt = now + 600;
      if (plan.kind === 'coffee') this.say(id, this.pickFresh(soloLines(this.locale).coffee), 'coffee', now);
      if (plan.kind === 'whiteboard')
        this.say(id, this.pickFresh(soloLines(this.locale).whiteboard), 'idea', now);
      if (plan.kind === 'clean') {
        // Домыла: пятно исчезает сразу, как она встала на него.
        if (plan.stainId !== undefined) {
          const index = this.stains.findIndex((stain) => stain.id === plan.stainId);
          if (index >= 0) this.stains.splice(index, 1);
        }
        plan.until = now + (plan.stainId !== undefined ? 2_600 : 5_000 + Math.random() * 5_000);
        this.say(id, this.pickFresh(roleLines(this.locale).cleaner), 'clean', now);
      }
      if (plan.kind === 'boss') {
        if (plan.stage === 'office') {
          plan.until = now + 18_000;
        } else {
          plan.until = now + 3_000 + Math.random() * 2_000;
          this.say(id, this.pickFresh(roleLines(this.locale).boss), 'boss', now);
        }
      }
      if (plan.kind === 'guard') {
        plan.until = now + 22_000;
        if (Math.random() < 0.5) {
          const lines = this.locale === 'en'
            ? ['Show your pass, please.', 'Delivery? Sign here.', 'No pass, no coffee.']
            : ['Пропуск покажите.', 'Курьер? Распишитесь.', 'Без пропуска — без кофе.'];
          this.say(id, this.pick(lines), 'chat', now);
        }
      }
      if (plan.kind === 'courier') {
        if (plan.courierStage === 2) {
          this.release(id, now, 90_000);
          return;
        }
        const guard = this.agents.find((agent) => agent.npcRole === 'guard');
        const recipients = this.agents
          .filter((agent) => agent.npcRole !== 'guard' && agent.npcRole !== 'courier')
          .map((agent) => agent.name);
        const recipient = recipients.length > 0 ? this.pick(recipients) : null;
        const forgotBadge = Math.random() < 0.3;

        if (guard) {
          this.say(guard.id, this.locale === 'en' ? 'Pass, please.' : 'Пропуск, пожалуйста.', 'chat', now);
        }
        this.say(
          id,
          forgotBadge
            ? this.locale === 'en'
              ? 'Forgot it at home…'
              : 'Забыл… дома остался.'
            : this.locale === 'en'
              ? 'Here, delivery.'
              : 'Вот, доставка.',
          'chat',
          now,
        );
        if (guard) {
          this.say(
            guard.id,
            forgotBadge
              ? this.locale === 'en'
                ? 'No pass, no entry. Maybe you were fired and it is my fault…'
                : 'Без пропуска нельзя. Может, тебя уволили, а я виноват? Иди домой.'
              : this.locale === 'en'
                ? `Come in. Recipient — ${recipient ?? 'the team'}.`
                : `Проходите. Получатель — ${recipient ?? 'вся команда'}.`,
            'chat',
            now,
          );
        }
        plan.phase = 'hold';
        plan.courierStage = 1;
        plan.until = now + 4_500;
        return;
      }
      if (plan.kind === 'smoke') {
        plan.until = now + 12_000 + Math.random() * 8_000;
        this.say(id, this.pickFresh(roleLines(this.locale).smoke), 'chat', now);
      }
      return;
    }

    // Holding still: pin the engine's wander timer so it cannot walk off.
    ch.wanderTimer = HOLD_PIN;

    const partnerPlan = plan.partnerId !== undefined ? this.plans.get(plan.partnerId) : undefined;
    const partner = plan.partnerId !== undefined ? this.office.characters.get(plan.partnerId) : undefined;

    if (plan.partnerId !== undefined && !partner) {
      this.release(id, now, 4_000);
      return;
    }

    if (plan.phase === 'hold' && plan.partnerId !== undefined && partner) {
      if (partnerPlan?.phase === 'hold') {
        // Only the initiator sets up the script; the partner waits to be told.
        this.startTalk(id, plan, now);
        this.beginPartnerTalk(plan.partnerId, now);
      }
      return;
    }

    if (plan.phase === 'talk' && partner && partnerPlan) {
      ch.dir = directionBetween(
        { col: ch.tileCol, row: ch.tileRow },
        { col: partner.tileCol, row: partner.tileRow },
      );
      const isInitiator = partnerPlan.partnerId === id;
      if (isInitiator && now >= (plan.nextLineAt ?? 0)) this.playNextLine(id, plan, now);
      return;
    }

    // Boss: после разноса идёт к себе в кабинет и сидит там.
    if (plan.kind === 'boss' && plan.stage === 'patrol' && now >= plan.until) {
      if (this.bossDesk && this.office.walkToTile(id, this.bossDesk.col, this.bossDesk.row)) {
        plan.phase = 'walk';
        plan.stage = 'office';
        plan.target = this.bossDesk;
        plan.until = now + 30_000;
      } else {
        this.release(id, now, 10_000);
      }
      return;
    }

    if (plan.kind === 'boss') {
      if (now >= plan.until) this.release(id, now, 8_000);
      return;
    }

    // Перекур закончился — обратно в офис.
    if (plan.kind === 'smoke') {
      if (now >= plan.until) this.release(id, now, 25_000);
      return;
    }

    // Уборщица домыла пятно — оно исчезает.
    if (plan.kind === 'clean') {
      if (now >= plan.until) {
        if (plan.stainId !== undefined) {
          const index = this.stains.findIndex((stain) => stain.id === plan.stainId);
          if (index >= 0) this.stains.splice(index, 1);
        }
        this.release(id, now, 6_000);
      }
      return;
    }

    // Курьер расписался и уходит ко входу.
    if (plan.kind === 'courier' && plan.courierStage === 1 && now >= plan.until) {
      const target = this.entrance;
      if (target && this.office.walkToTile(id, target.col, target.row)) {
        plan.phase = 'walk';
        plan.courierStage = 2;
        plan.target = target;
        plan.until = now + 25_000;
      } else {
        this.release(id, now, 90_000);
      }
      return;
    }

    if (plan.kind === 'guard') {
      if (now >= plan.until) this.release(id, now, 15_000);
      return;
    }
  }

  private startTalk(id: number, plan: Plan, now: number): void {
    const names = this.agents.map((agent) => agent.name);
    // Two composed exchanges: four lines, none of them heard before.
    plan.dialogues = [
      this.memory.compose(this.locale, names, plan.forceTopic),
      this.memory.compose(this.locale, names, plan.forceTopic),
    ];
    plan.phase = 'talk';
    plan.until = now + 60_000;
    plan.turn = 0;
    plan.linesPlayed = 0;
    plan.nextLineAt = now + 700;
  }

  private beginPartnerTalk(partnerId: number, now: number): void {
    const partnerPlan = this.plans.get(partnerId);
    if (!partnerPlan) return;
    partnerPlan.phase = 'talk';
    partnerPlan.until = now + 60_000;
  }

  private playNextLine(initiatorId: number, plan: Plan, now: number): void {
    const partnerId = plan.partnerId;
    if (partnerId === undefined) return;

    const dialogues = plan.dialogues ?? [];
    if (dialogues.length === 0) return;
    const exchangeIndex = Math.min(Math.floor((plan.linesPlayed ?? 0) / 2), dialogues.length - 1);
    const dialogue = dialogues[exchangeIndex];
    const speakerId = plan.turn === 1 ? partnerId : initiatorId;
    const text = plan.turn === 1 ? dialogue.b : dialogue.a;

    this.say(speakerId, text, dialogue.topic === 'gossip' ? 'gossip' : 'chat', now);

    plan.linesPlayed = (plan.linesPlayed ?? 0) + 1;
    plan.turn = plan.turn === 1 ? 0 : 1;
    plan.nextLineAt = now + 3_400 + Math.random() * 1_600;

    if (plan.linesPlayed >= TALK_LINES) {
      this.release(partnerId, now);
      this.release(initiatorId, now);
    }
  }

  // ── Choosing what to do next ────────────────────────────────────

  private considerNewPlans(now: number): void {
    const free = this.agents
      .filter((agent) => !agent.isActive && this.office.characters.has(agent.id))
      .filter((agent) => !this.plans.has(agent.id))
      .filter((agent) => (this.cooldownUntil.get(agent.id) ?? 0) <= now);
    if (free.length === 0) return;

    // Cast NPCs live their own life: the cleaner does a round, the boss walks the
    // floor, the gossips find each other. They act more often than agents, and
    // with lower cooldowns, so the office never looks abandoned.
    const castIdle = free.filter((agent) => agent.npcRole && agent.npcRole !== 'extra');
    if (castIdle.length > 0 && Math.random() < 0.75) {
      const npc = this.pick(castIdle);
      if (this.startNpcPlan(npc, free, now)) return;
    }

    const idle = free.filter((agent) => !agent.npcRole || agent.npcRole === 'extra');
    if (idle.length === 0) return;

    // The scheduler is deliberately lazy: this leaves the engine's own wandering
    // in charge most of the time and only occasionally hijacks someone with a
    // purpose.
    if (Math.random() > 0.45) return;

    if (idle.length >= 2 && Math.random() < 0.6) {
      this.startChatPair(idle, now);
      return;
    }

    // Покурить выходят и агенты, и «просто люди» — в курилке травят анекдоты.
    const smoker = free.find(
      (agent) =>
        agent.npcRole !== 'cleaner' &&
        agent.npcRole !== 'courier' &&
        agent.npcRole !== 'guard' &&
        agent.npcRole !== 'boss',
    );
    if (smoker && this.smokeSpots().length > 0 && Math.random() < 0.16) {
      this.startWalk(smoker.id, this.pick(this.smokeSpots()), 'smoke', now);
      return;
    }

    const agent = this.pick(idle);
    const spotKind: SpotKind =
      Math.random() < 0.6 || this.boardSpots.length === 0 ? 'coffee' : 'whiteboard';
    const spots = spotKind === 'coffee' ? this.coffeeSpots : this.boardSpots;
    this.startWalk(agent.id, spots.length > 0 ? this.pick(spots) : this.pickWalkable(), spotKind, now);
  }

  /** Свободные клетки курилки: сам landmark и его соседи. */
  private smokeSpots(): Tile[] {
    if (!this.smoking) return [];
    const around: Tile[] = [
      this.smoking,
      { col: this.smoking.col + 1, row: this.smoking.row },
      { col: this.smoking.col - 1, row: this.smoking.row },
      { col: this.smoking.col, row: this.smoking.row + 1 },
      { col: this.smoking.col, row: this.smoking.row - 1 },
    ];
    return around.filter((tile) => this.isWalkable(tile));
  }

  /** One plan for a cast NPC. Returns false when it could not be started. */
  private startNpcPlan(npc: LifeAgent, free: LifeAgent[], now: number): boolean {
    if (npc.npcRole === 'cleaner') {
      // Сначала пятна: их надо вымыть, иначе офис зарастёт.
      const ch = this.office.characters.get(npc.id);
      const stain = ch
        ? [...this.stains].sort(
            (left, right) =>
              Math.abs(left.col - ch.tileCol) +
              Math.abs(left.row - ch.tileRow) -
              (Math.abs(right.col - ch.tileCol) + Math.abs(right.row - ch.tileRow)),
          )[0]
        : this.stains[0];
      if (stain && this.office.walkToTile(npc.id, stain.col, stain.row)) {
        this.plans.set(npc.id, {
          kind: 'clean',
          phase: 'walk',
          until: now + 40_000,
          target: { col: stain.col, row: stain.row },
          stainId: stain.id,
        });
        return true;
      }

      const spots = this.dirtySpots.length > 0 ? this.dirtySpots : this.office.walkableTiles;
      const target = this.pick(spots);
      if (!this.office.walkToTile(npc.id, target.col, target.row)) return false;
      this.plans.set(npc.id, { kind: 'clean', phase: 'walk', until: now + 30_000, target });
      return true;
    }

    if (npc.npcRole === 'guard') {
      const post = this.guardPost ?? this.entrance ?? this.cleanerBase;
      if (!post || !this.office.walkToTile(npc.id, post.col, post.row)) return false;
      this.plans.set(npc.id, { kind: 'guard', phase: 'walk', until: now + 40_000, target: post });
      return true;
    }

    if (npc.npcRole === 'courier') {
      const post = this.guardPost ?? this.entrance;
      if (!post || !this.office.walkToTile(npc.id, post.col, post.row)) return false;
      this.plans.set(npc.id, {
        kind: 'courier',
        phase: 'walk',
        until: now + 40_000,
        target: post,
        courierStage: 0,
      });
      return true;
    }

    if (npc.npcRole === 'boss') {
      // Половина обходов — «порулить» кем-то живым, половина — к себе в кабинет.
      const victims = free.filter((other) => other.id !== npc.id && !other.npcRole);
      if (Math.random() < 0.5 && victims.length > 0) {
        const victimCh = this.office.characters.get(this.pick(victims).id);
        const spot = victimCh ? this.openTileNear(victimCh) : null;
        if (spot && this.office.walkToTile(npc.id, spot.col, spot.row)) {
          this.plans.set(npc.id, {
            kind: 'boss',
            phase: 'walk',
            until: now + 30_000,
            target: spot,
            stage: 'patrol',
          });
          return true;
        }
      }
      if (this.bossDesk && this.office.walkToTile(npc.id, this.bossDesk.col, this.bossDesk.row)) {
        this.plans.set(npc.id, {
          kind: 'boss',
          phase: 'walk',
          until: now + 30_000,
          target: this.bossDesk,
          stage: 'office',
        });
        return true;
      }
      return false;
    }

    if (npc.npcRole === 'gossip') {
      const partner =
        free.find((other) => other.id !== npc.id && other.npcRole === 'gossip') ??
        free.find((other) => other.id !== npc.id);
      if (!partner) return false;
      return this.startChatPair([npc, partner], now, 'gossip');
    }

    return false;
  }

  private startWalk(agentId: number, target: Tile, kind: SpotKind, now: number): void {
    if (!this.office.walkToTile(agentId, target.col, target.row)) {
      this.cooldownUntil.set(agentId, now + 8_000);
      return;
    }
    this.plans.set(agentId, { kind, phase: 'walk', until: now + 25_000, target });
  }

  private startChatPair(idle: LifeAgent[], now: number, forceTopic?: string): boolean {
    const shuffled = [...idle].sort(() => Math.random() - 0.5);
    for (const initiator of shuffled) {
      const partner = shuffled.find((candidate) => candidate.id !== initiator.id);
      if (!partner) continue;
      const initiatorCh = this.office.characters.get(initiator.id);
      if (!initiatorCh || !isStanding(initiatorCh)) continue;

      const spot = this.openTileNear(initiatorCh);
      if (!spot) continue;

      this.plans.set(initiator.id, {
        kind: 'chat',
        phase: 'hold',
        until: now + 20_000,
        partnerId: partner.id,
        forceTopic,
        target: { col: initiatorCh.tileCol, row: initiatorCh.tileRow },
      });
      initiatorCh.wanderTimer = HOLD_PIN;

      if (!this.office.walkToTile(partner.id, spot.col, spot.row)) {
        this.release(initiator.id, now, 4_000);
        continue;
      }
      this.plans.set(partner.id, {
        kind: 'chat',
        phase: 'walk',
        until: now + 20_000,
        target: spot,
        partnerId: initiator.id,
      });
      return true;
    }
    return false;
  }

  /** A free walkable neighbour of `ch`, so the partner can stand next to it. */
  private openTileNear(ch: Character): Tile | null {
    const neighbours: Tile[] = [
      { col: ch.tileCol + 1, row: ch.tileRow },
      { col: ch.tileCol - 1, row: ch.tileRow },
      { col: ch.tileCol, row: ch.tileRow + 1 },
      { col: ch.tileCol, row: ch.tileRow - 1 },
    ].filter((tile) => this.isWalkable(tile));

    const taken = new Set<string>();
    for (const plan of this.plans.values()) {
      if (plan.target) taken.add(`${plan.target.col},${plan.target.row}`);
    }
    const free = neighbours.filter((tile) => !taken.has(`${tile.col},${tile.row}`));
    if (free.length === 0) return null;
    return free[Math.floor(Math.random() * free.length)];
  }

  private pickWalkable(): Tile {
    return this.pick(this.office.walkableTiles);
  }

  private pick<T>(items: T[]): T {
    return items[Math.floor(Math.random() * items.length)];
  }

  private say(agentId: number, text: string, tone: BubbleTone, now: number): void {
    if (!text) return;
    this.bubbles.set(agentId, { agentId, text, tone, until: now + 5_200 });
  }

  /**
   * Pick a solo line nobody has used recently — two characters reaching the
   * coffee machine together should not say the same sentence in unison.
   */
  private pickFresh(lines: string[]): string {
    const fresh = lines.filter((line) => !this.recentSolo.has(line));
    const line = this.pick(fresh.length > 0 ? fresh : lines);
    this.recentSolo.add(line);
    if (this.recentSolo.size > 8) {
      const oldest = this.recentSolo.values().next().value;
      if (oldest !== undefined) this.recentSolo.delete(oldest);
    }
    return line;
  }

  /** Bubble anchor in world pixels: just above the character's head. */
  static bubbleAnchor(ch: Character): { x: number; y: number } {
    return { x: ch.x, y: ch.y - TILE_SIZE * 1.35 };
  }
}
