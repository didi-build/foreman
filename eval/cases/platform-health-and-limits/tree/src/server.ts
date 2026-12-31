import { createServer } from "node:http";

/** What the health paths answer. `/health/ready` also needs the database. */
export async function health(
  path: string,
  isDatabaseUp: () => Promise<boolean>,
): Promise<number | null> {
  if (path === "/health/live") return 200;
  if (path === "/health/ready") return (await isDatabaseUp()) ? 200 : 503;
  return null;
}

export const PORT = 8080;

export function startServer(isDatabaseUp: () => Promise<boolean>): void {
  createServer((request, response) => {
    void health(request.url ?? "/", isDatabaseUp).then((status) => {
      response.writeHead(status ?? 404).end();
    });
  }).listen(PORT);
}
