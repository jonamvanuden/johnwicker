import { getDb } from "../src/lib/db";
import { ensureBuiltinStyles } from "../src/lib/repo/styles";

getDb();
ensureBuiltinStyles();
console.log("Database migrated and built-in styles seeded.");
