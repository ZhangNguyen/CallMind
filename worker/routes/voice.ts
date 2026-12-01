// Routes are declared as `/voice/...` and `/calls/...` (mounted at `/api`).
import { Hono } from "hono";
import type { Env } from "../env";

export const voice = new Hono<{ Bindings: Env }>();
