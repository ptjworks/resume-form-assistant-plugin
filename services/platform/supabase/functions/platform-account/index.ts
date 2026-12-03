import { createAccountHandler } from "../_shared/account.ts";

Deno.serve(createAccountHandler("account"));
