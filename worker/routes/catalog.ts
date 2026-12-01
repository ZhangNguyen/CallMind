import { Hono } from "hono";
import type { Env } from "../env";

export const catalog = new Hono<{ Bindings: Env }>();
