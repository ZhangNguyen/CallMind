import { Hono } from "hono";
import type { Env } from "../env";

export const orders = new Hono<{ Bindings: Env }>();
