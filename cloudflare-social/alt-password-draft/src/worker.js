import { createApp } from "./app.js";
import { createD1Store } from "./d1-store.js";

export default {
  async fetch(request, env) {
    if (!env.DB) {
      return Response.json(
        { ok: false, error: { code: "misconfigured", message: "binding D1 (DB) belum diatur" } },
        { status: 500 });
    }
    return createApp({ store: createD1Store(env.DB), env })(request);
  },
};
