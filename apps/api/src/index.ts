import { config } from "dotenv";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createApp } from "./app";
import { openDatabase } from "./db";

const root = fileURLToPath(new URL("../../../", import.meta.url));
config({ path: resolve(root, ".env") });
const db = openDatabase(resolve(root, process.env.TED_DB_PATH || "data/ted.sqlite"));
const timezone = process.env.TED_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone;
const app = createApp(db, { timezone });
app.listen(3001, "127.0.0.1", () => console.log(`TED API listening at http://127.0.0.1:3001 (${timezone})`));
