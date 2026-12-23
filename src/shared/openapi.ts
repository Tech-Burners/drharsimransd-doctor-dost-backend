// Central OpenAPI registry.
//
// CONVENTION (fixed now, not at Phase 10): every route registers its zod schemas here as
// it is written, via registerRoute(). Two Flutter apps and a dashboard are built against
// this API, so the spec is not optional documentation.
//
//   registerRoute({
//     method: 'post',
//     path: '/wallet/orders',
//     summary: 'Create a top-up order',
//     tags: ['wallet'],
//     request: { body: { content: { 'application/json': { schema: createOrderBody } } } },
//     responses: { 201: { description: 'Order created' } },
//   });
import { extendZodWithOpenApi, OpenAPIRegistry, OpenApiGeneratorV3, RouteConfig } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { ERROR_CODES } from '../app/error/errorCodes';

extendZodWithOpenApi(z);

export const registry = new OpenAPIRegistry();

registry.registerComponent('securitySchemes', 'bearerAuth', {
  type: 'http',
  scheme: 'bearer',
  bearerFormat: 'JWT',
});

// ---- Response envelope ------------------------------------------------------------
// Every response is { success, message, data, meta } (utils/sendResponse.ts) and every
// error is the same envelope with data: null and meta.errorSources (globalErrorhandler.ts).

export const PageMetaSchema = registry.register(
  'PageMeta',
  z
    .object({
      page: z.number().int(),
      limit: z.number().int(),
      total: z.number().int(),
      totalPage: z.number().int(),
    })
    .passthrough()
    .openapi({ description: 'Pagination. Some lists add more keys (e.g. totals).' }),
);

export const ErrorEnvelopeSchema = registry.register(
  'ErrorEnvelope',
  z.object({
    success: z.literal(false),
    message: z.string(),
    data: z.null(),
    meta: z.object({
      requestId: z.string().optional(),
      code: z.enum(ERROR_CODES).optional().openapi({
        description:
          'Stable machine-readable reason, for the apps to branch on (never the message). Present only on errors that carry one. ' +
          'Doctor online eligibility (PUT /doctor/availability): account_inactive, suspended, phone_not_verified, not_approved, consent_required, rates_not_approved. ' +
          'Recording consent missing or stale (POST /calls, PUT /doctor/availability): consent_required. ' +
          'Prescription submit (POST /calls/{id}/prescription): 409 already_submitted, deadline_passed or not_allowed; 422 unsupported_script (text the PDF cannot print, English only). ' +
          'Names (POST /auth/register, PATCH /users/complete-patient-profile, /users/complete-doctor-profile, /users/update-my-profile): 422 unsupported_script, path name. ' +
          'Withdrawal request (POST /doctor/withdrawals): 400 below_minimum or insufficient_balance, 422 payout_details_missing, 409 balance_changed (retry). ' +
          'Idempotency-Key (every money POST): 409 idempotency_key_reused or request_in_progress. ' +
          'Doctor verified identity (PATCH /users/update-my-profile, /users/complete-doctor-profile, PUT /doctor/profile): 409 verified_field_locked, one errorSources entry per locked field.',
      }),
      errorSources: z.array(z.object({ path: z.union([z.string(), z.number()]), message: z.string() })),
    }),
  }),
);

const GenericEnvelopeSchema = registry.register(
  'Envelope',
  z.object({
    success: z.literal(true),
    message: z.string(),
    data: z.any().openapi({ description: 'See the operation summary / description' }),
    meta: z.record(z.unknown()).nullable(),
  }),
);

/** The success envelope around a typed data schema. */
export const envelope = (data: z.ZodTypeAny, meta: z.ZodTypeAny = z.null()) =>
  z.object({ success: z.literal(true), message: z.string(), data, meta });

/** A typed success response: { description, content: envelope(data) }. */
export const ok = (description: string, data: z.ZodTypeAny, meta?: z.ZodTypeAny) => ({
  description,
  content: { 'application/json': { schema: envelope(data, meta) } },
});

/** A typed paginated success response: data is an array of item, meta is PageMeta. */
export const okPage = (description: string, item: z.ZodTypeAny) => ok(description, z.array(item), PageMetaSchema);

type Responses = RouteConfig['responses'];

/**
 * A response without content gets the envelope: the generic success envelope for 2xx,
 * the error envelope otherwise. Routes that describe their data pass content via ok().
 */
const withEnvelopes = (responses: Responses): Responses => {
  const out: Responses = {};
  for (const [code, res] of Object.entries(responses)) {
    const r = res as { description: string; content?: unknown };
    if (r && typeof r === 'object' && 'description' in r && !r.content) {
      const schema = /^2/.test(code) ? GenericEnvelopeSchema : ErrorEnvelopeSchema;
      out[code] = { ...r, content: { 'application/json': { schema } } };
    } else {
      out[code] = res;
    }
  }
  return out;
};

export const registerRoute = (route: RouteConfig): void => {
  registry.registerPath({ ...route, responses: withEnvelopes(route.responses) });
};

export const buildOpenApiDocument = () =>
  new OpenApiGeneratorV3(registry.definitions).generateDocument({
    openapi: '3.0.3',
    info: {
      title: 'DoctorDost API',
      version: '1.0.0',
      description: 'Telemedicine voice-calling platform. All routes are under /api/v1.',
    },
    servers: [{ url: '/api/v1' }],
  });
