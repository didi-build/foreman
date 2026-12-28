// The servers Foreman runs on and what runs on each, for DigitalOcean's page in the app's Insights
// (ADR 0132, D-639). They follow infra/, which the core may not read:
// test/app-servers.test.ts keeps the two the same. Pure.

/** One thing that runs on a server. */
export interface AppServerPart {
  name: string;
  /** What it does, in a few words. */
  detail: string;
}

export interface AppServer {
  id: string;
  name: string;
  /** What it is for, in one sentence. */
  detail: string;
  /** Processor cores. */
  cpus: number;
  memoryGb: number;
  diskGb: number;
  region: string;
  usdPerMonth: number;
  runs: AppServerPart[];
}

/** DigitalOcean's `s-2vcpu-4gb` in Toronto (D-194), at the list price in docs/costs.md. */
const SIZE = { cpus: 2, memoryGb: 4, diskGb: 80, region: "Toronto", usdPerMonth: 24 };

/** The disk of Windmill's database (D-642), a month, beside the servers. */
export const WINDMILL_DISK_USD = 1;

export const APP_SERVERS: readonly AppServer[] = [
  {
    id: "platform",
    name: "Platform server",
    detail: "Always on. It runs Foreman's own services.",
    ...SIZE,
    runs: [
      { name: "app-server", detail: "this app's data and the chat" },
      { name: "chat-proxy", detail: "the chat's way to its model" },
      { name: "google-proxy", detail: "the sign-in's way to Google" },
      { name: "state-api", detail: "what the agents may read and record" },
      { name: "github-receiver", detail: "news from GitHub" },
      { name: "windmill-proxy", detail: "the services' way to Windmill" },
      { name: "run-watcher", detail: "notices when an agent run ends" },
      { name: "cloudflared", detail: "the way in from the internet" },
    ],
  },
  {
    id: "agents",
    name: "Agents server",
    detail: "Works only while a run is going, and is paid for all month.",
    ...SIZE,
    runs: [
      { name: "Agent runs", detail: "Developer, Quality, Designer and the others" },
      { name: "Weekly model test", detail: "the same cases for every model" },
      { name: "Code summaries", detail: "the map of a project's code for the agents" },
    ],
  },
  {
    id: "windmill",
    name: "Windmill server",
    detail: "Runs Foreman's flows, once they have moved here from Windmill Cloud.",
    ...SIZE,
    runs: [
      { name: "postgres", detail: "Windmill's records, on a disk of their own" },
      { name: "server", detail: "Windmill's pages and schedules" },
      { name: "worker", detail: "three of them, each runs one flow at a time" },
    ],
  },
];
