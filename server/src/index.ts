import { config } from "./config.js";
import { openDb, setDb } from "./db/index.js";
import { seedCatalog } from "./db/seed.js";
import { createApp } from "./http/app.js";
import { startSimulator } from "./services/orders.js";

const database = await openDb();
setDb(database);
const counts = await seedCatalog(database);
console.log(`[db] ${database.kind} ready, ${counts.restaurants} restaurants / ${counts.dishes} dishes`);

startSimulator();

const app = createApp();
const server = app.listen(config.port, () => {
  console.log(`[http] Twiggy listening on ${config.publicUrl} (MCP at ${config.publicUrl}/mcp)`);
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    server.close();
    database.close().finally(() => process.exit(0));
  });
}
