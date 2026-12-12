/**
 * What the office talks about.
 *
 * Lines are authored per locale and kept out of the behaviour code so the
 * small-talk can be extended without touching the scheduler. Every exchange is
 * a pair (A asks, B answers); solo lines play when a character is alone at the
 * coffee machine or staring at the whiteboard.
 *
 * `{gossip}` is replaced with the name of a third agent, which is what makes
 * the office sound like an office.
 */

export type Locale = 'ru' | 'en';

export type Exchange = { a: string; b: string };

export type Topic = {
  id: string;
  label: string;
  exchanges: Exchange[];
};

const RU_TOPICS: Topic[] = [
  {
    id: 'football',
    label: 'Футбол',
    exchanges: [
      { a: 'Вчера смотрел дерби — судья просто убил игру.', b: 'Да ладно, там офсайд был чистейший, я пересматривал.' },
      { a: 'Ставлю на «Спартак» в воскресенье.', b: 'Смело. Я бы на твоём месте не трогал эту лотерею.' },
      { a: 'Вратарь сегодня тащил всё, что летело.', b: 'Повезло. Наш прошлый сезон я до сих пор вспоминаю с дрожью.' },
    ],
  },
  {
    id: 'coffee',
    label: 'Кофе',
    exchanges: [
      { a: 'Кто последний варил? Машина опять пустая.', b: 'Я. И, кажется, забыл закрыть зерно…' },
      { a: 'Три эспрессо до обеда — это норма?', b: 'Норма. Плохо, когда после обеда уже не считается.' },
      { a: 'Кто-то опять поставил капсулу не той стороной.', b: 'Это не я. Я вообще за воронку, но тут её нет.' },
    ],
  },
  {
    id: 'weather',
    label: 'Погода',
    exchanges: [
      { a: 'За окном опять минус, а я без шапки.', b: 'Зато серверы не перегреваются. Ищи плюсы.' },
      { a: 'Дождь третий день. Как будто город решил стать мокрым.', b: 'Уютно же. Чай, код, тишина.' },
    ],
  },
  {
    id: 'weekend',
    label: 'Выходные',
    exchanges: [
      { a: 'На выходных выбрались на природу — телефон весь день молчал.', b: 'Мечта. У меня он даже в бане звонил.' },
      { a: 'В субботу просто спал до полудня и это было лучшее решение года.', b: 'Никто не спорит. Сон — недооценённый инструмент.' },
    ],
  },
  {
    id: 'gossip',
    label: 'Сплетни',
    exchanges: [
      { a: 'Слышал, {gossip} опять переписывает весь оркестратор?', b: 'Тише! Он за стенкой. Хотя да, переписывает, третий раз.' },
      { a: '{gossip} сегодня два часа искал баг, который сам же и внёс.', b: 'Не говори. Он потом в коммит-месседж написал «мелкая правка».' },
      { a: 'Поговаривают, {gossip} уже третью кружку на столе завёл. Три!', b: 'Это не кружки, это стратегический запас. Не трогай.' },
    ],
  },
  {
    id: 'work',
    label: 'Работа',
    exchanges: [
      { a: 'Пайплайн зелёный, но я ему не верю.', b: 'Правильно. Он зелёный только потому, что тесты удалили.' },
      { a: 'Проверка раунда после переделки на параллель — звучит как угроза.', b: 'Это и есть угроза. Просто вежливая.' },
      { a: 'У меня в одном месте четыре раза одинаковый if.', b: 'Оставь. Через месяц ты будешь благодарен себе за ясность.' },
    ],
  },
  {
    id: 'food',
    label: 'Еда',
    exchanges: [
      { a: 'Обед — это святое. Кто за шаурмой?', b: 'Я в прошлый раз после неё двумя руками код писал. Одной не получалось.' },
      { a: 'В холодильнике кто-то оставил контейнер с прошлой недели.', b: 'Не трогай. Это эксперимент. Уже почти получилось.' },
    ],
  },
  {
    id: 'vacation',
    label: 'Отпуск',
    exchanges: [
      { a: 'Увидел билеты в Сочи за одиннадцать тысяч. Думаю.', b: 'Думай быстрее, через час будет двадцать две.' },
      { a: 'Куда бы уехать на две недели без интернета…', b: 'В горы. Там связь заканчивается так же, как задачи.' },
    ],
  },
];

const EN_TOPICS: Topic[] = [
  {
    id: 'football',
    label: 'Football',
    exchanges: [
      { a: 'Watched the derby yesterday — the ref killed the game.', b: 'Come on, that was a clean offside. I rewatched it twice.' },
      { a: 'I am betting on the home side on Sunday.', b: 'Brave. I would not touch that lottery with your money.' },
    ],
  },
  {
    id: 'coffee',
    label: 'Coffee',
    exchanges: [
      { a: 'Who brewed last? The machine is empty again.', b: 'Me. And I may have forgotten to close the beans…' },
      { a: 'Three espressos before noon — is that normal?', b: 'Normal. Scary is when the count restarts after lunch.' },
    ],
  },
  {
    id: 'weather',
    label: 'Weather',
    exchanges: [
      { a: 'Minus outside and I forgot a hat.', b: 'At least the servers are not overheating.' },
    ],
  },
  {
    id: 'weekend',
    label: 'Weekend',
    exchanges: [
      { a: 'Got out of the city — the phone was silent all day.', b: 'Dream. Mine rang even in the sauna.' },
    ],
  },
  {
    id: 'gossip',
    label: 'Gossip',
    exchanges: [
      { a: 'Heard {gossip} is rewriting the orchestrator again?', b: 'Quiet! He is next door. Though yes, third time.' },
    ],
  },
  {
    id: 'work',
    label: 'Work',
    exchanges: [
      { a: 'The pipeline is green but I do not trust it.', b: 'Correct. It is green because the tests were deleted.' },
    ],
  },
  {
    id: 'food',
    label: 'Food',
    exchanges: [
      { a: 'Lunch is sacred. Who is up for shawarma?', b: 'Last time I typed with both hands. One was not enough.' },
    ],
  },
  {
    id: 'vacation',
    label: 'Vacation',
    exchanges: [
      { a: 'Saw tickets to the coast for cheap. Thinking about it.', b: 'Think faster, in an hour they are double.' },
    ],
  },
];

const RU_SOLO: Record<'coffee' | 'whiteboard' | 'wander', string[]> = {
  coffee: [
    'Кофе. Наконец-то.',
    'Эспрессо — лучший код-ревьюер.',
    'Ещё одну чашку, и я готов к рефакторингу.',
    'Главное — не заснуть в кружку.',
  ],
  whiteboard: [
    'Так… если перевернуть стрелочку — всё сходится.',
    'Надо пересмотреть архитектуру. Опять.',
    'Кто-то стёр мою схему и нарисовал кота.',
  ],
  wander: [
    'Куда я шёл?',
    'Надо проветрить голову.',
    'Разомнусь немного.',
  ],
};

const EN_SOLO: Record<'coffee' | 'whiteboard' | 'wander', string[]> = {
  coffee: ['Coffee. Finally.', 'Espresso is the best reviewer.', 'One more cup and I am ready to refactor.'],
  whiteboard: ['Hm. Flip the arrow and it all adds up.', 'We should revisit the architecture. Again.'],
  wander: ['Where was I going?', 'Need some air.'],
};

export function topicsFor(locale: Locale): Topic[] {
  return locale === 'en' ? EN_TOPICS : RU_TOPICS;
}

const RU_ROLE_LINES = {
  cleaner: [
    'Опять натоптали…',
    'Кто так кружки ставит? Никто не думает.',
    'Тридцать лет мету, а тряпка всё та же.',
    'Тут пятно. Откуда? Не спрашивай, просто мой.',
    'Я не жалуюсь, я информирую.',
    'Хоть бы раз прошли мимо мусорки.',
  ],
  boss: [
    'Так, работаем! Я пошёл к себе.',
    'Кто не работает — тот идёт на ревью.',
    'Мне нужен отчёт. Вчера.',
    'В офисе не ночуем. Но сегодня можно.',
    'Кофе в рабочее время — по регламенту, читали?',
    'Хорошо сидим. Плохо работаем.',
  ],
  smoke: [
    'Анекдот: программист ставит жизнь на паузу и идёт обедать…',
    '— Как дела? — Работаю. — А если серьёзно? — Работаю.',
    'Курить вредно, но перерывы полезны. Я выбрал компромисс.',
    'Слышал, у нас новый дедлайн. Вчера.',
    'Тут не курит только тот, кто в отпуске.',
    'Начальник говорит: перекуры по регламенту. Регламент — пять минут, перекур — двадцать.',
    '— Ты чего такой задумчивый? — Думаю, как объяснить, что я думаю.',
  ],
};

const EN_ROLE_LINES = {
  cleaner: [
    'Footprints again…',
    'Who leaves cups like this? Nobody thinks.',
    'Thirty years of sweeping and the same rag.',
    'A stain. Where from? Do not ask, just mop.',
    'I am not complaining, I am reporting.',
  ],
  boss: [
    'Right, back to work! I am in my office.',
    'Whoever is not working goes to review.',
    'I need the report. Yesterday.',
    'We do not sleep at the office. Today we might.',
    'Coffee during work hours is in the policy. Read it.',
  ],
  smoke: [
    'A joke: a programmer pauses life and goes to lunch…',
    'Smoking is bad, but breaks are good. I chose a compromise.',
    'Heard we have a new deadline. Yesterday.',
    'Only the one on vacation does not smoke here.',
  ],
};

export function roleLines(locale: Locale): typeof RU_ROLE_LINES {
  return locale === 'en' ? EN_ROLE_LINES : RU_ROLE_LINES;
}

export function soloLines(locale: Locale): Record<'coffee' | 'whiteboard' | 'wander', string[]> {
  return locale === 'en' ? EN_SOLO : RU_SOLO;
}

/** Fill `{gossip}` with a colleague's name (never the speaker's own). */
export function fillGossip(line: string, names: string[], exclude: string): string {
  if (!line.includes('{gossip}')) return line;
  const candidates = names.filter((name) => name !== exclude);
  const name = candidates.length > 0 ? candidates[Math.floor(Math.random() * candidates.length)] : 'коллега';
  return line.replace(/\{gossip\}/g, name);
}
