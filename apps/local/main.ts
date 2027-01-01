import { LocalBackend } from "./backend.ts";
import { startServer } from "./server.ts";

const port = Number(process.env.PORT ?? 8100);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be 1–65535");
const backend = new LocalBackend();
try {
  const server = await startServer(port, backend);
  console.log(`Redline (TypeScript) http://127.0.0.1:${port}/`);
  const stop = () => {
    backend.dispose();
    server.close();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
} catch (err) {
  if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") throw err;
  console.error(`Port ${port} is in use. Set PORT to another port or stop the other server first.`);
  process.exitCode = 1;
}
