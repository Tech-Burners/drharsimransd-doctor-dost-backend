// The committed openapi.json is what the Flutter and dashboard teams build against: it must match
// the routes and schemas in the code. If this fails, run `npm run openapi:export` and commit.
import { readFileSync } from 'fs';
import { resolve } from 'path';
import '../app';
import { buildOpenApiDocument } from '../shared/openapi';

describe('openapi.json', () => {
  it('is up to date with the code', () => {
    const committed = JSON.parse(readFileSync(resolve(__dirname, '../../openapi.json'), 'utf8'));
    expect(committed).toEqual(JSON.parse(JSON.stringify(buildOpenApiDocument())));
  });

  it('documents the error codes in the error envelope', () => {
    const committed = JSON.parse(readFileSync(resolve(__dirname, '../../openapi.json'), 'utf8'));
    const code = committed.components.schemas.ErrorEnvelope.properties.meta.properties.code;
    expect(code.enum).toEqual(['account_inactive', 'suspended', 'phone_not_verified', 'not_approved', 'consent_required', 'rates_not_approved',
      'already_submitted', 'deadline_passed', 'not_allowed', 'unsupported_script',
      'below_minimum', 'insufficient_balance', 'payout_details_missing', 'balance_changed', 'period_changed', 'idempotency_key_reused', 'request_in_progress',
      'verified_field_locked', 'verification_closed', 'verification_pending',
    ]);
    expect(code.description).toContain('payout_details_missing');
    expect(code.description).toContain('unsupported_script');
    expect(code.description).toContain('consent_required');
  });
});
