'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

import { OfficeCanvas } from '@/pixel-agents/webview-ui/src/office/components';
import { EditorState } from '@/pixel-agents/webview-ui/src/office/editor/editorState';
import { OfficeState } from '@/pixel-agents/webview-ui/src/office/engine/officeState';
import { TILE_SIZE } from '@/pixel-agents/webview-ui/src/office/types';
import { prepareOfficeAssets } from '@/pixel-agents/webview-ui/src/office/browserAssets';
import { prepareOfficeCast } from '@/pixel-agents/webview-ui/src/office/castBootstrap';
import { getLoadedCharacterCount } from '@/pixel-agents/webview-ui/src/office/sprites/spriteData';
import { OfficeLife, type NpcRole, type OfficeBubble, type Stain } from '@/pixel-agents/webview-ui/src/office/life';
import { overlayProjection, mapOffset } from '@/pixel-agents/webview-ui/src/office/projection';
import {
  clearSavedLayout,
  fetchBundledLayout,
  paintTile,
  saveLayout,
  type TileBrush,
} from '@/pixel-agents/webview-ui/src/office/layoutStorage';

export type PixelOfficeAgent = {
  id: number;
  name: string;
  role: string;
  color: string;
  isActive: boolean;
  /** False when the agent exists but has no API key yet — then it is an NPC. */
  apiKeyConfigured?: boolean;
};

type PixelOfficeProps = {
  locale: 'ru' | 'en';
  agents: PixelOfficeAgent[];
  running: boolean;
  task: string | null;
  onOpenChat: () => void;
  onQuickStart: () => void;
};

/** Agents that were not created in the database yet are drawn as stand-ins. */
type RosterEntry = {
  id: number;
  name: string;
  role: string;
  color: string;
  isActive: boolean;
  /** Present for stand-ins: they have no desk and only wander / live their life. */
  npcRole?: NpcRole;
};

const noop = () => {};

/** The roles the orchestrator can run: every one of them is visible in the office. */
const ROLE_ORDER = [
  'main',
  'architect',
  'reviewer',
  'tester',
  'security',
  'skeptic',
  'advisor',
  'observer',
  'orchestrator',
] as const;

const ROLE_LABELS: Record<string, { ru: string; en: string }> = {
  main: { ru: 'Главный', en: 'Lead' },
  architect: { ru: 'Архитектор', en: 'Architect' },
  reviewer: { ru: 'Ревьюер', en: 'Reviewer' },
  tester: { ru: 'Тестер', en: 'Tester' },
  security: { ru: 'Безопасник', en: 'Security' },
  skeptic: { ru: 'Фома', en: 'Skeptic' },
  advisor: { ru: 'Советник', en: 'Advisor' },
  observer: { ru: 'Наблюдатель', en: 'Observer' },
  orchestrator: { ru: 'Оркестратор', en: 'Orchestrator' },
};

/** Cast NPCs that are not agents at all: they keep the office inhabited. */
const CAST_NPCS: Array<{ id: number; ru: string; en: string; role: string; npcRole: NpcRole; color: string }> = [
  { id: 9101, ru: 'Тётя Зина', en: 'Zina', role: 'cleaner', npcRole: 'cleaner', color: '#7fd6c2' },
  { id: 9102, ru: 'Шеф', en: 'The boss', role: 'boss', npcRole: 'boss', color: '#e8a24a' },
  { id: 9103, ru: 'Лена', en: 'Lena', role: 'gossip', npcRole: 'gossip', color: '#d98ab8' },
  { id: 9104, ru: 'Оля', en: 'Olga', role: 'gossip', npcRole: 'gossip', color: '#a98ad9' },
  { id: 9105, ru: 'Стажёр', en: 'Intern', role: 'extra', npcRole: 'extra', color: '#8ab8d9' },
  { id: 9106, ru: 'Охрана', en: 'Security', role: 'guard', npcRole: 'guard', color: '#6b8fb5' },
  { id: 9107, ru: 'Курьер', en: 'Courier', role: 'courier', npcRole: 'courier', color: '#c9a227' },
];

const NAMES_STORAGE_KEY = 'pixel-office:npc-names';

function loadCustomNames(): Record<string, string> {
  try {
    const raw = globalThis.localStorage?.getItem(NAMES_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** Speech-bubble skin per tone: a paper note, a coffee cup, a sticky idea, gossip. */
const TONE_CLASS: Record<OfficeBubble['tone'], string> = {
  chat: 'border-[#3a3a46] bg-[#f7f3e8] text-[#1b1b22]',
  coffee: 'border-[#5a3a1a] bg-[#ffe6bf] text-[#3a2510]',
  idea: 'border-[#1d4e63] bg-[#d8f3ff] text-[#0d2a36]',
  gossip: 'border-[#3d2a55] bg-[#ecdcff] text-[#241533]',
  clean: 'border-[#1f4f46] bg-[#d8f5ee] text-[#0d2f2a]',
  boss: 'border-[#5c2418] bg-[#ffd9cc] text-[#3a140c]',
};

const TONE_TAIL: Record<OfficeBubble['tone'], string> = {
  chat: 'border-t-[#f7f3e8]',
  coffee: 'border-t-[#ffe6bf]',
  idea: 'border-t-[#d8f3ff]',
  gossip: 'border-t-[#ecdcff]',
  clean: 'border-t-[#d8f5ee]',
  boss: 'border-t-[#ffd9cc]',
};

/** "4 агента" / "5 агентов" — Russian needs three forms, English just two. */
function agentsLabel(count: number, locale: 'ru' | 'en'): string {
  if (locale === 'en') return `${count} ${count === 1 ? 'agent' : 'agents'}`;
  const mod10 = count % 10;
  const mod100 = count % 100;
  const word =
    mod10 === 1 && mod100 !== 11
      ? 'агент'
      : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
        ? 'агента'
        : 'агентов';
  return `${count} ${word}`;
}

/**
 * The pixel office from pixel-agents, embedded in place of the old drawn studio.
 *
 * Four things happen here and nowhere else:
 *  - static assets and the character cast are prepared once (`prepareOfficeAssets`,
 *    `prepareOfficeCast`) because `OfficeState` resolves furniture and characters
 *    through module-level caches;
 *  - the roster is assembled: every orchestrator role is on the floor, agents
 *    with a key get a desk, the rest become NPC stand-ins, plus the cast
 *    (cleaner, boss, gossips, intern);
 *  - our characters are reconciled into office characters (add / activate / remove);
 *  - the canvas host (`OfficeCanvas`) gets the props it needs with the editor
 *    switched off — the office is a view here, not a level editor.
 */
export function PixelOffice({ locale, agents, running, task, onOpenChat, onQuickStart }: PixelOfficeProps) {
  const [office, setOffice] = useState<OfficeState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [bubbles, setBubbles] = useState<OfficeBubble[]>([]);
  const [stains, setStains] = useState<Stain[]>([]);
  const [customNames, setCustomNames] = useState<Record<string, string>>(() => loadCustomNames());
  const [renamingId, setRenamingId] = useState<number | null>(null);
  // Карточка агента: клик по человечку показывает карточку, а не уводит с «Мира».
  const [cardId, setCardId] = useState<number | null>(null);
  const [editMode, setEditMode] = useState(false);
  const [brush, setBrush] = useState<TileBrush>('wall');
  const panRef = useRef({ x: 0, y: 0 });
  const containerRef = useRef<HTMLDivElement>(null);
  const userZoomedRef = useRef(false);
  const lifeRef = useRef<OfficeLife | null>(null);
  const bubblesRef = useRef<OfficeBubble[]>([]);
  const stainsRef = useRef<Stain[]>([]);
  const bubbleElements = useRef(new Map<number, HTMLDivElement>());
  const stainElements = useRef(new Map<number, HTMLDivElement>());
  const [editorState] = useState(() => new EditorState());

  const renameNpc = (id: number, name: string) => {
    const trimmed = name.trim();
    if (trimmed) {
      const next = { ...customNames, [String(id)]: trimmed };
      setCustomNames(next);
      try {
        globalThis.localStorage?.setItem(NAMES_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore private mode: the rename still works for this session.
      }
    }
    setRenamingId(null);
  };

  // ── Roster: agents + NPC stand-ins + cast ──────────────────────
  const roster = useMemo<RosterEntry[]>(() => {
    const entries: RosterEntry[] = [];

    for (const [index, role] of ROLE_ORDER.entries()) {
      const agent = agents.find((candidate) => candidate.role === role);
      const label = ROLE_LABELS[role]?.[locale] ?? role;
      if (agent) {
        const hasKey = agent.apiKeyConfigured !== false;
        entries.push({
          id: agent.id,
          name: agent.name,
          role,
          color: agent.color,
          isActive: hasKey && running && agent.isActive,
          // An agent without a key is still an NPC in the office: it sits in the
          // floor plan but does not work, it lives the office life instead.
          npcRole: hasKey ? undefined : 'extra',
        });
      } else {
        entries.push({
          id: 9000 + index,
          name: label,
          role,
          color: '#8b93a7',
          isActive: false,
          npcRole: 'extra',
        });
      }
    }

    for (const cast of CAST_NPCS) {
      entries.push({
        id: cast.id,
        name: locale === 'en' ? cast.en : cast.ru,
        role: cast.role,
        color: cast.color,
        isActive: false,
        npcRole: cast.npcRole,
      });
    }

    return entries.map((entry) => ({
      ...entry,
      name: customNames[String(entry.id)] ?? entry.name,
    }));
  }, [agents, running, locale, customNames]);

  // ── Boot: assets + cast + the office itself ─────────────────────
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [layout] = await Promise.all([prepareOfficeAssets(), prepareOfficeCast()]);
        if (!alive) return;
        setOffice(new OfficeState(layout ?? undefined));
      } catch (err) {
        console.error('[pixel-office] failed to prepare the office', err);
        if (alive) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // ── Reconcile the roster with the office characters ────────────
  // The signature keeps this effect from re-running on every parent render
  // (ide-app rebuilds the agents array each time it renders).
  const rosterSignature = useMemo(
    () => roster.map((entry) => `${entry.id}:${entry.isActive ? 1 : 0}`).join('|'),
    [roster],
  );

  useEffect(() => {
    if (!office) return;
    const palettes = Math.max(1, getLoadedCharacterCount());
    const live = new Set<number>();

    roster.forEach((entry, index) => {
      live.add(entry.id);

      if (!office.characters.has(entry.id)) {
        if (entry.npcRole) {
          office.addWanderer(entry.id, index % palettes, Math.floor(index / palettes));
        } else {
          office.addAgent(entry.id, index % palettes, Math.floor(index / palettes), undefined, true);
        }
      }
      office.setAgentActive(entry.id, entry.isActive);
    });

    for (const id of [...office.characters.keys()]) {
      if (id > 0 && !live.has(id)) office.removeAgent(id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [office, rosterSignature]);

  // ── Fit the room to the panel ───────────────────────────────────
  // The layout is 44×21 tiles of 16 px, so at 100 % it is a stamp in the middle
  // of a wide panel. Fit it once and keep it fitted while the panel is resized —
  // until the user touches the zoom buttons themselves.
  useEffect(() => {
    if (!office) return;
    const element = containerRef.current;
    if (!element) return;
    const { cols, rows } = office.getLayout();

    const applyFit = () => {
      if (userZoomedRef.current) return;
      const rect = element.getBoundingClientRect();
      if (rect.width < 80 || rect.height < 80) return;
      const fit = Math.min(rect.width / (cols * TILE_SIZE), rect.height / (rows * TILE_SIZE));
      setZoom(Math.max(0.5, Math.min(3, Number(fit.toFixed(2)))));
    };

    applyFit();
    const observer = new ResizeObserver(applyFit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [office]);

  const changeZoom = (next: number) => {
    userZoomedRef.current = true;
    setZoom(Math.max(0.5, Math.min(3, Number(next.toFixed(2)))));
  };

  // ── Layout editor ───────────────────────────────────────────────
  // Screen point → tile, using the same projection the renderer uses, so a
  // painted tile lands exactly under the cursor at any zoom or pan.
  const paintAt = (clientX: number, clientY: number) => {
    if (!office) return;
    const host = containerRef.current;
    if (!host) return;
    const rect = host.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const layout = office.getLayout();
    const { offsetX, offsetY } = mapOffset(
      rect.width * dpr,
      rect.height * dpr,
      layout.cols,
      layout.rows,
      zoom,
      panRef.current.x,
      panRef.current.y,
    );
    const worldX = ((clientX - rect.left) * dpr - offsetX) / zoom;
    const worldY = ((clientY - rect.top) * dpr - offsetY) / zoom;
    const col = Math.floor(worldX / TILE_SIZE);
    const row = Math.floor(worldY / TILE_SIZE);

    const next = paintTile(layout, col, row, brush);
    if (!next) return;
    office.rebuildFromLayout(next);
    lifeRef.current?.refreshFromLayout();
    saveLayout(next);
  };

  const resetLayout = async () => {
    if (!office) return;
    const bundled = await fetchBundledLayout();
    if (!bundled) return;
    clearSavedLayout();
    office.rebuildFromLayout(bundled);
    lifeRef.current?.refreshFromLayout();
    setEditMode(false);
  };

  // ── Office life: coffee, whiteboard chats, cleaner, boss, gossip ──
  useEffect(() => {
    if (!office) return;
    const life = new OfficeLife(office, { locale });
    life.setAgents(
      roster.map((entry) => ({
        id: entry.id,
        name: entry.name,
        isActive: entry.isActive,
        npcRole: entry.npcRole,
      })),
    );
    lifeRef.current = life;
    // Debug handle for the office: lets you inspect stains/plans from the console.
    if (process.env.NODE_ENV !== 'production') {
      (globalThis as unknown as { __officeLife?: OfficeLife }).__officeLife = life;
    }

    const timer = window.setInterval(() => {
      life.tick();
      const next = life.activeBubbles();
      const current = bubblesRef.current;
      const changed =
        next.length !== current.length ||
        next.some(
          (bubble, index) =>
            bubble.agentId !== current[index].agentId ||
            bubble.text !== current[index].text ||
            bubble.tone !== current[index].tone,
        );
      if (changed) {
        bubblesRef.current = next;
        setBubbles(next);
      }

      const nextStains = life.activeStains();
      const stainsChanged =
        nextStains.length !== stainsRef.current.length ||
        nextStains.some((stain, index) => stain.id !== stainsRef.current[index]?.id);
      if (stainsChanged) {
        stainsRef.current = nextStains;
        setStains(nextStains);
      }
    }, 450);

    return () => {
      window.clearInterval(timer);
      lifeRef.current = null;
    };
    // The scheduler is rebuilt only with the office itself; roster and locale
    // changes are pushed in through the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [office]);

  useEffect(() => {
    lifeRef.current?.setLocale(locale);
  }, [locale]);

  useEffect(() => {
    lifeRef.current?.setAgents(
      roster.map((entry) => ({
        id: entry.id,
        name: entry.name,
        isActive: entry.isActive,
        npcRole: entry.npcRole,
      })),
    );
  }, [roster]);

  // Speech bubbles follow their character every frame without re-rendering React.
  useEffect(() => {
    let frame = 0;
    const step = () => {
      frame = requestAnimationFrame(step);
      const host = containerRef.current;
      if (!host) return;
      const rect = host.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const projection = overlayProjection(
        office?.getLayout() ?? { cols: 1, rows: 1 },
        rect,
        zoom,
        panRef.current,
        window.devicePixelRatio || 1,
      );

      // Nudge neighbours apart so two people talking face to face do not stack
      // their bubbles on top of each other; when they still collide, stack the
      // newer one above.
      const placed: Array<{ x: number; y: number }> = [];
      const entries = [...bubbleElements.current.entries()]
        .map(([agentId, element]) => {
          const character = office?.characters.get(agentId);
          if (!character) return null;
          const anchor = OfficeLife.bubbleAnchor(character);
          const side = agentId % 2 === 0 ? 1 : -1;
          return {
            element,
            x: Math.round(projection.toScreenX(anchor.x)) + side * 26,
            y: Math.round(projection.toScreenY(anchor.y)),
          };
        })
        .filter((entry): entry is { element: HTMLDivElement; x: number; y: number } => entry !== null)
        .sort((left, right) => left.y - right.y);

      for (const entry of entries) {
        entry.element.style.display = '';
        let y = entry.y;
        while (placed.some((other) => Math.abs(other.y - y) < 46 && Math.abs(other.x - entry.x) < 190)) {
          y -= 46;
        }
        // Keep the bubble inside the panel: above the header it would be clipped.
        y = Math.max(10, y);
        const x = Math.min(Math.max(entry.x, 70), Math.max(70, rect.width - 70));
        placed.push({ x, y });
        entry.element.style.left = `${x}px`;
        entry.element.style.top = `${y}px`;
      }

      // Stains sit on the floor: top-left of their tile, scaled with the map.
      for (const [id, element] of stainElements.current) {
        const stain = stainsRef.current.find((candidate) => candidate.id === id);
        if (!stain) {
          element.style.display = 'none';
          continue;
        }
        element.style.display = '';
        element.style.left = `${Math.round(projection.toScreenX(stain.col * TILE_SIZE))}px`;
        element.style.top = `${Math.round(projection.toScreenY(stain.row * TILE_SIZE))}px`;
        element.style.width = `${Math.max(5, Math.round(11 * zoom))}px`;
        element.style.height = `${Math.max(4, Math.round(8 * zoom))}px`;
      }
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [office, zoom]);

  const activeCount = roster.filter((entry) => entry.isActive).length;
  const copy = locale === 'en'
    ? { title: 'Office', empty: 'The office is empty', hint: 'Click an agent to open the chat', zoom: 'Zoom' }
    : { title: 'Офис', empty: 'В офисе пока никого', hint: 'Клик по имени внизу — карточка агента; чат открывается кнопкой', zoom: 'Масштаб' };

  if (error) {
    return (
      <div className="flex h-full min-h-[320px] items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-6 text-center text-xs text-rose-300">
        {locale === 'en' ? 'The office could not start: ' : 'Не удалось запустить офис: '}
        {error}
      </div>
    );
  }

  if (!office) {
    return (
      <div className="flex h-full min-h-[320px] flex-col items-center justify-center gap-2 rounded-xl border border-[var(--border-default)] bg-[#14141c] text-xs text-slate-400">
        <div className="h-6 w-6 animate-pulse rounded bg-slate-700" />
        {locale === 'en' ? 'Loading the office…' : 'Загружаю офис…'}
      </div>
    );
  }

  return (
    <div ref={containerRef} className="relative h-full min-h-[320px] w-full overflow-hidden rounded-xl border border-[var(--border-default)] bg-[#14141c]">
      <OfficeCanvas
        officeState={office}
        onClick={noop}
        isEditMode={false}
        editorState={editorState}
        onEditorTileAction={noop}
        onEditorEraseAction={noop}
        onEditorSelectionChange={noop}
        onDeleteSelected={noop}
        onRotateSelected={noop}
        onDrop={noop}
        editorTick={0}
        zoom={zoom}
        onZoomChange={setZoom}
        panRef={panRef}
        showAreas={false}
        activeAreaLabel={null}
      />

      {/* Layout editor: paint walls, floors and doors straight on the canvas */}
      {editMode ? (
        <>
          <div
            className="absolute inset-0 z-10 cursor-crosshair"
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              paintAt(event.clientX, event.clientY);
            }}
            onPointerMove={(event) => {
              if (event.buttons === 1) paintAt(event.clientX, event.clientY);
            }}
          />
          <div className="absolute left-3 top-16 z-20 flex flex-wrap items-center gap-1 rounded-lg border border-white/15 bg-black/75 p-1.5 text-[10px] text-slate-200">
            <span className="px-1 text-slate-400">{locale === 'en' ? 'Editor:' : 'Редактор:'}</span>
            {([
              ['wall', locale === 'en' ? '🧱 Wall' : '🧱 Стена'],
              ['floor', locale === 'en' ? '▫️ Floor' : '▫️ Пол'],
              ['door', locale === 'en' ? '🚪 Door' : '🚪 Дверь'],
            ] as Array<[TileBrush, string]>).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setBrush(value)}
                className={
                  'rounded border px-1.5 py-0.5 ' +
                  (brush === value
                    ? 'border-emerald-400/60 bg-emerald-400/15 text-emerald-100'
                    : 'border-white/15 bg-black/40 hover:bg-black/60')
                }
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void resetLayout()}
              className="rounded border border-white/15 bg-black/40 px-1.5 py-0.5 hover:bg-black/60"
            >
              {locale === 'en' ? '↩ Reset' : '↩ Сброс'}
            </button>
            <button
              type="button"
              onClick={() => setEditMode(false)}
              className="rounded border border-emerald-400/40 bg-emerald-400/10 px-1.5 py-0.5 text-emerald-100 hover:bg-emerald-400/20"
            >
              {locale === 'en' ? 'Done' : 'Готово'}
            </button>
          </div>
        </>
      ) : null}

      {/* Coffee stains: the cleaner's homework */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {stains.map((stain) => (
          <div
            key={stain.id}
            data-stain={stain.id}
            ref={(element) => {
              if (element) stainElements.current.set(stain.id, element);
              else stainElements.current.delete(stain.id);
            }}
            className="absolute rounded-[45%] bg-[#5b3a22]/70"
            style={{ boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.28)' }}
          />
        ))}
      </div>

      {/* Speech bubbles: positioned imperatively every frame above the speaker */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {bubbles.map((bubble) => (
          <div
            key={bubble.agentId}
            data-bubble={bubble.agentId}
            ref={(element) => {
              if (element) bubbleElements.current.set(bubble.agentId, element);
              else bubbleElements.current.delete(bubble.agentId);
            }}
            className="absolute -translate-x-1/2 -translate-y-full will-change-transform"
          >
            <div
              className={
                'relative max-w-[230px] rounded-sm border-2 px-2 py-1 font-mono text-[10px] leading-snug shadow-[2px_2px_0_rgba(0,0,0,0.5)] ' +
                TONE_CLASS[bubble.tone]
              }
            >
              {bubble.text}
              <span
                className={
                  'absolute left-1/2 top-full -ml-1.5 h-0 w-0 -translate-x-1/2 border-x-[6px] border-t-[7px] border-x-transparent ' +
                  TONE_TAIL[bubble.tone]
                }
              />
            </div>
          </div>
        ))}
      </div>

      {/* Header: what the studio is doing right now */}
      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-3 bg-gradient-to-b from-black/55 to-transparent p-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[10px] uppercase tracking-widest text-slate-400">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-400" />
            {copy.title}
            <span className="text-slate-500">
              {agentsLabel(agents.length, locale)}
              {activeCount > 0 ? ` · ${activeCount} ${locale === 'en' ? 'working' : 'в работе'}` : ''}
            </span>
          </div>
          <div className="mt-1 max-w-[520px] truncate text-xs text-slate-200" title={task ?? undefined}>
            {task ?? (running ? (locale === 'en' ? 'Working…' : 'Работаю…') : copy.empty)}
          </div>
        </div>
        <div className="pointer-events-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setEditMode((value) => !value);
              setBrush('wall');
            }}
            title={locale === 'en' ? 'Edit the office' : 'Редактировать офис'}
            className={
              'h-6 w-6 rounded border text-xs ' +
              (editMode
                ? 'border-emerald-400/60 bg-emerald-400/15 text-emerald-100'
                : 'border-white/15 bg-black/40 text-slate-200 hover:bg-black/60')
            }
          >
            ✏️
          </button>
          <button type="button" onClick={() => changeZoom(zoom - 0.25)} className="h-6 w-6 rounded border border-white/15 bg-black/40 text-xs text-slate-200 hover:bg-black/60" title={copy.zoom}>−</button>
          <span className="min-w-9 text-center text-[10px] text-slate-300">{Math.round(zoom * 100)}%</span>
          <button type="button" onClick={() => changeZoom(zoom + 0.25)} className="h-6 w-6 rounded border border-white/15 bg-black/40 text-xs text-slate-200 hover:bg-black/60" title={copy.zoom}>+</button>
        </div>
      </div>

      {/* Footer: agent legend + chat shortcut */}
      <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 bg-gradient-to-t from-black/55 to-transparent p-3">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {roster.map((entry) =>
            renamingId === entry.id ? (
              <input
                key={entry.id}
                autoFocus
                defaultValue={entry.name}
                onBlur={(event) => renameNpc(entry.id, event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') renameNpc(entry.id, event.currentTarget.value);
                  if (event.key === 'Escape') setRenamingId(null);
                }}
                className="w-28 rounded-full border border-white/25 bg-black/60 px-2 py-0.5 text-[10px] text-white outline-none"
              />
            ) : (
              <button
                key={entry.id}
                type="button"
                onClick={() => {
                  office.selectAndFollow(entry.id);
                  setCardId((current) => (current === entry.id ? null : entry.id));
                }}
                onDoubleClick={() => setRenamingId(entry.id)}
                title={`${entry.name} · ${entry.role} — двойной клик, чтобы переименовать`}
                className={
                  'flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] transition-colors ' +
                  (entry.isActive
                    ? 'border-emerald-400/40 bg-emerald-400/10 text-emerald-100 hover:bg-emerald-400/20'
                    : entry.npcRole
                      ? 'border-white/10 bg-black/30 text-slate-400 hover:bg-black/50'
                      : 'border-white/15 bg-black/40 text-slate-200 hover:bg-black/60')
                }
              >
                <span
                  className="inline-block h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: entry.color }}
                />
                <span className="max-w-[110px] truncate">{entry.name}</span>
              </button>
            ),
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button type="button" onClick={onQuickStart} className="rounded border border-white/15 bg-black/40 px-2 py-1 text-[10px] text-slate-200 hover:bg-black/60">
            🎓
          </button>
          <button type="button" onClick={onOpenChat} className="rounded border border-white/15 bg-black/40 px-2.5 py-1 text-[10px] text-slate-200 hover:bg-black/60">
            💬 {locale === 'en' ? 'Chat' : 'Чат'}
          </button>
        </div>
      </div>

      {cardId !== null ? (() => {
        const entry = roster.find((candidate) => candidate.id === cardId);
        if (!entry) return null;
        const roleLabel = ROLE_LABELS[entry.role]?.[locale] ?? entry.role;
        const status = entry.isActive
          ? (locale === 'en' ? 'Working' : 'В работе')
          : entry.npcRole
            ? (locale === 'en' ? 'No API key — office extra' : 'Без ключа — массовка офиса')
            : (locale === 'en' ? 'Idle' : 'Простаивает');
        return (
          <div className="absolute bottom-16 left-3 z-20 w-64 rounded-lg border border-white/15 bg-[#0f1020]/95 p-3 text-[11px] text-slate-200 shadow-2xl">
            <div className="mb-1 flex items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 font-semibold">
                <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: entry.color }} />
                {entry.name}
              </p>
              <button type="button" onClick={() => setCardId(null)} className="rounded px-1 text-slate-400 hover:text-white" title={locale === 'en' ? 'Close' : 'Закрыть'}>✕</button>
            </div>
            <p className="text-slate-400">{roleLabel}</p>
            <p className={entry.isActive ? 'mt-1 text-emerald-300' : 'mt-1 text-slate-400'}>{status}</p>
            <button
              type="button"
              onClick={() => { setCardId(null); onOpenChat(); }}
              className="mt-2 w-full rounded bg-[#1d4ed8] px-2 py-1.5 text-[10px] font-semibold text-white hover:bg-[#2563eb]"
            >
              💬 {locale === 'en' ? 'Open chat' : 'Открыть чат'}
            </button>
          </div>
        );
      })() : null}
    </div>
  );
}

/** Pixel size of one office tile, exported for tests/overlays that need to map coordinates. */
export const OFFICE_TILE_SIZE = TILE_SIZE;
