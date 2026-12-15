// Phase 9 Task 9.1: notificationService.send + unregistered FCM token prune. Real replica set.
import { useTestDb } from '../../../test/helpers/db';
import {
  Doubles,
  installDoubles,
  makePatient,
  removeDoubles,
} from '../../../test/helpers/callFixtures';
import { DeviceToken } from '../deviceToken/deviceToken.model';
import { NotificationSetting } from '../notificationSetting/notificationSetting.model';
import { NOTIFICATION_TYPE } from './notification.constants';
import { Notification } from './notification.model';
import { notificationService } from './notification.service';

describe('Phase 9: notificationService.send and FCM prune', () => {
  useTestDb();
  let doubles: Doubles;
  beforeEach(() => {
    doubles = installDoubles();
  });
  afterAll(removeDoubles);

  const addToken = async (
    userId: unknown,
    token: string,
    opts: { notificationsPermitted?: boolean } = {},
  ) =>
    DeviceToken.create({
      userId,
      token,
      platform: 'android',
      notificationsPermitted: opts.notificationsPermitted ?? true,
      batteryOptimised: false,
    });

  it('creates an in-app notification and pushes to every device token', async () => {
    const { user } = await makePatient(0);
    await addToken(user._id, 'tok-a');
    await addToken(user._id, 'tok-b');

    const res = await notificationService.send({
      userId: String(user._id),
      type: NOTIFICATION_TYPE.SYSTEM,
      title: 'Hello',
      body: 'World',
      data: { kind: 'test' },
      outboxEventId: 'evt-1',
      pushData: { type: 'system', kind: 'test' },
    });

    expect(res.created).toBe(true);
    expect(await Notification.countDocuments({ userId: user._id })).toBe(1);
    expect(doubles.push.sent).toHaveLength(1);
    expect(doubles.push.sent[0].tokens.sort()).toEqual(['tok-a', 'tok-b']);
    expect(doubles.push.sent[0].data).toEqual({ type: 'system', kind: 'test' });
  });

  it('is idempotent on outboxEventId (no second row, no second push)', async () => {
    const { user } = await makePatient(0);
    await addToken(user._id, 'tok-idem');

    const input = {
      userId: String(user._id),
      type: NOTIFICATION_TYPE.PRESCRIPTION,
      title: 'Due',
      body: 'Submit',
      data: { kind: 'prescription_reminder' },
      outboxEventId: 'evt-idem',
      pushData: { type: 'prescription_reminder' },
    };

    expect((await notificationService.send(input)).created).toBe(true);
    expect((await notificationService.send(input)).created).toBe(false);
    expect(await Notification.countDocuments({ userId: user._id })).toBe(1);
    expect(doubles.push.sent).toHaveLength(1);
  });

  it('respects NotificationSetting and skips both in-app and push', async () => {
    const { user } = await makePatient(0);
    await addToken(user._id, 'tok-pref');
    await NotificationSetting.create({ userId: user._id, prescription: false });

    const res = await notificationService.send({
      userId: String(user._id),
      type: NOTIFICATION_TYPE.PRESCRIPTION,
      title: 'Due',
      body: 'Submit',
      data: { kind: 'x' },
      outboxEventId: 'evt-pref',
      pushData: { type: 'prescription_reminder' },
    });

    expect(res.created).toBe(false);
    expect(await Notification.countDocuments({})).toBe(0);
    expect(doubles.push.sent).toHaveLength(0);
  });

  it('still sends to tokens with notificationsPermitted false (plan: every DeviceToken)', async () => {
    const { user } = await makePatient(0);
    await addToken(user._id, 'tok-denied', { notificationsPermitted: false });

    await notificationService.send({
      userId: String(user._id),
      type: NOTIFICATION_TYPE.SYSTEM,
      title: 'T',
      body: 'B',
      data: {},
      outboxEventId: 'evt-deny',
      pushData: { type: 'system' },
    });

    expect(doubles.push.sent[0].tokens).toEqual(['tok-denied']);
  });

  it('omits FCM when pushData is not provided (refund-style in-app only)', async () => {
    const { user } = await makePatient(0);
    await addToken(user._id, 'tok-refund');

    const res = await notificationService.send({
      userId: String(user._id),
      type: NOTIFICATION_TYPE.PAYMENT,
      title: 'Refund',
      body: 'Credited',
      data: { kind: 'refund' },
      outboxEventId: 'evt-refund',
    });

    expect(res.created).toBe(true);
    expect(doubles.push.sent).toHaveLength(0);
  });

  it('pushToUserDevices bypasses NotificationSetting (incoming-call exception)', async () => {
    const { user } = await makePatient(0);
    await addToken(user._id, 'tok-call');
    await NotificationSetting.create({ userId: user._id, call: false });

    await notificationService.pushToUserDevices(String(user._id), {
      type: 'call_incoming',
      callId: 'c1',
    });

    expect(doubles.push.sent).toHaveLength(1);
    expect(doubles.push.sent[0].data.type).toBe('call_incoming');
    expect(await Notification.countDocuments({})).toBe(0);
  });

  it('prunes definitively unregistered tokens and keeps live ones', async () => {
    const { user } = await makePatient(0);
    await addToken(user._id, 'tok-live');
    await addToken(user._id, 'tok-dead');
    doubles.push.failByToken.set('tok-dead', 'messaging/registration-token-not-registered');

    const result = await notificationService.pushToUserDevices(String(user._id), { type: 'system' });
    expect(result.successCount).toBe(1);
    expect(result.pruned).toBe(1);
    expect(await DeviceToken.countDocuments({ token: 'tok-live' })).toBe(1);
    expect(await DeviceToken.countDocuments({ token: 'tok-dead' })).toBe(0);
  });

  it('also prunes messaging/invalid-registration-token', async () => {
    const { user } = await makePatient(0);
    await addToken(user._id, 'tok-invalid');
    doubles.push.failByToken.set('tok-invalid', 'messaging/invalid-registration-token');

    await notificationService.pushToUserDevices(String(user._id), { type: 'system' });
    expect(await DeviceToken.countDocuments({})).toBe(0);
  });

  it('does not delete tokens on transient FCM errors', async () => {
    const { user } = await makePatient(0);
    await addToken(user._id, 'tok-transient');
    doubles.push.failByToken.set('tok-transient', 'messaging/server-unavailable');

    const result = await notificationService.pushToUserDevices(String(user._id), { type: 'system' });
    expect(result.successCount).toBe(0);
    expect(result.pruned).toBe(0);
    expect(await DeviceToken.countDocuments({ token: 'tok-transient' })).toBe(1);
  });

  it('does not delete tokens when the whole send throws', async () => {
    const { user } = await makePatient(0);
    await addToken(user._id, 'tok-throw');
    doubles.push.throwOnSend = true;

    const result = await notificationService.pushToUserDevices(String(user._id), { type: 'system' });
    expect(result.successCount).toBe(0);
    expect(result.pruned).toBe(0);
    expect(await DeviceToken.countDocuments({ token: 'tok-throw' })).toBe(1);
  });

  it('keeps the in-app row when push fails after create (outbox-safe)', async () => {
    const { user } = await makePatient(0);
    await addToken(user._id, 'tok-fail');
    doubles.push.throwOnSend = true;

    const res = await notificationService.send({
      userId: String(user._id),
      type: NOTIFICATION_TYPE.SYSTEM,
      title: 'T',
      body: 'B',
      data: { kind: 'x' },
      outboxEventId: 'evt-push-fail',
      pushData: { type: 'system' },
    });

    expect(res.created).toBe(true);
    expect(await Notification.countDocuments({ userId: user._id })).toBe(1);
  });

  it('prune is idempotent and never requires raw tokens in logs (count only)', async () => {
    const tokens = ['a', 'b'];
    const results = [
      { success: false, errorCode: 'messaging/registration-token-not-registered' },
      { success: true },
    ];
    // Tokens not in DB — deleteMany is a no-op; second call still safe.
    expect(await notificationService.pruneUnregisteredTokens(tokens, results)).toBe(0);
    expect(await notificationService.pruneUnregisteredTokens(tokens, results)).toBe(0);
  });

  it('one failed token does not block processing of others', async () => {
    const { user } = await makePatient(0);
    await addToken(user._id, 'tok-ok');
    await addToken(user._id, 'tok-gone');
    await addToken(user._id, 'tok-busy');
    doubles.push.failByToken.set('tok-gone', 'messaging/registration-token-not-registered');
    doubles.push.failByToken.set('tok-busy', 'messaging/server-unavailable');

    const result = await notificationService.pushToUserDevices(String(user._id), { type: 'system' });
    expect(result.successCount).toBe(1);
    expect(result.pruned).toBe(1);
    expect(await DeviceToken.find().select('token').lean().then((r) => r.map((x) => x.token).sort())).toEqual([
      'tok-busy',
      'tok-ok',
    ]);
  });
});
