export { z } from "zod";
import { z } from "zod";

/**
 * Convert a Zod schema into a JSON Schema object suitable for tool `parameters`.
 * Zod v4 ships `toJSONSchema`; we unwrap the root `$schema` key because OpenAI's
 * tool schema expects a bare object schema.
 */
export function toJSONSchema(schema: z.ZodType): Record<string, unknown> {
  const out = z.toJSONSchema(schema, { target: "draft-7" }) as Record<
    string,
    unknown
  >;
  delete out["$schema"];
  return out;
}
