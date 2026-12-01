import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { findDatasource } from "../db/repositories/datasources.js";
import {
  deleteDatasourceBenchmark,
  findEvalRun,
  listDatasourceBenchmarks,
  listEvalResults,
  listEvalRuns,
} from "../db/repositories/datasource-benchmarks.js";
import {
  BenchmarkError,
  type DatasourceBenchmarkService,
} from "../services/datasource-benchmark.js";
import { getDatasourceHealthOverview } from "../services/datasource-health.js";

export interface AdminDatasourceHealthRouteOptions {
  db: Db;
  benchmarkService: DatasourceBenchmarkService;
}

const datasourceParamsSchema = z.object({ datasourceId: z.string().uuid() });
const itemParamsSchema = z.object({
  datasourceId: z.string().uuid(),
  id: z.string().uuid(),
});
const evalRunParamsSchema = z.object({
  datasourceId: z.string().uuid(),
  evalRunId: z.string().uuid(),
});

const healthQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).optional().default(7),
});

const listBenchmarksQuerySchema = z.object({
  status: z.enum(["all", "draft", "verified", "drifted", "archived"]).optional().default("all"),
});

const categorySchema = z.enum([
  "summary",
  "ranking",
  "trend",
  "join",
  "filter",
  "metric",
  "other",
]);

const createBenchmarkSchema = z.object({
  question: z.string().trim().min(1).max(500),
  referenceSql: z.string().trim().min(1).max(4000),
  explanation: z.string().trim().max(1000).optional().nullable(),
  category: categorySchema.optional(),
  ordered: z.boolean().optional(),
  status: z.enum(["draft", "verified"]).optional(),
  source: z.enum(["manual", "feedback_fix", "feedback_up"]).optional(),
  sourceRunId: z.string().trim().min(1).max(100).optional().nullable(),
  sourceExampleId: z.string().trim().min(1).max(100).optional().nullable(),
  paraphrase: z.boolean().optional(),
});

const updateBenchmarkSchema = z
  .object({
    question: z.string().trim().min(1).max(500).optional(),
    referenceSql: z.string().trim().min(1).max(4000).optional(),
    explanation: z.string().trim().max(1000).optional().nullable(),
    category: categorySchema.optional(),
    ordered: z.boolean().optional(),
    status: z.enum(["draft", "verified", "archived"]).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, { message: "至少提供一个修改字段" });

const generateSchema = z.object({
  count: z.coerce.number().int().min(1).max(20).optional().default(8),
});

const refineSchema = z.object({
  instruction: z.string().trim().min(1).max(1000),
});

const startEvalSchema = z.object({
  benchmarkIds: z.array(z.string().uuid()).max(100).optional(),
  includeDrafts: z.boolean().optional(),
  modelId: z.string().trim().min(1).max(200).optional(),
});

const assistSchema = z.object({
  kind: z.enum(["comments", "enum_audit", "metrics", "relations"]),
  tables: z.array(z.string().trim().min(1).max(200)).max(5).optional(),
});

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

function mapBenchmarkError(error: unknown): { statusCode: number; body: ReturnType<typeof errorBody> } | null {
  if (error instanceof BenchmarkError) {
    return {
      statusCode: error.statusCode,
      body: errorBody(error.code, error.message),
    };
  }
  return null;
}

export async function adminDatasourceHealthRoutes(
  app: FastifyInstance,
  opts: AdminDatasourceHealthRouteOptions,
): Promise<void> {
  app.get(
    "/api/admin/datasources/:datasourceId/health",
    { preHandler: app.requirePermission("admin.datasources") },
    async (request, reply) => {
      const params = datasourceParamsSchema.safeParse(request.params);
      const query = healthQuerySchema.safeParse(request.query);
      if (!params.success || !query.success) {
        return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      }
      const datasource = findDatasource(opts.db, params.data.datasourceId);
      if (!datasource) return reply.code(404).send(errorBody("NOT_FOUND", "数据源不存在"));
      return getDatasourceHealthOverview(opts.db, datasource.id, query.data.days);
    },
  );

  app.get(
    "/api/admin/datasources/:datasourceId/health/benchmarks",
    { preHandler: app.requirePermission("admin.datasources") },
    async (request, reply) => {
      const params = datasourceParamsSchema.safeParse(request.params);
      const query = listBenchmarksQuerySchema.safeParse(request.query);
      if (!params.success || !query.success) {
        return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      }
      const datasource = findDatasource(opts.db, params.data.datasourceId);
      if (!datasource) return reply.code(404).send(errorBody("NOT_FOUND", "数据源不存在"));
      return {
        items: listDatasourceBenchmarks(opts.db, datasource.id, { status: query.data.status }),
      };
    },
  );

  app.post(
    "/api/admin/datasources/:datasourceId/health/benchmarks",
    { preHandler: app.requirePermission("admin.datasources") },
    async (request, reply) => {
      const params = datasourceParamsSchema.safeParse(request.params);
      const body = createBenchmarkSchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      }
      try {
        const benchmark = await opts.benchmarkService.createBenchmark({
          datasourceId: params.data.datasourceId,
          userId: request.user!.sub,
          ...body.data,
        });
        return reply.code(201).send({ benchmark });
      } catch (error) {
        const mapped = mapBenchmarkError(error);
        if (mapped) return reply.code(mapped.statusCode).send(mapped.body);
        throw error;
      }
    },
  );

  app.patch(
    "/api/admin/datasources/:datasourceId/health/benchmarks/:id",
    { preHandler: app.requirePermission("admin.datasources") },
    async (request, reply) => {
      const params = itemParamsSchema.safeParse(request.params);
      const body = updateBenchmarkSchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      }
      try {
        const benchmark = await opts.benchmarkService.updateBenchmark({
          datasourceId: params.data.datasourceId,
          benchmarkId: params.data.id,
          userId: request.user!.sub,
          ...body.data,
        });
        return { benchmark };
      } catch (error) {
        const mapped = mapBenchmarkError(error);
        if (mapped) return reply.code(mapped.statusCode).send(mapped.body);
        throw error;
      }
    },
  );

  app.delete(
    "/api/admin/datasources/:datasourceId/health/benchmarks/:id",
    { preHandler: app.requirePermission("admin.datasources") },
    async (request, reply) => {
      const params = itemParamsSchema.safeParse(request.params);
      if (!params.success) return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      const removed = deleteDatasourceBenchmark(
        opts.db,
        params.data.datasourceId,
        params.data.id,
      );
      if (!removed) return reply.code(404).send(errorBody("NOT_FOUND", "金标用例不存在"));
      return reply.code(204).send();
    },
  );

  app.post(
    "/api/admin/datasources/:datasourceId/health/benchmarks/generate",
    { preHandler: app.requirePermission("admin.datasources") },
    async (request, reply) => {
      const params = datasourceParamsSchema.safeParse(request.params);
      const body = generateSchema.safeParse(request.body ?? {});
      if (!params.success || !body.success) {
        return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      }
      try {
        const result = await opts.benchmarkService.generateCandidates({
          datasourceId: params.data.datasourceId,
          userId: request.user!.sub,
          count: body.data.count,
        });
        return reply.code(201).send(result);
      } catch (error) {
        const mapped = mapBenchmarkError(error);
        if (mapped) return reply.code(mapped.statusCode).send(mapped.body);
        throw error;
      }
    },
  );

  app.post(
    "/api/admin/datasources/:datasourceId/health/benchmarks/:id/preview",
    { preHandler: app.requirePermission("admin.datasources") },
    async (request, reply) => {
      const params = itemParamsSchema.safeParse(request.params);
      if (!params.success) return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      try {
        return await opts.benchmarkService.previewBenchmark({
          datasourceId: params.data.datasourceId,
          benchmarkId: params.data.id,
          userId: request.user!.sub,
        });
      } catch (error) {
        const mapped = mapBenchmarkError(error);
        if (mapped) return reply.code(mapped.statusCode).send(mapped.body);
        throw error;
      }
    },
  );

  app.post(
    "/api/admin/datasources/:datasourceId/health/benchmarks/:id/refine",
    { preHandler: app.requirePermission("admin.datasources") },
    async (request, reply) => {
      const params = itemParamsSchema.safeParse(request.params);
      const body = refineSchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      }
      try {
        return await opts.benchmarkService.refineBenchmark({
          datasourceId: params.data.datasourceId,
          benchmarkId: params.data.id,
          userId: request.user!.sub,
          instruction: body.data.instruction,
        });
      } catch (error) {
        const mapped = mapBenchmarkError(error);
        if (mapped) return reply.code(mapped.statusCode).send(mapped.body);
        throw error;
      }
    },
  );

  app.post(
    "/api/admin/datasources/:datasourceId/health/benchmarks/:id/verify",
    { preHandler: app.requirePermission("admin.datasources") },
    async (request, reply) => {
      const params = itemParamsSchema.safeParse(request.params);
      if (!params.success) return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      try {
        const benchmark = await opts.benchmarkService.verifyBenchmark({
          datasourceId: params.data.datasourceId,
          benchmarkId: params.data.id,
          userId: request.user!.sub,
        });
        return { benchmark };
      } catch (error) {
        const mapped = mapBenchmarkError(error);
        if (mapped) return reply.code(mapped.statusCode).send(mapped.body);
        throw error;
      }
    },
  );

  app.get(
    "/api/admin/datasources/:datasourceId/health/eval-runs",
    { preHandler: app.requirePermission("admin.datasources") },
    async (request, reply) => {
      const params = datasourceParamsSchema.safeParse(request.params);
      if (!params.success) return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      const datasource = findDatasource(opts.db, params.data.datasourceId);
      if (!datasource) return reply.code(404).send(errorBody("NOT_FOUND", "数据源不存在"));
      return { items: listEvalRuns(opts.db, datasource.id, 20) };
    },
  );

  app.post(
    "/api/admin/datasources/:datasourceId/health/eval-runs",
    { preHandler: app.requirePermission("admin.datasources") },
    async (request, reply) => {
      const params = datasourceParamsSchema.safeParse(request.params);
      const body = startEvalSchema.safeParse(request.body ?? {});
      if (!params.success || !body.success) {
        return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      }
      try {
        const evalRun = await opts.benchmarkService.startEvalRun({
          datasourceId: params.data.datasourceId,
          userId: request.user!.sub,
          ...body.data,
        });
        return reply.code(202).send({ evalRun });
      } catch (error) {
        const mapped = mapBenchmarkError(error);
        if (mapped) return reply.code(mapped.statusCode).send(mapped.body);
        throw error;
      }
    },
  );

  app.get(
    "/api/admin/datasources/:datasourceId/health/eval-runs/:evalRunId",
    { preHandler: app.requirePermission("admin.datasources") },
    async (request, reply) => {
      const params = evalRunParamsSchema.safeParse(request.params);
      if (!params.success) return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      const evalRun = findEvalRun(opts.db, params.data.datasourceId, params.data.evalRunId);
      if (!evalRun) return reply.code(404).send(errorBody("NOT_FOUND", "评测记录不存在"));
      const results = listEvalResults(opts.db, evalRun.id);
      return { evalRun, results };
    },
  );

  app.post(
    "/api/admin/datasources/:datasourceId/health/eval-runs/:evalRunId/cancel",
    { preHandler: app.requirePermission("admin.datasources") },
    async (request, reply) => {
      const params = evalRunParamsSchema.safeParse(request.params);
      if (!params.success) return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      try {
        const evalRun = opts.benchmarkService.cancelEvalRun(
          params.data.datasourceId,
          params.data.evalRunId,
        );
        return { evalRun };
      } catch (error) {
        const mapped = mapBenchmarkError(error);
        if (mapped) return reply.code(mapped.statusCode).send(mapped.body);
        throw error;
      }
    },
  );

  app.post(
    "/api/admin/datasources/:datasourceId/health/assist",
    { preHandler: app.requirePermission("admin.datasources") },
    async (request, reply) => {
      const params = datasourceParamsSchema.safeParse(request.params);
      const body = assistSchema.safeParse(request.body ?? {});
      if (!params.success || !body.success) {
        return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      }
      try {
        return await opts.benchmarkService.assistReadiness({
          datasourceId: params.data.datasourceId,
          userId: request.user!.sub,
          kind: body.data.kind,
          tables: body.data.tables,
        });
      } catch (error) {
        const mapped = mapBenchmarkError(error);
        if (mapped) return reply.code(mapped.statusCode).send(mapped.body);
        throw error;
      }
    },
  );
}
