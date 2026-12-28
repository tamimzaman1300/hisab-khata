import { getDatabase } from "@netlify/database";
import { createHandler } from "../../lib/app.mjs";

let handler;
export default (req, context) => {
  handler ??= createHandler(getDatabase().pool);
  return handler(req, context);
};
export const config = { path: "/api/*" };
