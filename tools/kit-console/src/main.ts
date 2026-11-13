import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { createServer } from "./server.ts";
const directory = resolve(import.meta.dirname, "../../../.local/kit-console");
mkdirSync(directory, { recursive: true, mode: 0o700 });
const { app } = await createServer({
  database: resolve(directory, "console.sqlite"),
});
await app.listen({
  host: process.env.KIT_HOST ?? "0.0.0.0",
  port: Number(process.env.KIT_PORT ?? 8080),
});
console.log(
  "Kit Console: mở http://localhost:8080 trên laptop. Kit dùng IP LAN của laptop.",
);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    void app.close();
  });
