// Phase 9 Task 9.2: GET /notifications, PATCH /:id/read, PATCH /read-all. Real replica set.
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, makeDoctor, makePatient, removeDoubles } from '../../../test/helpers/callFixtures';
import { NOTIFICATION_TYPE } from './notification.constants';
import { Notification } from './notification.model';
import { NotificationSetting } from '../notificationSetting/notificationSetting.model';

describe('Phase 9: notification list and read', () => {
  useTestDb();
  beforeEach(() => {
    installDoubles();
  });
  afterAll(removeDoubles);

  const list = (auth?: Record<string, string>, query: Record<string, string | number> = {}) => {
    const req = request(app).get('/api/v1/notifications').query(query);
    if (auth) req.set(auth);
    return req;
  };

  const markRead = (auth: Record<string, string> | undefined, id: string, body?: object) => {
    const req = request(app).patch(`/api/v1/notifications/${id}/read`);
    if (auth) req.set(auth);
    return body === undefined ? req.send() : req.send(body);
  };

  const markAll = (auth: Record<string, string> | undefined, body?: object) => {
    const req = request(app).patch('/api/v1/notifications/read-all');
    if (auth) req.set(auth);
    return body === undefined ? req.send() : req.send(body);
  };

  const seed = async (
    userId: unknown,
    overrides: Partial<{ type: string; title: string; body: string; data: object; readAt: Date | null; createdAt: Date }> = {},
  ) => {
    const createdAt = overrides.createdAt ?? new Date();
    return Notification.create({
      userId,
      type: overrides.type ?? NOTIFICATION_TYPE.SYSTEM,
      title: overrides.title ?? 'Title',
      body: overrides.body ?? 'Body',
      data: overrides.data ?? { kind: 'test' },
      readAt: overrides.readAt === undefined ? null : overrides.readAt,
      createdAt,
      updatedAt: createdAt,
    });
  };

  it('rejects unauthenticated requests', async () => {
    expect((await list()).status).toBe(401);
    expect((await markRead(undefined, 'aaaaaaaaaaaaaaaaaaaaaaaa')).status).toBe(401);
    expect((await markAll(undefined)).status).toBe(401);
  });

  it('GET returns only the caller\'s notifications', async () => {
    const a = await makePatient(0);
    const b = await makeDoctor({ online: false });
    await seed(a.user._id, { title: 'A1' });
    await seed(b.user._id, { title: 'B1' });

    const res = await list(a.auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].title).toBe('A1');
    expect(res.body.data[0].userId).toBeUndefined();
    expect(res.body.meta).toMatchObject({ page: 1, limit: 20, total: 1, totalPage: 1 });
  });

  it('GET returns an empty list when the caller has no notifications', async () => {
    const { auth } = await makePatient(0);
    const res = await list(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
    expect(res.body.meta).toMatchObject({ page: 1, limit: 20, total: 0, totalPage: 1 });
  });

  it('paginates and orders newest first (stable)', async () => {
    const { user, auth } = await makePatient(0);
    const t0 = new Date('2026-01-01T00:00:00Z');
    const t1 = new Date('2026-01-02T00:00:00Z');
    const t2 = new Date('2026-01-03T00:00:00Z');
    await seed(user._id, { title: 'old', createdAt: t0 });
    await seed(user._id, { title: 'mid', createdAt: t1 });
    await seed(user._id, { title: 'new', createdAt: t2 });

    const page1 = await list(auth, { page: 1, limit: 2 });
    expect(page1.status).toBe(200);
    expect(page1.body.data.map((n: { title: string }) => n.title)).toEqual(['new', 'mid']);
    expect(page1.body.meta).toMatchObject({ page: 1, limit: 2, total: 3, totalPage: 2 });

    const page2 = await list(auth, { page: 2, limit: 2 });
    expect(page2.body.data.map((n: { title: string }) => n.title)).toEqual(['old']);
  });

  it('omits outboxEventId from data in list responses', async () => {
    const { user, auth } = await makePatient(0);
    await seed(user._id, {
      data: { kind: 'refund', callId: 'c1', outboxEventId: 'secret-event-id' },
    });
    const res = await list(auth);
    expect(res.status).toBe(200);
    expect(res.body.data[0].data).toEqual({ kind: 'refund', callId: 'c1' });
    expect(JSON.stringify(res.body)).not.toContain('secret-event-id');
  });

  it('PATCH /:id/read marks the caller\'s notification as read', async () => {
    const { user, auth } = await makePatient(0);
    const n = await seed(user._id);
    expect(n.readAt).toBeNull();

    const res = await markRead(auth, String(n._id));
    expect(res.status).toBe(200);
    expect(res.body.data.readAt).toBeTruthy();
    expect(res.body.data.alreadyRead).toBe(false);

    const row = (await Notification.findById(n._id).lean())!;
    expect(row.readAt).toBeInstanceOf(Date);
  });

  it('reading an already-read notification is idempotent', async () => {
    const { user, auth } = await makePatient(0);
    const readAt = new Date('2026-02-01T00:00:00Z');
    const n = await seed(user._id, { readAt });

    const res = await markRead(auth, String(n._id));
    expect(res.status).toBe(200);
    expect(res.body.data.alreadyRead).toBe(true);
    expect(new Date(res.body.data.readAt).getTime()).toBe(readAt.getTime());

    const row = (await Notification.findById(n._id).lean())!;
    expect(row.readAt!.getTime()).toBe(readAt.getTime());
  });

  it('cannot mark another user\'s notification as read (404)', async () => {
    const a = await makePatient(0);
    const b = await makeDoctor({ online: false });
    const n = await seed(a.user._id);

    const res = await markRead(b.auth, String(n._id));
    expect(res.status).toBe(404);

    const row = (await Notification.findById(n._id).lean())!;
    expect(row.readAt).toBeNull();
  });

  it('unknown notification id returns 404; invalid id returns 400', async () => {
    const { auth } = await makePatient(0);
    expect((await markRead(auth, 'bbbbbbbbbbbbbbbbbbbbbbbb')).status).toBe(404);
    expect((await markRead(auth, 'not-an-id')).status).toBe(400);
    expect((await markRead(auth, 'bbbbbbbbbbbbbbbbbbbbbbbb', { force: true })).status).toBe(400);
  });

  it('PATCH /read-all marks only the caller\'s unread notifications', async () => {
    const a = await makePatient(0);
    const b = await makeDoctor({ online: false });
    const aUnread1 = await seed(a.user._id, { title: 'a1' });
    const aUnread2 = await seed(a.user._id, { title: 'a2' });
    const aRead = await seed(a.user._id, { title: 'a-read', readAt: new Date('2026-01-01T00:00:00Z') });
    const bUnread = await seed(b.user._id, { title: 'b1' });

    const beforeReadAt = aRead.readAt!.getTime();
    const res = await markAll(a.auth);
    expect(res.status).toBe(200);
    expect(res.body.data.updatedCount).toBe(2);

    expect((await Notification.findById(aUnread1._id).lean())!.readAt).toBeInstanceOf(Date);
    expect((await Notification.findById(aUnread2._id).lean())!.readAt).toBeInstanceOf(Date);
    expect((await Notification.findById(aRead._id).lean())!.readAt!.getTime()).toBe(beforeReadAt);
    expect((await Notification.findById(bUnread._id).lean())!.readAt).toBeNull();

    // Second call is idempotent — no further changes.
    const again = await markAll(a.auth);
    expect(again.status).toBe(200);
    expect(again.body.data.updatedCount).toBe(0);
  });

  it('read-all and mark-read do not create notifications or change settings', async () => {
    const { user, auth } = await makePatient(0);
    await seed(user._id);
    const beforeCount = await Notification.countDocuments({});
    const beforeSettings = await NotificationSetting.countDocuments({});

    expect((await markAll(auth)).status).toBe(200);
    expect((await markAll(auth)).status).toBe(200);

    expect(await Notification.countDocuments({})).toBe(beforeCount);
    expect(await NotificationSetting.countDocuments({})).toBe(beforeSettings);
  });

  it('settings routes still work when mounted alongside list/read', async () => {
    const { auth } = await makePatient(0);
    const res = await request(app).get('/api/v1/notifications/settings').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.call).toBe(true);
  });
  it('meta.unreadCount and GET /unread-count: the caller\'s unread total, whatever the page', async () => {
    const a = await makePatient(0);
    const b = await makePatient(0);
    for (let i = 0; i < 3; i += 1) await seed(a.user._id);
    await seed(a.user._id, { readAt: new Date() });
    await seed(b.user._id);

    const page = await list(a.auth, { page: 2, limit: 1 });
    expect(page.status).toBe(200);
    expect(page.body.meta).toMatchObject({ total: 4, unreadCount: 3, page: 2, limit: 1 });

    const count = (auth?: Record<string, string>) => {
      const req = request(app).get('/api/v1/notifications/unread-count');
      return auth ? req.set(auth) : req;
    };
    expect((await count()).status).toBe(401);
    expect((await count(a.auth)).body.data).toEqual({ unreadCount: 3 });
    expect((await count(b.auth)).body.data).toEqual({ unreadCount: 1 });

    await markAll(a.auth);
    expect((await count(a.auth)).body.data).toEqual({ unreadCount: 0 });
    expect((await list(a.auth)).body.meta.unreadCount).toBe(0);
  });
});
