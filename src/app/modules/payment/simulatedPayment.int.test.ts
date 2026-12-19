// PAYMENT_PROVIDER=simulated (development only): fake orders, finished through the same crediting
// code as a verified Razorpay webhook. Real replica set, nothing about the money path is mocked.
import request from 'supertest';
import app from '../../../app';
import config, { parsePaymentProvider } from '../../config';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, makeDoctor, makePatient, removeDoubles } from '../../../test/helpers/callFixtures';
import { setPaymentGateway, SimulatedGateway, SIMULATED_ORDER_PREFIX } from '../../../shared/razorpay';
import { PaymentOrder } from './paymentOrder.model';
import { WalletLedger } from '../wallet/walletLedger.model';
import { Wallet } from '../wallet/wallet.model';

describe('simulated payments (development)', () => {
  useTestDb();
  const original = config.payments.provider;
  beforeEach(() => {
    installDoubles();
    config.payments.provider = 'simulated';
    setPaymentGateway(null); // re-chosen from the provider on first use
  });
  afterEach(() => {
    config.payments.provider = original;
    setPaymentGateway(null);
  });
  afterAll(removeDoubles);

  const createOrder = (auth: Record<string, string>, amountRupees = 100) =>
    request(app).post('/api/v1/wallet/orders').set(auth).set('Idempotency-Key', `k-${Math.random()}`).send({ amountRupees });
  const simulate = (auth: Record<string, string>, orderId: string, body: object) =>
    request(app).post(`/api/v1/dev/payments/${orderId}/simulate`).set(auth).send(body);

  it('a simulated order, credited once through the webhook crediting path; a repeat is a duplicate', async () => {
    const p = await makePatient(0);
    const before = await WalletLedger.countDocuments({ userId: p.user._id });
    const order = await createOrder(p.auth, 250);
    expect(order.status).toBe(201);
    expect(order.body.data).toMatchObject({ provider: 'simulated', razorpayKeyId: null, amountPaise: 25000, currency: 'INR' });
    expect(order.body.data.razorpayOrderId.startsWith(SIMULATED_ORDER_PREFIX)).toBe(true);
    const id = order.body.data.paymentOrderId;
    expect((await PaymentOrder.findById(id).lean())!.provider).toBe('simulated');

    // Four at once: exactly one credit (the same transaction and idempotency key as a real webhook).
    const results = await Promise.all(Array.from({ length: 4 }, () => simulate(p.auth, id, { outcome: 'success' })));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(results.map((r) => r.body.data.outcome).sort()).toEqual(['credited', 'duplicate', 'duplicate', 'duplicate']);

    const credits = await WalletLedger.find({ userId: p.user._id, type: 'topup' }).lean();
    expect(credits).toHaveLength(1);
    expect(credits[0]).toMatchObject({ amountPaise: 25000, direction: 'credit', idempotencyKey: `razorpay:payment:pay_sim_${id}` });
    expect(await WalletLedger.countDocuments({ userId: p.user._id })).toBe(before + 1);
    const o = (await PaymentOrder.findById(id).lean())!;
    expect(o).toMatchObject({ status: 'paid', razorpayPaymentId: `pay_sim_${id}`, signatureVerified: true });
    expect(String(o.ledgerEntryId)).toBe(String(credits[0]._id));
    const wallet = (await Wallet.findOne({ userId: p.user._id }).lean())!;
    expect(results.find((r) => r.body.data.outcome === 'credited')!.body.data.walletBalancePaise).toBe(wallet.balancePaise);

    const again = await simulate(p.auth, id, { outcome: 'success' });
    expect(again.body.data).toMatchObject({ outcome: 'duplicate', status: 'paid' });
    expect(await WalletLedger.countDocuments({ userId: p.user._id, type: 'topup' })).toBe(1);
  });

  it('failed: the order is marked failed and no money moves; a later success still credits', async () => {
    const p = await makePatient(0);
    const id = (await createOrder(p.auth)).body.data.paymentOrderId;
    const failed = await simulate(p.auth, id, { outcome: 'failed' });
    expect(failed.body.data).toMatchObject({ outcome: 'marked_failed', status: 'failed', razorpayPaymentId: null });
    expect(await WalletLedger.countDocuments({ userId: p.user._id, type: 'topup' })).toBe(0);
    expect((await simulate(p.auth, id, { outcome: 'failed' })).body.data.outcome).toBe('ignored'); // already failed

    const ok = await simulate(p.auth, id, { outcome: 'success' });
    expect(ok.body.data).toMatchObject({ outcome: 'credited', status: 'paid' });
    expect(await WalletLedger.countDocuments({ userId: p.user._id, type: 'topup' })).toBe(1);
  });

  it('only the order owner, a patient, no amount; 409 for a Razorpay order; 404 with the razorpay provider', async () => {
    const owner = await makePatient(0);
    const other = await makePatient(0);
    const doc = await makeDoctor({ online: false });
    const id = (await createOrder(owner.auth)).body.data.paymentOrderId;

    expect((await simulate(other.auth, id, { outcome: 'success' })).status).toBe(404);
    expect((await simulate(doc.auth, id, { outcome: 'success' })).status).toBe(403);
    expect((await request(app).post(`/api/v1/dev/payments/${id}/simulate`).send({ outcome: 'success' })).status).toBe(401);
    expect((await simulate(owner.auth, id, { outcome: 'success', amountPaise: 1 })).status).toBe(400);
    expect((await simulate(owner.auth, id, { outcome: 'maybe' })).status).toBe(400);
    expect((await simulate(owner.auth, 'nope', { outcome: 'success' })).status).toBe(400);

    await PaymentOrder.updateOne({ _id: id }, { $set: { provider: 'razorpay' } });
    expect((await simulate(owner.auth, id, { outcome: 'success' })).status).toBe(409);

    config.payments.provider = 'razorpay';
    expect((await simulate(owner.auth, id, { outcome: 'success' })).status).toBe(404);
    expect(await WalletLedger.countDocuments({ userId: owner.user._id, type: 'topup' })).toBe(0);
  });

  it('is refused in production', () => {
    expect(() => parsePaymentProvider('simulated', true)).toThrow(/production/);
    expect(() => new SimulatedGateway(true)).toThrow(/production/);
    expect(() => parsePaymentProvider('paypal', false)).toThrow(/PAYMENT_PROVIDER/);
    expect(parsePaymentProvider(undefined, true)).toBe('razorpay');
    expect(parsePaymentProvider('Simulated', false)).toBe('simulated');
  });
});
