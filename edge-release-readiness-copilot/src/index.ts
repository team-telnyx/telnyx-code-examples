// The function's entry point, shipped with `telnyx-edge`.
// The runtime imports the actor class from here by name; every HTTP request
// goes through the router.

import { ReleaseCopilot } from "./agent.ts";
import { route } from "./router.ts";

export { ReleaseCopilot };

export default {
  async fetch(req: Request): Promise<Response> {
    return route(req);
  },
};
