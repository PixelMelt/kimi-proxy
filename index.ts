import { startServer } from "./src/proxy";

startServer().catch((e: any) => {
  console.error("Failed to start:", e.message);
  process.exit(1);
});
