# Standard Backend Architecture

This document defines the backend structure used across projects. It is taken from the existing Frafol backend (`Express` + `TypeScript` + `Mongoose`) and cleaned up only where the current code is inconsistent.

The goal is one architecture that stays recognizable from project to project. A small REST API and a large product (auth, payments, sockets, cron) share the same core. Optional pieces are added only when the project needs them.

No application code in the current project was changed to produce this standard.

---

## 1. Architectural principles

1. **One feature, one module.** A module owns its route, controller, service, model, and types. Cross-cutting code stays outside modules.
2. **Controllers are thin.** A controller reads the request, calls a service, and sends the response with `sendResponse`. Business rules live in the service.
3. **Services throw `AppError`.** They do not touch `req` or `res`. `catchAsync` forwards thrown errors to the global error handler.
4. **Validation is a middleware.** Zod schemas run in `validateRequest` before the controller. Controllers assume the body has already been checked.
5. **Configuration is centralized.** `src/app/config/index.ts` is the only place that reads `process.env`.
6. **Responses have one shape.** Success uses `sendResponse`. Failure uses the global error handler.
7. **Soft delete is the default.** Documents carry `isDeleted`. List and get queries exclude deleted records.
8. **Do not add a layer you do not need.** There is no repository layer, no dependency-injection container, and no generic CRUD base class.
9. **Optional features stay optional.** Socket.IO, cron, queues, payments, email, and S3 are folders you add. A project that does not need them does not create empty placeholders.

Request path:

```
HTTP request
  → src/app.ts            (body parser, cors, cookies, logger, rate limit)
  → /api/v1               (src/app/routes/index.ts)
  → module route          (auth, upload, validateRequest, as needed)
  → controller            (catchAsync + sendResponse)
  → service               (rules, queries, AppError)
  → Mongoose model
```

Error path:

```
throw new AppError(...)  or  rejected promise inside catchAsync
  → next(err)
  → logErrorHandler
  → globalErrorHandler
  → JSON error response
```

---

## 2. Standard folder structure

```
project-root/
├── src/
│   ├── server.ts                          # process entry
│   ├── app.ts                             # Express app
│   │
│   ├── app/
│   │   ├── config/
│   │   │   └── index.ts                   # env → config object
│   │   │
│   │   ├── routes/
│   │   │   └── index.ts                   # mounts every module under /api/v1
│   │   │
│   │   ├── modules/
│   │   │   └── <module>/
│   │   │       ├── <module>.route.ts
│   │   │       ├── <module>.controller.ts
│   │   │       ├── <module>.service.ts
│   │   │       ├── <module>.model.ts
│   │   │       ├── <module>.interface.ts
│   │   │       ├── <module>.validation.ts    # when the route accepts a body
│   │   │       ├── <module>.constant.ts      # when the module has enums/roles
│   │   │       └── <module>.utils.ts         # private helpers for this module only
│   │   │
│   │   ├── middleware/
│   │   │   ├── auth.ts
│   │   │   ├── validateRequest.ts
│   │   │   ├── globalErrorhandler.ts
│   │   │   ├── notfound.ts
│   │   │   ├── fileUpload.ts                 # optional
│   │   │   └── parseData.ts                  # optional, used with multipart
│   │   │
│   │   ├── error/
│   │   │   ├── AppError.ts
│   │   │   ├── ZodError.ts
│   │   │   ├── ValidationError.ts
│   │   │   ├── CastError.ts
│   │   │   ├── DuplicateError.ts
│   │   │   └── MulterError.ts                # optional, with file upload
│   │   │
│   │   ├── utils/
│   │   │   ├── catchAsync.ts
│   │   │   ├── sendResponse.ts
│   │   │   ├── logger.ts
│   │   │   └── tokenManage.ts                # auth projects
│   │   │
│   │   ├── builder/
│   │   │   └── QueryBuilder.ts               # list endpoints
│   │   │
│   │   ├── interface/
│   │   │   ├── error.ts
│   │   │   ├── index.d.ts                    # Express Request.user
│   │   │   └── common.interface.ts
│   │   │
│   │   ├── helpers/                          # optional integrations
│   │   ├── DB/                               # optional seed scripts
│   │   └── scheduler/                        # optional cron jobs
│   │
│   ├── socket/                               # optional Socket.IO
│   │   └── index.ts
│   │
│   └── tests/
│       ├── helpers/
│       └── <feature>.test.ts
│
├── logs/                                     # winston output, gitignored
├── public/                                   # static files
├── docs/                                     # this standard
├── .env
├── .env.example                              # placeholders only
├── .eslintrc.json
├── .prettierrc.json
├── tsconfig.json
├── package.json
├── Dockerfile                                # when the project is deployed in Docker
└── docker-compose.yml
```

Folders marked optional are created when the feature is introduced. Do not scaffold empty `socket/`, `scheduler/`, `queues/`, or payment helpers into a project that will not use them.

---

## 3. What each part does

### `src/server.ts` — process entry

This file starts the process. It does not define routes.

Order of work:

1. Connect to MongoDB with `mongoose.connect(config.database_url)`.
2. Run one-time seeds that must exist before traffic (for example a default super admin).
3. Start schedulers.
4. Create the HTTP server from the Express app and listen on `config.port`.
5. Initialize Socket.IO when the project has it.
6. Register `unhandledRejection` and `uncaughtException` handlers that close the HTTP server and exit.

`src/app.ts` stays importable without opening a port. That keeps the app separable from process startup.

### `src/app.ts` — Express application

Middleware order:

1. `express.static('public')`
2. `express.json` and `express.urlencoded`
3. `cookieParser`
4. `cors` with credentials when the client sends cookies
5. HTTP request logger (`logHttpRequests`)
6. Rate limiter
7. Routes mounted at `/api/v1`
8. `GET /` health or server home page
9. `logErrorHandler`
10. `globalErrorHandler`
11. `notFound`

The API prefix is always `/api/v1`. A breaking API change gets `/api/v2` and a second router. Existing clients stay on v1.

### `src/app/routes/index.ts` — route registry

Every module exports a router. This file is the only place that mounts them.

```ts
const moduleRoutes = [
  { path: '/users', route: userRoutes },
  { path: '/auth', route: authRoutes },
  { path: '/category', route: categoryRoutes },
];

moduleRoutes.forEach((route) => router.use(route.path, route.route));
```

A new module is not reachable until it is added here. Path segments are short nouns (`/users`, `/orders`, `/payments`).

### `src/app/modules/<module>/` — feature module

| File | Responsibility |
| --- | --- |
| `<module>.route.ts` | HTTP method, path, and middleware chain. No business logic. |
| `<module>.controller.ts` | Map `req` to service arguments. Call `sendResponse`. Wrap handlers in `catchAsync`. |
| `<module>.service.ts` | Rules, database access, `AppError`. Returns data or throws. |
| `<module>.model.ts` | Mongoose schema and model. |
| `<module>.interface.ts` | Document type and payload types for this module. |
| `<module>.validation.ts` | Zod schemas consumed by `validateRequest`. |
| `<module>.constant.ts` | Roles, statuses, and enums owned by this module. |
| `<module>.utils.ts` | Helpers used only inside this module. |

Shared helpers that two modules need move to `src/app/utils` or `src/app/helpers`. A helper used by one module stays in that module.

`commissionSetup` in the current project sits beside `modules/`. New features go inside `modules/` so the registry, imports, and folder layout stay the same.

### `src/app/middleware/`

| File | Role |
| --- | --- |
| `validateRequest.ts` | Runs a Zod schema against `{ body, cookies, file, files }` and calls `next()`. |
| `auth.ts` | Reads the JWT, loads the user, checks the role, sets `req.user`. |
| `globalErrorhandler.ts` | Turns every error into the standard error JSON. |
| `notfound.ts` | Responds when no route matched. |
| `fileUpload.ts` | Multer memory storage and allowed MIME types. |
| `parseData.ts` | When the client sends multipart field `data` as a JSON string, parses it onto `req.body`. |

Route middleware order when all of them apply:

```
auth(...) → upload... → parseData() → validateRequest(schema) → controller
```

`auth` runs first so anonymous uploads never hit storage. `parseData` runs before validation so Zod sees a real object.

### `src/app/error/`

`AppError` is the error services throw on purpose:

```ts
throw new AppError(httpStatus.NOT_FOUND, 'Category not found');
```

The other files translate library errors into `{ statusCode, message, errorSources }`:

| Handler | Source |
| --- | --- |
| `ZodError.ts` | Zod `parse` failures |
| `ValidationError.ts` | Mongoose validation |
| `CastError.ts` | Invalid ObjectId |
| `DuplicateError.ts` | Mongo duplicate key `11000` |
| `MulterError.ts` | File size and unexpected field |

`globalErrorhandler.ts` picks the handler, writes a log line, and responds. Stack traces are included only when `config.NODE_ENV === 'development'`.

### `src/app/utils/`

| File | Role |
| --- | --- |
| `catchAsync.ts` | Wraps an async Express handler and forwards rejections to `next`. |
| `sendResponse.ts` | Writes the success JSON shape. |
| `logger.ts` | Winston loggers plus the HTTP logging middleware. |
| `tokenManage.ts` | `createToken` and `verifyToken` around `jsonwebtoken`. |

Email, PDF, and domain time helpers are project utilities. They are copied only when the next project needs that integration. They are not part of the core starter.

### `src/app/builder/QueryBuilder.ts`

Used by list endpoints. The reusable chain is:

```ts
const query = new QueryBuilder(Model.find(baseFilter), req.query)
  .search(['title', 'name'])
  .filter()
  .sort()
  .paginate()
  .fields();

const result = await query.modelQuery;
const meta = await query.countTotal();
```

Query parameters:

| Param | Effect |
| --- | --- |
| `searchTerm` or `search` | Case-insensitive match across the fields passed to `search()` |
| `sort` | Comma-separated Mongoose sort. Default `-createdAt` |
| `page` | Default `1` |
| `limit` | Default `10` |
| `fields` | Projection. Default excludes `__v` |
| other keys | Passed through `filter()` as equality filters |

`countTotal()` returns `{ page, limit, total, totalPage }` and that object is sent as `meta`.

The current `filter()` method also contains Frafol-specific keys (`minPrice`, `maxPrice`, `categoryName`, `hasActiveSubscription`). In a new project, keep `QueryBuilder` generic. Domain filters (price range, role, status) are applied on the base `Model.find(...)` inside the service before the builder runs.

### `src/app/config/index.ts`

Loads `.env` from the project root and exports one object. Group third-party settings (`aws`, `stripe`, `smtp`) as nested objects the way this project already does.

Required keys for every API:

- `NODE_ENV`
- `PORT`
- `DATABASE_URL`

Auth projects also require the JWT and bcrypt keys. See `BACKEND_STARTER_GUIDE.md` for the full list. Application code imports `config` and does not call `process.env` directly.

### `src/app/interface/`

- `error.ts` — `TErrorSources` and `TGenericErrorResponse`, shared by every error translator.
- `index.d.ts` — augments `Express.Request` with `user: JwtPayload`.
- `common.interface.ts` — shared shapes such as `UploadedFiles`.

Module document types stay in the module's `<module>.interface.ts`. They are not collected into a global types folder.

### `src/app/DB/`

Seed scripts that run once after the database connects. `createDefaultAdmin` is the reference: it checks for an existing super admin and creates one from `config` when missing. Seeds must be idempotent.

### `src/app/scheduler/`

`node-cron` jobs. `server.ts` calls a `startXScheduler()` function after MongoDB is connected.

The auto-deliver scheduler is the pattern to copy:

- Time rules are named constants.
- The job function accepts `now` and injected notification callbacks so tests do not open sockets or send email.
- An in-process guard skips a tick when the previous run is still going.
- Status changes use an atomic `findOneAndUpdate` with the same eligibility filter, so two ticks cannot process the same document.

### `src/socket/` — optional

Real-time projects initialize Socket.IO from `server.ts` after the HTTP server exists.

The current Frafol process listens for REST on `PORT` and Socket.IO on `SOCKET_PORT`. New projects may keep that split or attach Socket.IO to the same HTTP server. Either way:

- Authenticate the handshake with `verifyToken` and the same access secret used by `auth`.
- Load the user and reject missing, deleted, or unknown users.
- Keep connection state (the `connectedUsers` map) next to the socket server.
- Call module services for database work. Do not duplicate order, payment, or chat rules inside the socket file.

Frafol currently keeps socket handlers in `src/socketIo.ts`. New projects put the server in `src/socket/index.ts` and split event handlers by feature when the file grows. The REST module layout does not change.

### `src/app/helpers/` — optional integrations

Integrations that are not a feature module live here. The S3 helper is the reference: `uploadFileToS3`, `uploadFilesToS3`, `deleteFileFromS3`, `resolveFileUrl`. Controllers pass the folder name (`'category'`, `'profile'`) and store the returned key.

### `src/tests/`

Node's built-in test runner (`node:test` + `node:assert/strict`). No Jest.

- Pure functions and scheduler jobs are the first tests.
- Dependencies that talk to the network (mail, sockets) are injected.
- Shared fakes live in `src/tests/helpers/`.
- Run with `npm test`.

### Logging

`src/app/utils/logger.ts` provides:

- `logger` — console plus daily-rotated error and combined files under `logs/`
- `errorLineLogger` — one JSON line per error in `logs/app.log`
- `responseLineLogger` — response timing
- `logHttpRequests` — middleware mounted in `app.ts`
- `logErrorHandler` — middleware mounted before the global error handler

`logs/` is runtime output. It is not committed.

### File upload and storage

1. `fileUpload()` returns a Multer instance using memory storage and an allow-list of image, video, and document MIME types.
2. The route calls `upload.single('image')` or `upload.fields(...)`.
3. `parseData()` runs when the multipart body carries a `data` JSON string.
4. The controller uploads with `uploadFileToS3(req.file, '<folder>')` and puts the key on the payload before calling the service.
5. On replace, delete the previous S3 object only after the new record is saved.
6. Read endpoints pass stored keys through `resolveFileUrl` before responding.

Local disk storage is not the standard. The commented disk-storage implementation in `fileUpload.ts` is historical.

### API documentation

This codebase does not generate OpenAPI. The route file plus the central registry is the contract: method, path, middleware, and handler are visible in one place.

When a project needs published docs, add them as an optional package later. Do not block a new project on Swagger.

### Background jobs and queues

Scheduled work uses `node-cron` in `src/app/scheduler/`.

`src/app/queues/` contains a RabbitMQ connection helper. It is not started from `server.ts` and `amqplib` is not a runtime dependency of this project. Treat queues as a future option for work that must survive a process restart (email bursts, payouts). Until a project has that need, cron plus a service function is enough.

### Authentication and authorization

- Access tokens are JWTs signed with `config.jwt_access_secret`.
- `createToken` / `verifyToken` in `tokenManage.ts` are the only JWT wrappers.
- `auth(...roles)` protects a route. Allowed roles come from a constant such as `USER_ROLE`, not from raw strings scattered in routes.
- The token is read from `Authorization` or `token`.
- A missing token is `401`. An invalid or expired token is `403`. A missing user is `404`. A wrong role is `403`.
- On success, `req.user` is the decoded payload (`userId`, `role`).
- Passing `'guest'` allows the route to continue with `req.user` empty when no token is present. Any authenticated user is then accepted. Use that only for public-but-personalized reads.

Password hashing belongs on the user schema (`pre('save')` with bcrypt). `toJSON` removes `password`. Password fields use `select: false`, and the statics that need the hash call `.select('+password')`.

### Database

- Mongoose connects once in `server.ts`.
- Schemas set `{ timestamps: true }`.
- User-owned documents store `createdBy` as an ObjectId ref.
- Soft delete uses `isDeleted` (default `false`). Services filter `isDeleted: false` on reads. The user model also excludes deleted documents in `find` / `findOne` / `aggregate` hooks because almost every query must do it. Other modules keep the filter explicit in the service.
- Duplicate unique fields surface as Mongo error `11000` and are translated by `DuplicateError.ts`.

There is no migration folder. Schema changes are Mongoose schema changes plus a deliberate data script when existing documents need backfill. Do not invent a migration framework for a project that does not have one.

---

## 4. Success and error shapes

Success (`sendResponse`):

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Categories retrieved successfully",
  "meta": { "page": 1, "limit": 10, "total": 42, "totalPage": 5 },
  "data": []
}
```

`meta` is omitted by the client contract when the endpoint is not paginated. `data` is `null` when a delete has nothing useful to return.

Error (`globalErrorHandler`):

```json
{
  "success": false,
  "message": "Category not found",
  "errorSources": [{ "path": "", "message": "Category not found" }],
  "stack": null
}
```

Status codes used in this codebase:

| Situation | Code |
| --- | --- |
| Created | `201` |
| Read, update, delete, and most writes | `200` |
| Zod, Mongoose validation, cast, duplicate, multer | `400` |
| Missing token | `401` |
| Bad token or wrong role | `403` |
| Missing document | `404` |
| Unexpected failure | `500` |

Use the `http-status` package in new code (`httpStatus.NOT_FOUND`) so the number and the meaning stay together.

---

## 5. Decisions worth keeping

These are deliberate. New projects should keep them.

- **Module objects, not classes.** Controllers and services are plain objects of functions (`CategoryController`, `CategoryService`). Easier to import and to test one function.
- **`catchAsync` on every async handler.** A forgotten `try/catch` otherwise becomes an unhandled rejection.
- **Zod at the edge, Mongoose in the model.** Zod checks the HTTP payload shape. The schema checks what is stored.
- **Role constants next to the user module.** Other modules import `USER_ROLE`. They do not redeclare role strings.
- **Central route table.** Searching "where is this URL mounted" has one answer: `routes/index.ts`.
- **Separate HTTP listen from app definition.** `app.ts` exports the app. `server.ts` listens.

---

## 6. Inconsistencies in the current project

These exist in Frafol today. New modules and new projects follow the standard in this document. The existing files stay as they are until a change is requested.

| Topic | What the code does today | Standard for new work |
| --- | --- | --- |
| Route filename | `.route.ts` and `.routes.ts` | `<module>.route.ts` |
| Export names | `userRoutes`, `CategoryRoutes`, `authControllers` | `<module>Routes`, `<module>Controller`, `<module>Service` |
| Constants filename | `.constants.ts` and `.constant.ts` | `<module>.constant.ts` |
| Feature location | `commissionSetup/` is outside `modules/` | Every feature lives in `modules/` |
| `catchAsync` | `reorderCategoriesController` responds directly | Every async controller is wrapped |
| Controller vs service | Category upload and S3 delete sit in the controller | Request mapping and file upload stay in the controller; persistence and rules stay in the service |
| `QueryBuilder.filter` | Contains marketplace-specific fields | Generic builder; domain filters in the service |
| Env access | `SOCKET_PORT` is also read via `process.env` in the socket file | Read `config` |
| Zod fallback message | `ZodError.ts` returns a fixed OTP string for every Zod failure | Message should describe validation failure; field messages stay in `errorSources` |
| Error JSON | The handler includes the raw `err` object | Clients receive `success`, `message`, `errorSources`, and `stack` in development |
| Queues | `queues/index.ts` is not booted | Add a queue only when a job must outlive the process |
| Socket file | One large `src/socketIo.ts` | `src/socket/` split by feature as it grows |

---

## 7. How a project grows

Start with the core tree: `server.ts`, `app.ts`, `config`, `routes`, `middleware`, `error`, `utils`, and the first real module (`user` and `auth` when the app has accounts).

Add a folder when the feature arrives:

| Need | Add |
| --- | --- |
| Accounts | `modules/user`, `modules/auth`, `modules/otp`, `utils/tokenManage.ts`, `middleware/auth.ts` |
| Admin seed | `DB/createDefaultAdmin.ts` |
| Lists with search and pages | `builder/QueryBuilder.ts` |
| Images or documents | `middleware/fileUpload.ts`, `middleware/parseData.ts`, `helpers/s3FileHelper.ts`, `config` AWS keys |
| Email | `utils/mailSender.ts` and the SMTP or SES keys |
| Payments | `modules/payment` plus the provider SDK |
| Real-time | `src/socket/` and `SOCKET_PORT` |
| Scheduled work | `scheduler/` and a start call in `server.ts` |
| Durable background work | a queue module, wired from `server.ts` after the database connects |

The core files do not change shape when those folders appear.
