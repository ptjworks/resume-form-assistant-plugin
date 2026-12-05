import { createHandler } from "../_shared/handlers.ts";

Deno.serve(createHandler("interactions"));
