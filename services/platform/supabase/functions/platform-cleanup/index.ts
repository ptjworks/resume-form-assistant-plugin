import { createCleanupHandler } from "../_shared/cleanup.ts";

Deno.serve(createCleanupHandler());
