// The one Windmill flow that the app's service starts (ADR 0129, D-598): after Didi's tap on "Build
// it", or an answer to a request (ADR 0131), is stored. The token can start nothing else, and the
// call goes through the shared Windmill proxy (./client.ts). Without a token every start is refused,
// and the reconcile pass takes what waits.
import {
  NotBuiltError,
  windmillScripts,
  type WindmillClientOptions,
  type WindmillTarget,
} from "./client.ts";

export const APP_WINDMILL_TOKEN_PATH = "platform/app-server/windmill-token";
export const BUILD_FROM_CHAT_FLOW_PATH = "f/foreman/build_from_chat";

/** `seams` is for tests only. */
export function windmillBuildStart(
  token: string | null,
  target: WindmillTarget,
  seams: Pick<WindmillClientOptions, "ca" | "timeoutMs"> = {},
): () => Promise<void> {
  if (token === null)
    return async () => {
      throw new NotBuiltError(
        "Starting a build needs the app service's Windmill token (D-598)",
      );
    };
  const scripts = windmillScripts({ target, token, ...seams });
  return () => scripts.start(BUILD_FROM_CHAT_FLOW_PATH, {});
}
