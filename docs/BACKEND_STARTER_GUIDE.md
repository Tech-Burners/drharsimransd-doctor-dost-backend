# Backend Starter Guide

Use this when starting a new backend that should feel like the Frafol API: Express, TypeScript, Mongoose, modular folders, `catchAsync`, `sendResponse`, `AppError`, `validateRequest`, and `auth`.

Copy the core files and the conventions. Copy a feature folder only when the new product needs that feature. Do not copy Frafol's domain modules (`workshop`, `gearOrder`, `community`, and the rest) into another product.

---

## 1. Create the project

```bash
mkdir my-api && cd my-api
npm init -y
```

Set `"type"` unset (CommonJS). `tsconfig` uses `"module": "commonjs"`, which matches this repo.

### Required dependencies

These are enough for a JSON API with validation, logging, and MongoDB.

```bash
npm install express mongoose zod dotenv cors cookie-parser http-status winston winston-daily-rotate-file colorette express-rate-limit
npm install -D typescript ts-node-dev @types/node @types/express @types/cors @types/cookie-parser eslint @eslint/js @typescript-eslint/parser @typescript-eslint/eslint-plugin prettier
```

### Required when the app has accounts

```bash
npm install bcrypt jsonwebtoken
npm install -D @types/bcrypt @types/jsonwebtoken
```

### Optional, add with the feature

| Feature | Packages |
| --- | --- |
| File upload to S3 | `multer`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, and `-D @types/multer` |
| Email via SMTP | `nodemailer`, `-D @types/nodemailer` |
| Email via SES | `@aws-sdk/client-ses` |
| Payments | `stripe` (or the provider you actually use) |
| Real-time | `socket.io` |
| Cron | `node-cron`, `-D @types/node-cron` |
| SMS | `twilio` |
| PDF | `pdfkit`, `-D @types/pdfkit` |
| Dates in a business timezone | `moment`, `moment-timezone` |

Do not install Stripe, Twilio, Socket.IO, or AWS SDKs "just in case".

`src/app/queues/` in Frafol is a RabbitMQ sketch and is not booted. Skip it until a job must survive restarts.

---

## 2. Scripts

Match `package.json` in this repo:

```json
{
  "main": "src/server.ts",
  "scripts": {
    "build": "tsc",
    "dev": "ts-node-dev --respawn --transpile-only src/server.ts",
    "start:prod": "node ./dist/server.js",
    "lint": "eslint .",
    "lint:fix": "eslint . --fix",
    "prettier": "prettier --ignore-path .gitignore --write \"./src/**/*.+(js|ts|json)\"",
    "prettier:fix": "prettier --write .",
    "test": "node --require ts-node/register/transpile-only --test src/tests/*.test.ts"
  }
}
```

`npm run dev` for local work. `npm run build` then `npm run start:prod` for production. Production in this project is also run under PM2 on a VPS (`node ./dist/server.js`).

---

## 3. Tooling files to copy

Copy these from a known-good backend and then adjust names:

- `tsconfig.json` — `strict`, `commonjs`, `rootDir` `./src`, `outDir` `./dist`, `esModuleInterop`, `forceConsistentCasingInFileNames`, `skipLibCheck`
- `.prettierrc.json` — `{ "semi": true, "singleQuote": true }`
- `.eslintrc.json` — the existing recommended + TypeScript + Prettier setup
- `.gitignore` — `node_modules`, `dist`, `logs`, `.env`

`.env.example` lists keys with empty or obvious placeholders. Never commit real passwords, API keys, or connection strings. The example below uses placeholders on purpose.

---

## 4. Environment

`.env.example` for a typical authenticated API:

```env
NODE_ENV=development
PORT=5000
IP=127.0.0.1
DATABASE_URL=mongodb://127.0.0.1:27017/my_api

BCRYPT_SALT_ROUNDS=12
JWT_ACCESS_SECRET=replace-with-a-long-random-string
JWT_ACCESS_EXPIRES_IN=7d
JWT_REFRESH_SECRET=replace-with-another-long-random-string
JWT_REFRESH_EXPIRES_IN=30d

ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=change-me
ADMIN_PHONE=0000000000

CLIENT_URL=http://localhost:3000
BACKEND_URL=http://127.0.0.1:5000
```

Add a block only when that integration exists:

```env
# Socket.IO
SOCKET_PORT=5001

# S3
AWS_REGION=
AWS_BUCKET_NAME=
S3_BUCKET_ACCESS_KEY=
S3_BUCKET_SECRET_ACCESS_KEY=

# SMTP
NODEMAILER_HOST=
NODEMAILER_PORT=
NODEMAILER_HOST_EMAIL=
NODEMAILER_HOST_PASS=
NODEMAILER_FROM_NAME=
MAIL_FROM_EMAIL=

# Stripe
STRIPE_API_KEY=
STRIPE_API_SECRET=

# OTP
OTP_EXPIRE_TIME=5
OTP_TOKEN_EXPIRE_TIME=20m
```

`src/app/config/index.ts` maps these onto one exported object (`port`, `database_url`, `jwt_access_secret`, nested `aws` / `smtp` / `stripe`). New code reads `config`. It does not read `process.env` in controllers or services.

---

## 5. Initial checklist

Core, in this order:

1. `src/app/config/index.ts`
2. `src/app/error/AppError.ts` and the Zod, Validation, Cast, and Duplicate translators
3. `src/app/interface/error.ts` and `src/app/interface/index.d.ts` (`req.user`)
4. `src/app/utils/catchAsync.ts`, `sendResponse.ts`, `logger.ts`
5. `src/app/middleware/validateRequest.ts`, `globalErrorhandler.ts`, `notfound.ts`
6. `src/app/routes/index.ts` with an empty `moduleRoutes` array
7. `src/app.ts` mounting `/api/v1`, the logger, the rate limiter, the error handler, and `notFound`
8. `src/server.ts` connecting MongoDB and listening
9. `GET /` or `GET /api/v1/health` so you can see the process is up
10. `.env` from `.env.example`, then `npm run dev`

Accounts, when needed:

11. `modules/user` (model with password hash, `isDeleted`, role enum, statics)
12. `modules/auth` (login, refresh, forgot-password flow)
13. `modules/otp` when registration uses a code
14. `utils/tokenManage.ts` and `middleware/auth.ts`
15. `DB/createDefaultAdmin.ts` called from `server.ts` after connect

Then add the first real feature module using `STANDARD_MODULE_EXAMPLE.md`, and register it in `routes/index.ts`.

---

## 6. Add a module

Example: a `product` module.

1. Create `src/app/modules/product/` with the files the feature needs. Minimum is route, controller, service, model, and interface. Add validation when the body is accepted.
2. Export `productRoutes`, `productController`, `productService`.
3. Register the router:

```ts
import { productRoutes } from '../modules/product/product.route';

const moduleRoutes = [
  { path: '/products', route: productRoutes },
];
```

4. Protect writes with `auth(USER_ROLE.ADMIN)` or the roles that own the action.
5. Throw `AppError` from the service. Respond with `sendResponse` from the controller.
6. Filter `isDeleted: false` on reads. Delete sets `isDeleted: true`.

The URL is `http://<host>:<port>/api/v1/products`.

---

## 7. Database

Local MongoDB or Atlas both work. `DATABASE_URL` is the only switch.

`server.ts`:

```ts
await mongoose.connect(config.database_url as string, {
  connectTimeoutMS: 10000,
});
```

Connect before seeds, cron, and `listen`. A scheduler that runs before the connection will fail its first tick.

Schema conventions: `timestamps: true`, `isDeleted` for removable documents, ObjectId refs for owners, unique indexes for fields that must not repeat (email, coupon code).

---

## 8. Authentication

Token payload used by `auth`:

```ts
createToken({
  payload: { userId: user._id, role: user.role },
  access_secret: config.jwt_access_secret as string,
  expity_time: config.jwt_access_expires_in as string,
});
```

The client sends that token on later requests:

```
Authorization: <accessToken>
```

`auth` also accepts a `token` header, which is what the current clients send. Support both.

Refresh tokens in this project are validated from cookies (`auth.validation.ts` looks at `cookies.refreshToken`). Cookie parser is already mounted in `app.ts`. Set cookies with `httpOnly` in the auth controller when you implement refresh.

Password rules live on the user model: hash in `pre('save')` using `config.bcrypt_salt_rounds`, hide the field in `toJSON`, compare with `bcrypt.compare` in a static.

Default admin: after connect, `createDefaultAdmin` inserts one super admin when none exists, using `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `ADMIN_PHONE`.

---

## 9. File uploads

1. Install multer and the S3 client.
2. Copy `middleware/fileUpload.ts`, `middleware/parseData.ts`, `helpers/s3FileHelper.ts`, and the `aws` block in config.
3. On the route: `auth(...)`, `upload.single('image')` or `upload.fields([...])`, `parseData()`, then validation and the controller.
4. In the controller, `uploadFileToS3(req.file, 'products')` and store the key.
5. When returning data, `resolveFileUrl(key)` so the client receives a usable URL.
6. Delete the previous object only after the new write succeeds.

Multipart clients should send non-file fields as a JSON string in a field named `data`. `parseData` assigns that object to `req.body` before Zod runs.

---

## 10. Email, payments, and other integrations

Each integration gets a small helper and a config block.

- SMTP: `utils/mailSender.ts` using `config.smtp`
- SES: `utils/mailSenderBySES.ts` when you are on AWS mail
- Stripe: a `modules/payment` module. Webhooks use the raw body. Mount that route with the raw parser it needs, and keep `express.json` for the rest of the API.

Call the helper from the service (or from a socket/cron function that already calls the service). Do not create a second copy of the payment rules inside the webhook handler.

---

## 11. Socket.IO

Add it when something on screen must update without a refresh (chat, order status, notifications).

1. Install `socket.io`.
2. Create `src/socket/index.ts` with `initSocketIO(server)`.
3. Set `SOCKET_PORT` if the socket server listens on its own port, matching the current Frafol setup (REST on `PORT`, sockets on `SOCKET_PORT`).
4. Authenticate in `io.use` with `verifyToken` and the access secret. Attach the user to `socket.user`.
5. Call module services for any write. Emit after the service succeeds.
6. Start it from `server.ts` after the database is connected.

CORS for sockets is configured on the Socket.IO server, separate from Express `cors`.

---

## 12. Scheduled jobs

1. Install `node-cron`.
2. Add `src/app/scheduler/<job>.ts` exporting `start<Job>Scheduler`.
3. Call it from `server.ts` after `mongoose.connect`.
4. Make the job function accept the current time and any notifiers so a test can run it without email or sockets.
5. Guard against overlapping ticks.
6. Claim each document with `findOneAndUpdate` and the eligibility filter so two runs cannot double-complete the same record.

---

## 13. Logging and errors

Copy `utils/logger.ts` and mount `logHttpRequests` before routes and `logErrorHandler` before `globalErrorHandler`.

Logs are written to `logs/`. Add `logs/` to `.gitignore`. In Docker, mount a volume on `/app/logs` the way `docker-compose.yml` does.

Operational errors: `throw new AppError(httpStatus.NOT_FOUND, '...')`.

Unexpected errors reach the global handler through `catchAsync`. The handler logs the stack and returns `success: false` plus `errorSources`.

---

## 14. Tests

Put tests in `src/tests/`. Prefer testing:

- time and money calculations
- status transitions
- scheduler functions with fake notifiers

```bash
npm test
```

The script uses Node's test runner and `ts-node` transpile, which is what this repo already runs. Add a test when you add a rule that is easy to get wrong. You do not need a test file per module on day one.

---

## 15. Run and deploy

Local:

```bash
cp .env.example .env
# fill DATABASE_URL and secrets
npm run dev
```

Production build:

```bash
npm run build
npm run start:prod
```

Docker, when you want it, follows the existing `Dockerfile`: multi-stage build, `npm ci`, `npm run build`, production image running `node dist/server.js`, ports for the API and the socket server, volumes for `logs` and uploads.

The GitHub workflow in this repo deploys by SSH, `git reset --hard`, `npm install`, build, and PM2 restart. Copy that only when the new project has the same host. Secrets (`SSH_PRIVATE_KEY`, host, port) stay in the CI secret store.

---

## 16. Project-type map

The core (`server`, `app`, `config`, `routes`, `error`, `middleware`, `utils`) is always there. Add modules for the product.

| Product | Modules and extras you will usually add |
| --- | --- |
| Plain REST API | feature modules only |
| Auth app | `user`, `auth`, `otp`, `tokenManage`, `auth` middleware, admin seed |
| Admin dashboard | auth plus role checks on every write, `USER_ROLE.ADMIN` |
| E-commerce | products, cart or orders, payment, file upload, `QueryBuilder` on catalog lists |
| Booking | resources, bookings, availability rules in the booking service, optional cron for expiry |
| Ride-sharing | trips, drivers, live location via Socket.IO, status changes in the trip service |
| Payments and wallet | payment module, ledger writes inside the service, webhook route |
| Real-time | `src/socket/` on top of the same auth token |
| Jobs | `scheduler/` for time-based work |

A ride-sharing API and a booking API should still look the same in `app.ts`, `routes/index.ts`, and a module folder. The difference is the modules, not a new architecture.

---

## 17. First day habits

- Register every router in `routes/index.ts` in the same pull request as the module.
- Wrap controllers in `catchAsync` and respond with `sendResponse`.
- Throw `AppError` from services.
- Put Zod schemas in `<module>.validation.ts` and attach them with `validateRequest`.
- Keep secrets in `.env`. Commit `.env.example` with placeholders.
- Leave Frafol-specific copy (Slovak strings, workshop rules, gear orders) out of the starter.
