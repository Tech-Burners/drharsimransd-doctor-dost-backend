# Coding Standards

These rules match the Frafol backend and close the gaps where that codebase is inconsistent. Apply them to new files. Do not rename existing files just to match.

Formatter and linter already in the project:

- Prettier: semicolons, single quotes (`.prettierrc.json`)
- ESLint: `no-unused-vars`, `no-unused-expressions`, `prefer-const`, `no-console` as a warning, `no-undef`
- TypeScript: `strict`, `commonjs`, `outDir` `./dist`, `rootDir` `./src`

Run `npm run prettier` and `npm run lint` before handing work off.

---

## 1. Naming

| Thing | Rule | Example |
| --- | --- | --- |
| Module folder | camelCase, singular feature name | `eventOrder`, `category`, `user` |
| Module files | `<module>.<role>.ts` | `category.service.ts` |
| Route file | singular `route` | `category.route.ts` |
| Constant file | singular `constant` | `user.constant.ts` |
| Router export | camelCase + `Routes` | `categoryRoutes` |
| Controller export | camelCase + `Controller` | `categoryController` |
| Service export | camelCase + `Service` | `categoryService` |
| Validation export | camelCase + `Validation` | `categoryValidation` |
| Mongoose model | PascalCase | `Category`, `User` |
| Document interface | `I` + PascalCase | `ICategory`, `IUser` |
| Payload / utility type | `I` or `T` + PascalCase | `IUpdateCategory`, `TMeta` |
| Role and status maps | SCREAMING_SNAKE | `USER_ROLE`, `OTP_STATUS` |
| Functions | camelCase verbs | `createCategory`, `getCategoryById` |
| Booleans | `is`, `has`, or `can` | `isDeleted`, `isBlocked` |

Import the role map. Write `auth(USER_ROLE.ADMIN)` in routes. A raw `'admin'` string in a route is a bug waiting for a typo.

Interface prefix: new document types use `I`. The existing `TUser` type stays as it is. Shared error types keep the `T` prefix already used in `interface/error.ts` (`TErrorSources`, `TGenericErrorResponse`).

---

## 2. File organization

A module file exports one object (or one model, or one schema group). Do not mix a service and a route in the same file.

Create a file only when it has a job:

- No body and no query object to check → skip `<module>.validation.ts`.
- No enums → skip `<module>.constant.ts`.
- No private helper → skip `<module>.utils.ts`.

Put a function in `<module>.utils.ts` when only that module calls it. Move it to `src/app/utils` when a second module needs it.

Keep feature code in `src/app/modules/<module>/`. A one-off folder next to `modules/` (the current `commissionSetup/` folder) is not the pattern for new work.

---

## 3. Routes

```ts
router
  .post(
    '/',
    auth(USER_ROLE.ADMIN, USER_ROLE.SUPER_ADMIN),
    validateRequest(categoryValidation.createCategorySchema),
    categoryController.createCategory,
  )
  .get('/', categoryController.getAllCategories)
  .get('/:id', categoryController.getCategoryById)
  .patch(
    '/:id',
    auth(USER_ROLE.ADMIN, USER_ROLE.SUPER_ADMIN),
    validateRequest(categoryValidation.updateCategorySchema),
    categoryController.updateCategory,
  )
  .delete(
    '/:id',
    auth(USER_ROLE.ADMIN, USER_ROLE.SUPER_ADMIN),
    categoryController.deleteCategory,
  );

export const categoryRoutes = router;
```

Rules:

- Chain methods on one router.
- Static paths (`/reorder`, `/type/:type`) are registered before `/:id`.
- Middleware order: `auth`, then upload, then `parseData`, then `validateRequest`, then the controller.
- The route file exports the router and nothing else.
- Register the export in `src/app/routes/index.ts`.

HTTP verbs:

| Action | Verb | Path |
| --- | --- | --- |
| Create | `POST` | `/` or a specific action such as `/create` when the module already uses that style |
| List | `GET` | `/` |
| Read one | `GET` | `/:id` |
| Partial update | `PATCH` | `/:id` |
| Remove | `DELETE` | `/:id` (soft delete in the service) |

`POST /create` appears on older modules (`user`). New modules may use `POST /`. Stay consistent inside a module. Do not mix both styles on the same resource.

---

## 4. Controllers

Every async handler is wrapped in `catchAsync`. The handler:

1. Reads params, query, `req.user`, and files.
2. Uploads files here when the route accepts them, and sets the returned key on the payload.
3. Calls exactly one service method (or a small sequence that is still request mapping).
4. Sends the result with `sendResponse`.

```ts
const createCategory = catchAsync(async (req: Request, res: Response) => {
  if (req.file) {
    req.body.image = await uploadFileToS3(req.file, 'category');
  }

  req.body.createdBy = req.user.userId;

  const result = await categoryService.createCategory(req.body);

  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: 'Category created successfully',
    data: result,
  });
});

export const categoryController = {
  createCategory,
};
```

A controller does not run business rules and does not call `res.status().json()` on its own. `sendResponse` is the only success path. A handler that builds a raw `res.json` (the current `reorderCategoriesController`) is the pattern to leave behind.

Throw `AppError` when the request itself is unusable (missing file, missing role field). Missing database records are thrown from the service.

List endpoints pass `meta` through:

```ts
sendResponse(res, {
  statusCode: httpStatus.OK,
  success: true,
  message: 'Categories retrieved successfully',
  meta: result.meta,
  data: result.data,
});
```

---

## 5. Services

A service function receives plain values and returns plain values or a Mongoose document. It throws `AppError` with `http-status` when a rule fails.

```ts
const getCategoryById = async (id: string) => {
  const category = await Category.findOne({ _id: id, isDeleted: false }).lean();

  if (!category) {
    throw new AppError(httpStatus.NOT_FOUND, 'Category not found');
  }

  return { ...category, image: await resolveFileUrl(category.image) };
};
```

Rules:

- Reads that mean "the client asked for this record" throw `NOT_FOUND` when it is missing. Returning `null` makes every controller reimplement that check.
- Soft delete is `findByIdAndUpdate(id, { isDeleted: true })`, then the controller sends `data: null`.
- List methods build the base filter (ownership, role, `isDeleted: false`) and then use `QueryBuilder` for search, sort, and pages.
- Services do not import `Request` or `Response`.
- Side effects that must happen in the database (status changes, stock, wallet balance) happen here, in one place, so a socket handler and a controller can call the same function.

Export one object:

```ts
export const categoryService = {
  createCategory,
  getAllCategories,
  getCategoryById,
  updateCategory,
  deleteCategory,
};
```

---

## 6. Models

```ts
const categorySchema = new Schema<ICategory>(
  {
    title: { type: String, required: true },
    image: { type: String, default: '' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    isDeleted: { type: Boolean, default: false },
  },
  { timestamps: true },
);

export const Category = model<ICategory>('Category', categorySchema);
```

Rules:

- The TypeScript interface and the schema describe the same document.
- `timestamps: true` on every schema.
- `isDeleted` defaults to `false` on documents the user can remove.
- Unique fields are `unique: true` in the schema. The duplicate key error is handled globally.
- Password fields are `select: false` and hashed in `pre('save')` only when `isModified('password')`.
- `toJSON` strips secrets.
- Statics (`isUserExist`, `isPasswordMatched`, `IsUserExistById`) belong on the model when several services need the same lookup. Prefer a normal function in the service when it is used once.
- Query hooks that hide deleted users are appropriate on `User` because almost every lookup must apply them. Other models filter `isDeleted: false` in the service so a hook cannot surprise an admin report.

---

## 7. Validation

Zod schemas describe the request parts that `validateRequest` passes in: `body`, `cookies`, `file`, and `files`.

```ts
const createCategorySchema = z.object({
  body: z.object({
    title: z.string({ required_error: 'Title is required' }).min(1),
    type: z.enum(['photography', 'videography', 'gear']),
  }),
});

export const categoryValidation = {
  createCategorySchema,
};
```

Rules:

- One schema per action that accepts input.
- Field messages say what is wrong with that field.
- The route wires the schema with `validateRequest(categoryValidation.createCategorySchema)`.
- Do not call `schema.parse` inside the controller.
- Query-string filters used by `QueryBuilder` do not need a Zod schema unless a specific param must be a number or an enum. Invalid ObjectIds still surface as `CastError`.

---

## 8. Error handling

Throw `AppError` for expected failures. Let unexpected failures bubble.

```ts
throw new AppError(httpStatus.BAD_REQUEST, 'User already exists');
throw new AppError(httpStatus.NOT_FOUND, 'User not found');
throw new AppError(httpStatus.FORBIDDEN, 'Access denied. Insufficient privileges');
```

`catchAsync` and `validateRequest` both forward errors with `next(err)`. Do not add an empty `try/catch` that only logs and continues.

The global handler already covers:

- `ZodError`
- Mongoose `ValidationError`
- Mongoose `CastError`
- Mongo duplicate key `11000`
- `AppError`
- `MulterError`
- generic `Error`

New error translators are added only for a new library error that clients hit often. They return `TGenericErrorResponse` and get a branch in `globalErrorhandler.ts`.

Messages for new code are full sentences in the language the API already uses for that project. Frafol mixes English and Slovak. A new Frafol endpoint should match the language of the surrounding module. A new project picks one language and keeps it.

---

## 9. API responses

`sendResponse` writes:

```ts
{
  success: data.success,
  statusCode: data.statusCode,
  message: data.message,
  meta: data.meta,
  data: data.data,
}
```

| Case | statusCode | data |
| --- | --- | --- |
| Create | `201` | created document |
| Read, update, action | `200` | document or list |
| Delete | `200` | `null` |
| Paginated list | `200` | list in `data`, counts in `meta` |

`success` is `true` on this path. The error handler is the only place that sends `success: false`.

---

## 10. Auth in handlers

After `auth(...)`:

- `req.user.userId` is the caller.
- `req.user.role` is the role that was signed into the token.
- Ownership checks ("this order belongs to this user") belong in the service, which receives `userId` as an argument. Role checks ("only an admin") belong in `auth(...)`.

Do not trust a `userId` sent in the body for the caller's identity.

---

## 11. TypeScript

- `strict` stays on.
- Type function arguments. A service that takes `payload: ICategory` is the default. `any` needs a reason, usually a third-party shape at the edge.
- Prefer `unknown` plus a narrow check over `any` in new code.
- Shared request augmentation lives in `src/app/interface/index.d.ts`. Do not redeclare `req.user` in each controller.
- Module document types live next to the model.
- Export types that other modules import. Keep the rest unexported.

`no-console` is a warning. Startup banners in `server.ts` already use `console`. Application paths use `logger`.

---

## 12. Imports and style

- Relative imports, as the repo does today (`../../utils/sendResponse`). Path aliases are not configured.
- External packages first, then blank line, then internal imports, when you touch a file. Match the file you are editing if it already has a consistent order.
- Prettier owns quotes, semicolons, and wrapping. Do not hand-format against it.
- `prefer-const`. Reassign only when the value changes.
- Remove unused imports. The linter already errors on unused vars.

---

## 13. Comments

Comment a rule that the code cannot show: a timezone, an inclusive cutoff, why a filter ignores pending orders, why a delete happens after save. Do not comment "create the category" above `createCategory`.

The scheduler file is the reference for useful comments: they explain timing rules and why the update is atomic.

---

## 14. Tests

- File name: `src/tests/<feature>.test.ts`.
- Use `node:test` (`describe`, `test`) and `node:assert/strict`.
- Test pure logic and jobs whose dependencies can be injected.
- A test that needs MongoDB uses the helper in `src/tests/helpers/` or stays out of the unit suite.
- Do not start the HTTP server inside a unit test.

---

## 15. What not to introduce

Keep the stack understandable across projects:

- No repository interface for every model.
- No class hierarchy for services.
- No new validation library. Zod is the validation tool.
- No second response helper. `sendResponse` is the success format.
- No second error class. `AppError` is the operational error.
- No global CRUD factory that hides the service.

A project-specific helper (invoice PDF, email template, workshop time) is welcome in `utils/` when the project needs it. It is not copied into unrelated projects.
