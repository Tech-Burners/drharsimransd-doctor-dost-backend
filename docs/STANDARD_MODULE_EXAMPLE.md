# Standard Module Example

This is a complete module named `category`. It follows the same flow as Frafol's category, user, and auth modules:

**Route → auth / validation → controller (`catchAsync`, `sendResponse`) → service (`AppError`) → model**

File names and export names use the standard from `CODING_STANDARDS.md`. Frafol's live category module is the source of the behavior (soft delete, admin roles, S3 in the controller, service-owned writes). This example adds the validation step that the live category routes do not have yet, because new modules should validate body payloads.

Assumed shared files already exist:

- `src/app/utils/catchAsync.ts`
- `src/app/utils/sendResponse.ts`
- `src/app/middleware/validateRequest.ts`
- `src/app/middleware/auth.ts`
- `src/app/error/AppError.ts`
- `src/app/builder/QueryBuilder.ts`
- `src/app/modules/user/user.constant.ts` exporting `USER_ROLE`

---

## Folder

```
src/app/modules/category/
├── category.interface.ts
├── category.constant.ts
├── category.model.ts
├── category.validation.ts
├── category.service.ts
├── category.controller.ts
└── category.route.ts
```

Mounted in `src/app/routes/index.ts` at `/category`, so the public base path is `/api/v1/category`.

---

## 1. Interface — `category.interface.ts`

Document types live next to the model. `ICategory` matches the schema. `IUpdateCategory` is the patch payload.

```ts
import { Types } from 'mongoose';

export type CategoryType = 'photography' | 'videography' | 'gear';

export interface ICategory {
  order: number;
  createdBy: Types.ObjectId;
  title: string;
  subTitle?: string;
  image?: string;
  type: CategoryType;
  isDeleted?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface IUpdateCategory {
  title?: string;
  subTitle?: string;
  image?: string;
  type?: CategoryType;
}
```

---

## 2. Constants — `category.constant.ts`

Statuses and enums that appear in more than one file in the module live here. Roles stay in the user module and are imported.

```ts
export const CATEGORY_TYPE = {
  PHOTOGRAPHY: 'photography',
  VIDEOGRAPHY: 'videography',
  GEAR: 'gear',
} as const;

export const categoryTypes = Object.values(CATEGORY_TYPE);
```

---

## 3. Model — `category.model.ts`

```ts
import { Schema, model } from 'mongoose';
import { ICategory } from './category.interface';
import { categoryTypes } from './category.constant';

const categorySchema = new Schema<ICategory>(
  {
    order: { type: Number, required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, required: true },
    subTitle: { type: String, default: '' },
    image: { type: String, default: '' },
    type: { type: String, enum: categoryTypes, required: true },
    isDeleted: { type: Boolean, default: false },
  },
  { timestamps: true },
);

export const Category = model<ICategory>('Category', categorySchema);
```

---

## 4. Validation — `category.validation.ts`

Schemas wrap `body`, because `validateRequest` parses `{ body, cookies, file, files }`.

```ts
import { z } from 'zod';
import { categoryTypes } from './category.constant';

const createCategorySchema = z.object({
  body: z.object({
    title: z.string({ required_error: 'Title is required' }).min(1),
    subTitle: z.string().optional(),
    type: z.enum(categoryTypes as [string, ...string[]], {
      required_error: 'Type is required',
    }),
  }),
});

const updateCategorySchema = z.object({
  body: z.object({
    title: z.string().min(1).optional(),
    subTitle: z.string().optional(),
    type: z.enum(categoryTypes as [string, ...string[]]).optional(),
  }),
});

export const categoryValidation = {
  createCategorySchema,
  updateCategorySchema,
};
```

A Zod failure never reaches the controller. `validateRequest` rejects, `catchAsync` inside it calls `next(err)`, and `globalErrorHandler` responds with `400` and `errorSources` built from the Zod issues.

Example error body:

```json
{
  "success": false,
  "message": "Validation error",
  "errorSources": [
    { "path": "title", "message": "Title is required" }
  ]
}
```

---

## 5. Service — `category.service.ts`

The service owns order assignment, not-found checks, soft delete, and list queries. It throws `AppError`. It does not know about `req` or `res`.

```ts
import httpStatus from 'http-status';
import AppError from '../../error/AppError';
import QueryBuilder from '../../builder/QueryBuilder';
import { CategoryType, ICategory, IUpdateCategory } from './category.interface';
import { Category } from './category.model';

const createCategory = async (payload: ICategory) => {
  const lastCategory = await Category.findOne({
    type: payload.type,
    isDeleted: false,
  })
    .sort({ order: -1 })
    .select('order');

  const nextOrder = lastCategory ? lastCategory.order + 1 : 1;

  return Category.create({
    ...payload,
    order: nextOrder,
  });
};

const getAllCategories = async (query: Record<string, unknown>) => {
  const categoryQuery = new QueryBuilder(
    Category.find({ isDeleted: false }),
    query,
  )
    .search(['title', 'subTitle'])
    .filter()
    .sort()
    .paginate()
    .fields();

  const data = await categoryQuery.modelQuery;
  const meta = await categoryQuery.countTotal();

  return { meta, data };
};

const getCategoriesByType = async (type: CategoryType) => {
  return Category.find({ type, isDeleted: false }).sort({ order: 1 });
};

const getCategoryById = async (id: string) => {
  const category = await Category.findOne({ _id: id, isDeleted: false });

  if (!category) {
    throw new AppError(httpStatus.NOT_FOUND, 'Category not found');
  }

  return category;
};

const updateCategory = async (id: string, payload: IUpdateCategory) => {
  const category = await Category.findOneAndUpdate(
    { _id: id, isDeleted: false },
    payload,
    { new: true, runValidators: true },
  );

  if (!category) {
    throw new AppError(httpStatus.NOT_FOUND, 'Category not found');
  }

  return category;
};

const deleteCategory = async (id: string) => {
  const category = await Category.findOneAndUpdate(
    { _id: id, isDeleted: false },
    { isDeleted: true },
    { new: true },
  );

  if (!category) {
    throw new AppError(httpStatus.NOT_FOUND, 'Category not found');
  }

  return category;
};

export const categoryService = {
  createCategory,
  getAllCategories,
  getCategoriesByType,
  getCategoryById,
  updateCategory,
  deleteCategory,
};
```

`getCategoryById` with a bad ObjectId throws a Mongoose `CastError`. The global handler turns that into `400` with message `Invalid ID`. The service does not catch it.

A duplicate unique index throws Mongo `11000`. The global handler turns that into `400` as well. The service does not catch that either.

---

## 6. Controller — `category.controller.ts`

The controller maps the request, optionally stores an uploaded file, calls the service, and sends one response.

```ts
import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { categoryService } from './category.service';
import { CategoryType } from './category.interface';

const createCategory = catchAsync(async (req: Request, res: Response) => {
  req.body.createdBy = req.user.userId;

  const result = await categoryService.createCategory(req.body);

  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: 'Category created successfully',
    data: result,
  });
});

const getAllCategories = catchAsync(async (req: Request, res: Response) => {
  const result = await categoryService.getAllCategories(req.query);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Categories retrieved successfully',
    meta: result.meta,
    data: result.data,
  });
});

const getCategoriesByType = catchAsync(async (req: Request, res: Response) => {
  const { type } = req.params as { type: CategoryType };
  const result = await categoryService.getCategoriesByType(type);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Categories retrieved successfully',
    data: result,
  });
});

const getCategoryById = catchAsync(async (req: Request, res: Response) => {
  const result = await categoryService.getCategoryById(req.params.id);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Category retrieved successfully',
    data: result,
  });
});

const updateCategory = catchAsync(async (req: Request, res: Response) => {
  const result = await categoryService.updateCategory(req.params.id, req.body);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Category updated successfully',
    data: result,
  });
});

const deleteCategory = catchAsync(async (req: Request, res: Response) => {
  await categoryService.deleteCategory(req.params.id);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Category deleted successfully',
    data: null,
  });
});

export const categoryController = {
  createCategory,
  getAllCategories,
  getCategoriesByType,
  getCategoryById,
  updateCategory,
  deleteCategory,
};
```

Success body for a paginated list:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Categories retrieved successfully",
  "meta": { "page": 1, "limit": 10, "total": 24, "totalPage": 3 },
  "data": []
}
```

Not-found body (thrown in the service, shaped by the global handler):

```json
{
  "success": false,
  "message": "Category not found",
  "errorSources": [{ "path": "", "message": "Category not found" }],
  "stack": null
}
```

When the route accepts an image, the controller uploads before the service call and sets `req.body.image`. That matches the current category controller:

```ts
import { uploadFileToS3 } from '../../helpers/s3FileHelper';

if (req.file) {
  req.body.image = await uploadFileToS3(req.file, 'category');
}
```

The route then includes `upload.single('image')` and `parseData()` before `validateRequest`.

---

## 7. Route — `category.route.ts`

```ts
import { Router } from 'express';
import auth from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { USER_ROLE } from '../user/user.constant';
import { categoryController } from './category.controller';
import { categoryValidation } from './category.validation';

const router = Router();

router
  .post(
    '/',
    auth(USER_ROLE.ADMIN, USER_ROLE.SUPER_ADMIN),
    validateRequest(categoryValidation.createCategorySchema),
    categoryController.createCategory,
  )
  .get('/', categoryController.getAllCategories)
  .get('/type/:type', categoryController.getCategoriesByType)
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

`/type/:type` is registered before `/:id`. Otherwise the word `type` is captured as an id.

With a file field, the create chain is:

```ts
.post(
  '/',
  auth(USER_ROLE.ADMIN, USER_ROLE.SUPER_ADMIN),
  upload.single('image'),
  parseData(),
  validateRequest(categoryValidation.createCategorySchema),
  categoryController.createCategory,
)
```

---

## 8. Register the module

`src/app/routes/index.ts`:

```ts
import { categoryRoutes } from '../modules/category/category.route';

const moduleRoutes = [
  {
    path: '/category',
    route: categoryRoutes,
  },
];

moduleRoutes.forEach((route) => router.use(route.path, route.route));
```

| Action | Request |
| --- | --- |
| Create | `POST /api/v1/category` |
| List | `GET /api/v1/category?searchTerm=portrait&page=1&limit=10&sort=-createdAt` |
| By type | `GET /api/v1/category/type/photography` |
| By id | `GET /api/v1/category/:id` |
| Update | `PATCH /api/v1/category/:id` |
| Delete | `DELETE /api/v1/category/:id` |

---

## 9. What each layer is allowed to do

| Layer | Does | Does not |
| --- | --- | --- |
| Route | Method, path, `auth`, upload, `validateRequest` | Database, response JSON |
| Validation | Zod schema for body, cookies, files | Business rules such as "order must be next" |
| Controller | Read `req`, upload file, call service, `sendResponse` | Decide soft-delete or duplicate rules |
| Service | Rules, queries, `AppError` | `res.json`, reading `req.headers` |
| Model | Shape, defaults, indexes, password hooks | HTTP status codes |

Auth answers "is this caller an admin?". The service answers "does this category exist?" and "what order value comes next?".

---

## 10. Smaller and larger modules

A read-only lookup (towns, settings) can be route + controller + service + model. Skip validation, constants, and utils until you need them.

A larger feature (orders, payments) keeps the same seven roles. Extra files stay inside the module:

- `<module>.utils.ts` for calculations only that module uses
- webhook handlers as extra controller functions on the same router

Shared work (charging a card, sending mail, emitting a socket event) is a helper called by the service. The HTTP shape of the module does not change.
