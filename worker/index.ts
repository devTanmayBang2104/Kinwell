import handler from "vinext/server/fetch-handler";
import { handleApi, scheduledCare } from "../server/api.js";
export default {
  async fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext) {
    if(new URL(request.url).pathname.startsWith("/api/")) return handleApi(request,env,ctx);
    return handler.fetch(request,env,ctx);
  },
  async scheduled(_controller: ScheduledController,env: Cloudflare.Env,ctx: ExecutionContext) { ctx.waitUntil(scheduledCare(env)); }
};