import { createServer } from "./server.ts";
if (!process.env.KIT_DATABASE_URL && !process.env.PGDATABASE) {
  console.error(
    "Cần cấu hình KIT_DATABASE_URL hoặc PGDATABASE và các biến PG* bên ngoài repository.",
  );
  process.exit(1);
}
try {
  const { app } = await createServer({
    database: process.env.KIT_DATABASE_URL,
  });
  try {
    await app.listen({
      host: process.env.KIT_HOST ?? "0.0.0.0",
      port: Number(process.env.KIT_PORT ?? 8080),
    });
  } catch (error) {
    await app.close();
    throw error;
  }
  console.log(
    "Kit Console: mở http://localhost:8080 trên laptop. Kit dùng IP LAN của laptop.",
  );
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      void app.close();
    });
} catch {
  // Never log a connection URL/password or raw driver diagnostics.
  console.error(
    "Không khởi động được Kit Console. Kiểm tra PostgreSQL, migration, quyền và server đang chạy.",
  );
  process.exitCode = 1;
}
