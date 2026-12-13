const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(path.join(process.env.APPDATA, "multi-agent-code-studio", "dev.db"), { readOnly: true });

console.log("ОШИБКИ/WARNING за последние 3 часа:");
const since = Date.now() - 3 * 60 * 60 * 1000;
for (const row of db.prepare("select level, source, substr(message,1,300) msg, created_at from system_events where created_at > ? and level in ('error','warning') order by id desc limit 25").all(since)) {
  console.log(` [${new Date(Number(row.created_at)).toLocaleTimeString("ru-RU")}] ${row.level} ${row.source}: ${row.msg.replace(/\s+/g, " ")}`);
}

console.log("\nСОБЫТИЯ ПРО НАБЛЮДАТЕЛЯ/РЕВЬЕРА/GOOGLE/GEMINI:");
for (const row of db.prepare("select level, source, substr(message,1,250) msg, created_at from system_events where (message like '%Наблюдател%' or message like '%Ревьюер%' or message like '%google%' or message like '%gemini%' or message like '%openrouter%') order by id desc limit 15").all()) {
  console.log(` [${new Date(Number(row.created_at)).toLocaleTimeString("ru-RU")}] ${row.level} ${row.source}: ${row.msg.replace(/\s+/g, " ")}`);
}

console.log("\nAGENT_EVENTS (если есть):");
try {
  for (const row of db.prepare("select * from agent_events order by id desc limit 10").all()) {
    console.log(JSON.stringify(row).slice(0, 300));
  }
} catch (error) {
  console.log("нет таблицы/ошибка:", error.message);
}

console.log("\nДУБЛИ ПОСЛЕДНЕГО ЗАПРОСА:");
for (const row of db.prepare("select id, chat_channel, sender_type, agent_name, created_at from chat_messages order by id desc limit 8").all()) {
  console.log(` #${row.id} [${new Date(Number(row.created_at)).toLocaleTimeString("ru-RU")}] ${row.chat_channel} ${row.sender_type}/${row.agent_name}`);
}
db.close();
