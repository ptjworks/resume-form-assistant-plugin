import { createHandler } from "../_shared/handlers.ts";
import { moderationBrowser } from "../_shared/moderation.ts";

Deno.serve(moderationBrowser(createHandler("moderation"), Deno.env.get));
