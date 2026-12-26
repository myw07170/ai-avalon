import { createServer } from "vite";
import { pathToFileURL } from "node:url";
import { createApi, defaults, type ApiOptions } from "./api";

export async function start(options: ApiOptions = defaults(process.cwd())) {
  const api = createApi(options);
  const server = await createServer({
    server: { host: "127.0.0.1", port: options.port, strictPort: true, cors: false },
    plugins: [{
      name: "avalon-local-api",
      configureServer(vite) {
        vite.middlewares.use("/api", api);
      },
    }],
  });
  await server.listen();
  server.printUrls();
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await start();
}
