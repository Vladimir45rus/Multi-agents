const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const file = path.join(process.env.APPDATA, "multi-agent-code-studio", "dev.db");
const db = new DatabaseSync(file, { readOnly: true });

console.log("АГЕНТЫ:");
for (const row of db.prepare("select id, name, role, provider, model, is_active, length(api_key) as keylen from agents order by id").all()) {
  console.log(` ${row.id} ${row.name} [${row.role}] provider=${row.provider} model=${row.model} active=${row.is_active} ownKey=${row.keylen > 0}`);
}

const settings = db.prepare("select api_keys, main_coder_agent_id, team_mode from workspace_settings limit 1").get();
let keys = {};
try { keys = JSON.parse(settings.api_keys || "{}"); } catch { /* ignore */ }
console.log("\nКЛЮЧИ В НАСТРОЙКАХ:", Object.keys(keys).map((k) => `${k}(${keys[k] ? "есть" : "пусто"})`).join(", "));
console.log("Главный агент id:", settings.main_coder_agent_id, "teamMode:", settings.team_mode);

console.log("\nПОСЛЕДНИЕ ОШИБКИ (system_events):");
for (const row of db.prepare("select level, source, substr(message,1,220) as msg, created_at from system_events order by id desc limit 15").all()) {
  const time = new Date(Number(row.created_at)).toLocaleString("ru-RU");
  console.log(` [${time}] ${row.level} ${row.source}: ${row.msg}`);
}

console.log("\nПОСЛЕДНИЕ СООБЩЕНИЯ ЧАТА:");
for (const row of db.prepare("select sender_type, agent_name, substr(content,1,90) as c, created_at from chat_messages order by id desc limit 8").all()) {
  console.log(` [${new Date(Number(row.created_at)).toLocaleTimeString("ru-RU")}] ${row.sender_type}/${row.agent_name}: ${String(row.c).replace(/\s+/g, " ")}`);
}
db.close();
