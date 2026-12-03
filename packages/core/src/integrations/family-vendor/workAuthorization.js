import { z } from "zod";
import { federationActorContextV1Schema } from "./federation.js";
import { resourceRefSchema } from "./integrations.js";
export const workAuthorizationVerifyRequestSchema = z.object({
    protocolVersion: z.literal(1),
    authorizationRef: z.string().regex(/^work-authorization:[a-f0-9]{64}$/),
    operation: z.enum(["create", "revoke", "review", "read_who"]),
    payloadHash: z.string().regex(/^[a-f0-9]{64}$/)
}).strict();
export const workAuthorizationVerificationSchema = z.object({
    protocolVersion: z.literal(1),
    actor: federationActorContextV1Schema,
    sourceWork: resourceRefSchema.refine((v) => v.system === "family-ai" && v.kind === "work"),
    sourceSequence: z.number().int().nonnegative()
}).strict();
/** Canonical wire JSON; arrays retain their semantic selection order. */
export function canonicalIntegrationJson(value) {
    function canonical(item) {
        if (Array.isArray(item))
            return item.map(canonical);
        if (item !== null && typeof item === "object") {
            return Object.fromEntries(Object.keys(item).sort().map((key) => [key, canonical(item[key])]));
        }
        return item;
    }
    return JSON.stringify(canonical(value));
}
