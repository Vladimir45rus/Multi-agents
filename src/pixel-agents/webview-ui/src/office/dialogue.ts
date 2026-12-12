/**
 * Dialogue generator.
 *
 * Hand-written lines run out after ten minutes: two pairs, four lines each, and
 * the office sounds like a loop. This module composes exchanges instead —
 * opener × person × fact × reaction — which gives tens of thousands of unique
 * conversations per topic, and remembers what it has already said so the same
 * sentence does not come back the next day.
 *
 * Grammar rules the templates follow: a person's name is always in the
 * nominative (`{name} опять переписал ...`), facts are whole predicates with
 * fixed agreement, so adding a name never breaks a case ending.
 */

import type { Locale } from './lifeLines';

export type Dialogue = { a: string; b: string; topic: string; key: string };

type TopicSpec = {
  id: string;
  label: { ru: string; en: string };
  about: 'person' | 'thing';
  openers: string[];
  facts: string[];
  things?: string[];
  reactions: string[];
};

const RU_TOPICS: TopicSpec[] = [
  {
    id: 'gossip',
    label: { ru: 'сплетни', en: 'gossip' },
    about: 'person',
    openers: [
      'Слышал, {name} {fact}?',
      'Представляешь, {name} {fact}.',
      'Мне сказали, {name} {fact}.',
      '{name}, говорят, {fact}.',
      'Только между нами: {name} {fact}.',
    ],
    facts: [
      // Present tense only: it agrees with the person, so «Лена опять переписал» не случается.
      'опять переписывает оркестратор',
      'два часа ищет баг, который сам же и написал',
      'приносит на ревью девятьсот строк',
      'постоянно роняет кофе на клавиатуру',
      'заводит третью кружку и никому не признаётся',
      'переименовывает ветку в «final-final-2»',
      'спорит с линтером до полуночи',
      'удаляет тесты, чтобы пайплайн стал зелёным',
      'пишет в коммите «мелкая правка» на сорок файлов',
      'приносит настольную игру и всех отвлекает',
      'спит на созвонах с выключенной камерой',
      'обещает всё задокументировать ещё с прошлого квартала',
      'ставит себе два монитора и смотрит в третий',
      'заказывает три шаурмы и одну ест на месте',
      'ломает кофемашину и делает вид, что так и было',
      'перекрашивает доску в свой любимый цвет',
      'пишет комментарии вместо кода',
      'уезжает в отпуск и оставляет код без присмотра',
      'каждый день говорит «сегодня заканчиваю»',
      'учит новый фреймворк и всем рассказывает',
      'прячет чужую кружку в ящик',
      'ставит будильник на шесть утра ради релиза',
      'ходит в тапочках и говорит, что это фокус',
      'переделывает всю архитектуру за ночь',
      'выигрывает спор и заставляет всех писать тесты',
      'удаляет прод и восстанавливает за три минуты',
      'клеит на ноутбук стикер «не трогать»',
      'приносит печенье, когда что-то ломает',
      'ждёт ответа на вопрос из прошлого года',
      'объясняет всем, почему его подход единственно верный',
    ],
    reactions: [
      'Да ладно!',
      'Не может быть.',
      'Тише, он за стенкой.',
      'Это же классика.',
      'И что, помогло?',
      'Ну кто бы сомневался.',
      'Я так и знал.',
      'Бедный наш ревьюер.',
      'С него станется.',
      'А я думал, это только мне кажется.',
      'Мне уже страшно спрашивать.',
      'Главное, чтобы прод не видел.',
      'Это надо в стенгазету.',
      'Только не говори шефу.',
      'А говорил, что всё под контролем.',
    ],
  },
  {
    id: 'work',
    label: { ru: 'работа', en: 'work' },
    about: 'thing',
    openers: [
      '{thing}: {fact}.',
      'Слушай, {thing} — {fact}.',
      '{thing} сегодня — {fact}.',
      'У меня {thing} {fact}.',
    ],
    things: ['пайплайн', 'деплой', 'линтер', 'тесты', 'стенд', 'прод', 'ревью', 'сборка', 'мониторинг', 'бэклог'],
    facts: [
      'опять всё красное',
      'живёт своей жизнью',
      'ничего не собирает',
      'ждёт нас и грустит',
      'показывает тридцать две ошибки в одном файле',
      'работает только на моей машине',
      'лежит с ночи, и никто не заметил',
      'перезапускается сам, и никто не понимает почему',
      'зелёный только потому, что тесты удалили',
      'падает быстрее, чем мы чиним',
    ],
    reactions: [
      'Нормально. Плохо, когда наоборот.',
      'Это не баг, это фича.',
      'Главное — не трогать.',
      'У меня так же, и я спокоен.',
      'Не говори это при шефе.',
      'Значит, чинить будем завтра.',
      'Сходи проветрись.',
      'Я бы на твоём месте перезапустил.',
      'У нас же есть план Б?',
      'План Б — это «работает же».',
    ],
  },
  {
    id: 'food',
    label: { ru: 'еда', en: 'food' },
    about: 'thing',
    openers: [
      '{thing}? Я в деле.',
      '{thing} в столовой — это отдельный жанр.',
      'Опять {thing}, как вчера.',
      'Тема дня — {thing}.',
      '{thing} на обед — и никаких дел.',
    ],
    things: ['шаурма', 'кофе', 'печенье', 'суп', 'пицца', 'сэндвич', 'роллы', 'борщ', 'круассан', 'чай'],
    facts: [
      'закончился быстрее, чем мы дошли',
      'оказался острее, чем я думал',
      'стоит как крыло от самолёта',
      'был последним, и я его съел',
      'пахнет на весь этаж',
      'остыл, пока мы ждали',
      'не тот же, что в прошлый раз',
      'и я ни о чём не жалею',
    ],
    reactions: [
      'Обед — это святое.',
      'Я в деле.',
      'После такого только код писать.',
      'Не трогай моё.',
      'Ты меня искушаешь.',
      'Я на диете. С понедельника.',
      'Давай, но потом работаем.',
      'Ещё одну кружку — и я готов.',
    ],
  },
  {
    id: 'weather',
    label: { ru: 'погода', en: 'weather' },
    about: 'thing',
    openers: [
      'За окном {fact}.',
      'Слышал прогноз? {fact}.',
      'Опять {thing}. Как вы это терпите?',
      'Я вышел утром, а там {fact}.',
    ],
    things: ['дождь', 'снег', 'ветер', 'солнце', 'туман', 'гололёд', 'жара'],
    facts: [
      'холоднее, чем вчера',
      'ветер выворачивает зонт',
      'солнце в окно прямо в монитор',
      'дождь стеной уже третий день',
      'снег выпал и удивил всех',
      'туман такой, что офис не найти',
      'жара, а кондиционер спорит только с нами',
      'гололёд, и я почти полетел',
    ],
    reactions: [
      'Зато серверы не перегреваются.',
      'Мне нравится. Я играю в другой жизни.',
      'Может, именно поэтому хочется спать.',
      'Я в куртке сижу весь день.',
      'Терпим. Как всегда.',
      'И этим людям мы платим за погоду.',
      'Скорее бы пятница.',
    ],
  },
  {
    id: 'weekend',
    label: { ru: 'выходные', en: 'weekend' },
    about: 'thing',
    openers: [
      'На выходных {thing} — это лучшее решение.',
      'Я планирую {thing} и только потом дела.',
      'Планы на выходные: {thing}. Всё.',
      'А ты как провёл? У меня {thing}.',
    ],
    things: [
      'выспаться',
      'выбраться на природу',
      'не открывать ноутбук',
      'съездить на дачу',
      'посмотреть сериал',
      'просто лежать',
      'погулять по городу',
      'почитать книгу',
      'пойти в кино',
      'наконец-то выспаться',
    ],
    facts: [
      'получилось лучше, чем ожидал',
      'сорвалось в субботу утром',
      'но я всё равно не жалуюсь',
      'и я не открыл ни одного сообщения',
      'В общем, не было выходных.',
    ],
    reactions: [
      'Мечта.',
      'Завидую по-доброму.',
      'Мне бы так.',
      'Всё равно приедет шеф с правками.',
      'Главное — телефон выключить.',
      'Поддерживаю. Полностью.',
      'В понедельник это будет самый рабочий сон.',
      'Ты счастливый человек.',
    ],
  },
  {
    id: 'vacation',
    label: { ru: 'отпуск', en: 'vacation' },
    about: 'thing',
    openers: [
      'Смотрел билеты в {thing}: дешевле, чем вчера.',
      'Хочу в {thing} на две недели без интернета.',
      '{thing} — и никакого дедлайна.',
      'Если бы не релиз, взял бы отпуск и уехал в {thing}.',
    ],
    things: ['Сочи', 'горы', 'Питер', 'Турцию', 'деревню', 'море', 'Крым', 'Тбилиси', 'Алтай'],
    facts: [
      '— и там точно нет созвонов',
      '— и там нас не найдут',
      '— и работа подождёт',
      '— обещаю ни одного коммита',
    ],
    reactions: [
      'Возьми и не думай.',
      'Отпуск — это святое.',
      'Через месяц и я так сделаю.',
      'Кто работу оставит?',
      'Я с тобой, только мысленно.',
      'Хоть один из нас отдохнёт.',
      'Главное — не брать ноутбук.',
      'Дедлайн тебя всё равно найдёт.',
    ],
  },
  {
    id: 'music',
    label: { ru: 'музыка', en: 'music' },
    about: 'thing',
    openers: [
      'Что у тебя в наушниках? У меня {thing}.',
      'Вчера весь вечер — {thing}.',
      '{thing} на повторе третий день.',
      'Без музыки этот код не пишется.',
    ],
    things: ['старый рок', 'лоу-фай', 'классика', 'джаз', 'электроника', 'подкаст', 'саундтрек', 'синти-поп', 'тишина'],
    facts: [
      'и работается лучше',
      'и никто не отвлекает',
      'и это единственный способ сосредоточиться',
      'и я даже не заметил, как стемнело',
    ],
    reactions: [
      'Дай плейлист.',
      'Мы точно из разных вселенных.',
      'Главное — не громче, чем у соседей.',
      'Я тоже так работаю.',
      'Тишина тоже музыка.',
      'Скинь мне, я как раз в поиске.',
      'Это объясняет твой код.',
    ],
  },
  {
    id: 'games',
    label: { ru: 'игры', en: 'games' },
    about: 'thing',
    openers: [
      'Вечером опять {thing}.',
      '{thing} — это лучший отдых после деплоя.',
      '{thing}? Я в деле.',
      'Тема вечера — {thing}.',
    ],
    things: ['шахматы', 'настолка', 'стратегия', 'шутер', 'танки', 'марио', 'рогалик', 'дартс'],
    facts: [
      'и я даже не устал',
      'и я проиграл три раза подряд',
      'и это было лучше любого отдыха',
      'и теперь я хочу спать',
    ],
    reactions: [
      'Ещё один вечер пропал.',
      'Я только «одну игру», ага.',
      'Покажи потом.',
      'Ты знаешь толк.',
      'После такого легче думается.',
      'Я всё равно не понимаю правила.',
      'В следующей жизни сыграем.',
    ],
  },
  {
    id: 'movies',
    label: { ru: 'сериалы', en: 'shows' },
    about: 'thing',
    openers: [
      'Досмотрел {thing}. Финал — это позор.',
      'Начал {thing}, и теперь не сплю.',
      '{thing} — единственное, что я могу после работы.',
      'Тебе нравится {thing}?',
    ],
    things: ['тот сериал про программистов', 'документалку о стартапах', 'новый сезон', 'старое аниме', 'фильм про хакеров', 'подкаст про историю'],
    facts: [
      'и там всё врали про код',
      'и теперь я не могу заснуть',
      'и это было гениально',
      'и я ещё неделю под впечатлением',
    ],
    reactions: [
      'Они там мышкой по терминалу кликают.',
      'Соболезную.',
      'Мне трейлер не зашёл.',
      'Мне как раз нечем заняться.',
      'Не спойлер!',
      'Ну, хоть кто-то отдыхает.',
      'Это же документалка, там всё правда.',
    ],
  },
  {
    id: 'transport',
    label: { ru: 'дорога', en: 'commute' },
    about: 'thing',
    openers: [
      'Утром ехал в {thing} — чуть не опоздал.',
      'В {thing} — и я не успел на созвон.',
      'Как вы выживаете в {thing}?',
      'Сегодня в {thing} было интереснее, чем на работе.',
    ],
    things: ['метро', 'автобусе', 'такси', 'самокате', 'маршрутке', 'парке'],
    facts: [
      'и там был целый цирк',
      'и я слушал чужой разговор про офис',
      'и это заняло в два раза дольше',
      'и я всё равно пришёл первым',
    ],
    reactions: [
      'Это отдельный вид спорта.',
      'Я лучше пешком.',
      'Мне домой быстрее.',
      'И главное — не смотреть в телефон.',
      'А ведь есть же удалёнка.',
      'Там всегда так.',
    ],
  },
];

const EN_TOPICS: TopicSpec[] = [
  {
    id: 'gossip',
    label: { ru: 'сплетни', en: 'gossip' },
    about: 'person',
    openers: [
      'Heard {name} {fact}?',
      'Apparently {name} {fact}.',
      '{name}, they say, {fact}.',
      'Between us: {name} {fact}.',
    ],
    facts: [
      'rewrote the orchestrator again',
      'spent two hours hunting a bug they introduced',
      'showed up to review with nine hundred lines',
      'spilled coffee right into the keyboard',
      'started a third mug and denies it',
      'renamed the branch "final-final-2"',
      'argued with the linter until midnight',
      'deleted the tests to make the pipeline green',
      'wrote "tiny fix" in a commit touching forty files',
    ],
    reactions: [
      'No way!',
      'You are joking.',
      'Quiet, he is next door.',
      'Classic.',
      'Did it help?',
      'Who would have thought.',
      'I knew it.',
      'Poor reviewer.',
      'Just do not tell the boss.',
    ],
  },
  {
    id: 'work',
    label: { ru: 'работа', en: 'work' },
    about: 'thing',
    openers: [
      '{thing} {fact} — is that normal?',
      'Today {thing} {fact}.',
      'My {thing} {fact} and I do not know what to do.',
      '{thing} {fact}. Classic.',
    ],
    things: ['pipeline', 'deploy', 'linter', 'tests', 'staging', 'prod', 'review', 'build', 'monitoring', 'backlog'],
    facts: [
      'is green only because the tests were deleted',
      'fails faster than we fix',
      'stopped building after a "tiny change"',
      'works on my machine and only there',
      'shows thirty-two errors in one file',
      'passed review in two minutes out of pity',
      'has been down since last night',
    ],
    reactions: [
      'Normal. Bad is the other way around.',
      'Not a bug, a feature.',
      'Just do not touch it.',
      'Same here, and I am calm.',
      'Do not say that near the boss.',
      'So we fix it tomorrow.',
      'Go get some air.',
    ],
  },
  {
    id: 'food',
    label: { ru: 'еда', en: 'food' },
    about: 'thing',
    openers: ['Who is up for {thing}?', '{thing} in the canteen is a genre of its own.', 'I am having {thing} again.'],
    things: ['shawarma', 'coffee', 'cookies', 'soup', 'pizza', 'a sandwich', 'sushi', 'borscht', 'a croissant'],
    facts: [
      'ran out before we got there',
      'turned out spicier than I thought',
      'costs a fortune',
      'was the last one and I took it',
    ],
    reactions: ['Lunch is sacred.', 'I am in.', 'Only code after that.', 'Do not touch mine.', 'You are tempting me.'],
  },
  {
    id: 'weather',
    label: { ru: 'погода', en: 'weather' },
    about: 'thing',
    openers: ['Outside {fact}.', 'Again {thing}. How do you cope?', 'Went out this morning and {fact}.'],
    things: ['rain', 'snow', 'wind', 'sun', 'fog', 'ice'],
    facts: [
      'colder than yesterday',
      'wind turns umbrellas inside out',
      'sun straight into the monitor',
      'rain like a wall for three days',
      'snow fell and surprised everyone',
    ],
    reactions: ['At least the servers are cool.', 'I like it.', 'People pay for this weather elsewhere.', 'Hurry up, Friday.'],
  },
  {
    id: 'weekend',
    label: { ru: 'выходные', en: 'weekend' },
    about: 'thing',
    openers: ['On the weekend, {thing} is the best decision.', 'Plans: {thing}. That is it.'],
    things: ['sleeping in', 'getting out of the city', 'not opening the laptop', 'a movie', 'just lying down', 'a walk'],
    facts: ['worked out better than expected', 'fell apart on Saturday', 'and I do not complain', 'and I answered no messages'],
    reactions: ['A dream.', 'Kind of jealous.', 'I wish.', 'The boss will message anyway.'],
  },
];

/** How many recently used exchanges to keep before allowing a repeat. */
const MEMORY_LIMIT = 20_000;

/** Short stable hash, so 20k remembered lines fit comfortably in localStorage. */
function hashKey(key: string): string {
  let hash = 2166136261;
  for (let index = 0; index < key.length; index++) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/** Compose an exchange nobody has heard yet (or the least-recently used one). */
function pickTemplate<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

export function composeDialogue(
  locale: Locale,
  names: string[],
  usedKeys: Set<string>,
  preferredTopic?: string,
): Dialogue {
  const topics = locale === 'en' ? EN_TOPICS : RU_TOPICS;
  const pool = preferredTopic ? topics.filter((topic) => topic.id === preferredTopic) : topics;
  const topicsToUse = pool.length > 0 ? pool : topics;

  let fallback: Dialogue | null = null;

  for (let attempt = 0; attempt < 24; attempt++) {
    const topic = pickTemplate(topicsToUse);
    const opener = pickTemplate(topic.openers);
    const reaction = pickTemplate(topic.reactions);

    let a: string;
    if (topic.about === 'person') {
      const name = names.length > 0 ? pickTemplate(names) : locale === 'en' ? 'someone' : 'кто-то';
      const fact = pickTemplate(topic.facts);
      a = opener.replace(/\{name\}/g, name).replace(/\{fact\}/g, fact);
    } else {
      const thing = pickTemplate(topic.things ?? ['это']);
      const fact = pickTemplate(topic.facts);
      a = opener.replace(/\{thing\}/g, thing).replace(/\{fact\}/g, fact);
    }

    const key = `${topic.id}|${opener}|${reaction}|${a}`;
    if (!usedKeys.has(hashKey(key))) return { a, b: reaction, topic: topic.id, key };
    fallback ??= { a, b: reaction, topic: topic.id, key };
  }

  // Everything is used (or we were unlucky): take the last candidate.
  if (fallback) return fallback;
  const topic = topicsToUse[0];
  return {
    a: locale === 'en' ? 'Quiet day, huh?' : 'Тихий день, да?',
    b: locale === 'en' ? 'Too quiet.' : 'Слишком тихий.',
    topic: topic.id,
    key: `${topic.id}|fallback`,
  };
}

/** In-memory + localStorage memory of used exchanges, so nothing repeats for days. */
export class DialogueMemory {
  private readonly used = new Set<string>();
  private readonly storageKey = 'pixel-office:dialogue-keys';

  constructor() {
    try {
      const raw = globalThis.localStorage?.getItem(this.storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as string[];
        for (const entry of parsed) this.used.add(entry);
      }
    } catch {
      // Storage is optional: the office still works, it just may repeat after a reload.
    }
  }

  has(key: string): boolean {
    return this.used.has(hashKey(key));
  }

  remember(key: string): void {
    this.used.add(hashKey(key));
    if (this.used.size > MEMORY_LIMIT) {
      const oldest = this.used.values().next().value;
      if (oldest !== undefined) this.used.delete(oldest);
    }
    try {
      globalThis.localStorage?.setItem(this.storageKey, JSON.stringify([...this.used]));
    } catch {
      // Quota or private mode — ignore.
    }
  }

  compose(locale: Locale, names: string[], preferredTopic?: string): Dialogue {
    const dialogue = composeDialogue(locale, names, this.used, preferredTopic);
    this.remember(dialogue.key);
    return dialogue;
  }
}
