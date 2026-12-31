// What a run of the weekly model test finds where a real run finds Foreman's records and the
// documentation sites (ADR 0117, ADR 0141): no records and no page, so no case depends on what a
// project or a live site holds that week. A run on the Messages API loop is given the answers
// directly. A building run's coding runtime starts a server of its own that asks over HTTP, so it
// gets the same answers from a small server on this machine.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export const NO_RECORDS_NOTICE = "No records yet.";
/** The one page of every site. */
export const STAND_IN_PAGE = "This page is not available in the weekly model test.";

export const noRecords: typeof fetch = async (url) =>
  String(url).endsWith("/history")
    ? Response.json({ error: "not found" }, { status: 404 })
    : Response.json({ notice: NO_RECORDS_NOTICE, data: [], truncated: false });

export const noPages: typeof fetch = async () =>
  new Response(STAND_IN_PAGE, {
    status: 200,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });

export interface StandInServer {
  stateApiUrl: string;
  lookupUrl: string;
  close(): Promise<void>;
}

const listening = (server: Server): Promise<void> =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

/** Starts the server. It is reachable from this machine only. */
export async function startStandIns(): Promise<StandInServer> {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://stand-in").pathname;
    void (path.startsWith("/lookup") ? noPages : noRecords)(path).then(
      async (answer) => {
        response.writeHead(answer.status, Object.fromEntries(answer.headers));
        response.end(await answer.text());
      },
    );
  });
  await listening(server);
  const { port } = server.address() as AddressInfo;
  const address = `http://127.0.0.1:${port}`;
  return {
    stateApiUrl: `${address}/state-api`,
    lookupUrl: `${address}/lookup`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
