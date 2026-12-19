// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireSession } from "@/lib/api-auth";
import { prisma } from "@/lib/db";
import { POST as createProvider } from "./route";
import { PUT as updateProvider } from "./[id]/route";
import { POST as testConnection } from "./test-connection/route";

const s3ClientConfigs: Record<string, unknown>[] = [];
const listBucketsMock = vi.fn();

vi.mock("@/lib/api-auth", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/crypto", () => ({ encrypt: (val: string) => `enc:${val}` }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(() => null),
  RATE_LIMIT_PRESETS: { sensitive: {} },
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    provider: {
      create: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    bucket: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
  },
}));
vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class MockS3Client {
    middlewareStack = { add: vi.fn() };
    constructor(config: Record<string, unknown>) {
      s3ClientConfigs.push(config);
    }
  },
}));
vi.mock("@/lib/storage/adapter", () => ({
  StorageAdapter: class MockStorageAdapter {
    listBuckets = listBucketsMock;
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  s3ClientConfigs.length = 0;
  vi.mocked(requireSession).mockResolvedValue([
    { user: { id: "u1", name: "admin" }, expires: "", requirePasswordChange: false },
    null,
  ]);
});

describe("火山云 TOS 存储商 API 契约", () => {
  it("创建火山云 TOS 存储商时默认使用虚拟主机寻址且启用流式分块兼容", async () => {
    vi.mocked(prisma.provider.create).mockResolvedValueOnce({
      id: "p-tos",
      name: "火山云北京",
    } as never);

    const res = await createProvider(
      new Request("http://localhost/api/providers", {
        method: "POST",
        body: JSON.stringify({
          name: "火山云北京",
          type: "tos",
          accessKeyId: "AKLTtest",
          secretAccessKey: "secret",
          endpoint: " https://tos-s3-cn-beijing.volces.com ",
          region: "",
          buckets: ["demo-bucket"],
        }),
      })
    );

    expect(res.status).toBe(200);
    expect(prisma.provider.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: "火山云北京",
          type: "tos",
          endpoint: "https://tos-s3-cn-beijing.volces.com",
          forcePathStyle: false,
          disableChunked: false,
        }),
      })
    );
  });

  it("创建火山云 TOS 存储商时拒绝缺失 Endpoint 或误填原生协议域名", async () => {
    const emptyRes = await createProvider(
      new Request("http://localhost/api/providers", {
        method: "POST",
        body: JSON.stringify({
          name: "火山云北京",
          type: "tos",
          accessKeyId: "AKLTtest",
          secretAccessKey: "secret",
          endpoint: "",
        }),
      })
    );
    expect(emptyRes.status).toBe(400);
    expect((await emptyRes.json()).error).toContain("必须填写 S3 兼容 Endpoint");

    const nativeRes = await createProvider(
      new Request("http://localhost/api/providers", {
        method: "POST",
        body: JSON.stringify({
          name: "火山云北京",
          type: "tos",
          accessKeyId: "AKLTtest",
          secretAccessKey: "secret",
          endpoint: "https://tos-cn-beijing.volces.com",
        }),
      })
    );
    expect(nativeRes.status).toBe(400);
    expect((await nativeRes.json()).error).toContain("https://tos-s3-cn-beijing.volces.com");
    expect(prisma.provider.create).not.toHaveBeenCalled();
  });

  it("从 custom 切换为 tos 时自动切换 forcePathStyle 为 false，同类型编辑则保留原值", async () => {
    vi.mocked(prisma.provider.findUnique).mockResolvedValueOnce({
      type: "custom",
      endpoint: "https://tos-s3-cn-beijing.volces.com",
    } as never);

    const switchRes = await updateProvider(
      new Request("http://localhost/api/providers/p1", {
        method: "PUT",
        body: JSON.stringify({
          name: "火山云节点",
          type: "tos",
          accessKeyId: "AKLTtest",
          endpoint: "https://tos-s3-cn-beijing.volces.com",
          region: "",
        }),
      }),
      { params: Promise.resolve({ id: "p1" }) }
    );
    expect(switchRes.status).toBe(200);
    expect(prisma.provider.update).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: expect.objectContaining({
        type: "tos",
        forcePathStyle: false,
        disableChunked: false,
      }),
    });

    vi.mocked(prisma.provider.update).mockClear();
    vi.mocked(prisma.provider.findUnique).mockResolvedValueOnce({
      type: "tos",
      endpoint: "https://tos-s3-cn-beijing.volces.com",
    } as never);

    const keepRes = await updateProvider(
      new Request("http://localhost/api/providers/p1", {
        method: "PUT",
        body: JSON.stringify({
          name: "火山云节点重命名",
          type: "tos",
          accessKeyId: "AKLTtest",
          endpoint: "https://tos-s3-cn-beijing.volces.com",
          region: "cn-beijing",
        }),
      }),
      { params: Promise.resolve({ id: "p1" }) }
    );
    expect(keepRes.status).toBe(200);
    const updateCallData = vi.mocked(prisma.provider.update).mock.calls[0]?.[0]?.data as Record<string, unknown>;
    expect(updateCallData).not.toHaveProperty("forcePathStyle");
    expect(updateCallData).not.toHaveProperty("disableChunked");
  });

  it("PUT 支持 tos 切换至 custom/oss 的默认值重算、显式布尔覆盖及异常拦截（404 / 空 type / 缺 Endpoint）", async () => {
    // 1. 不存在返回 404
    vi.mocked(prisma.provider.findUnique).mockResolvedValueOnce(null);
    const notFoundRes = await updateProvider(
      new Request("http://localhost/api/providers/missing", {
        method: "PUT",
        body: JSON.stringify({ name: "x", type: "tos" }),
      }),
      { params: Promise.resolve({ id: "missing" }) }
    );
    expect(notFoundRes.status).toBe(404);

    // 2. 空字符串 type 返回 400，防止绕过已有 tos Endpoint 校验
    vi.mocked(prisma.provider.findUnique).mockResolvedValueOnce({
      type: "tos",
      endpoint: "https://tos-s3-cn-beijing.volces.com",
    } as never);
    const emptyTypeRes = await updateProvider(
      new Request("http://localhost/api/providers/p1", {
        method: "PUT",
        body: JSON.stringify({ name: "x", type: "  ", endpoint: "" }),
      }),
      { params: Promise.resolve({ id: "p1" }) }
    );
    expect(emptyTypeRes.status).toBe(400);

    // 3. 切换为 tos 但缺失 Endpoint 返回 400
    vi.mocked(prisma.provider.findUnique).mockResolvedValueOnce({
      type: "s3",
      endpoint: null,
    } as never);
    const missingEndpointRes = await updateProvider(
      new Request("http://localhost/api/providers/p1", {
        method: "PUT",
        body: JSON.stringify({ name: "切火山云", type: "tos", accessKeyId: "AKLT", endpoint: "" }),
      }),
      { params: Promise.resolve({ id: "p1" }) }
    );
    expect(missingEndpointRes.status).toBe(400);

    // 4. 从 tos 切换为 custom（带 Endpoint）重算 forcePathStyle: true, disableChunked: false
    vi.mocked(prisma.provider.findUnique).mockResolvedValueOnce({
      type: "tos",
      endpoint: "https://tos-s3-cn-beijing.volces.com",
    } as never);
    const toCustomRes = await updateProvider(
      new Request("http://localhost/api/providers/p1", {
        method: "PUT",
        body: JSON.stringify({
          name: "MinIO",
          type: "custom",
          accessKeyId: "minio",
          endpoint: "https://minio.example.com:9000",
        }),
      }),
      { params: Promise.resolve({ id: "p1" }) }
    );
    expect(toCustomRes.status).toBe(200);
    expect(prisma.provider.update).toHaveBeenLastCalledWith({
      where: { id: "p1" },
      data: expect.objectContaining({
        type: "custom",
        forcePathStyle: true,
        disableChunked: false,
      }),
    });

    // 5. 从 tos 切换为 oss 重算 forcePathStyle: false, disableChunked: true
    vi.mocked(prisma.provider.findUnique).mockResolvedValueOnce({
      type: "tos",
      endpoint: "https://tos-s3-cn-beijing.volces.com",
    } as never);
    const toOssRes = await updateProvider(
      new Request("http://localhost/api/providers/p1", {
        method: "PUT",
        body: JSON.stringify({
          name: "OSS",
          type: "oss",
          accessKeyId: "oss-ak",
          endpoint: "https://oss-cn-hangzhou.aliyuncs.com",
        }),
      }),
      { params: Promise.resolve({ id: "p1" }) }
    );
    expect(toOssRes.status).toBe(200);
    expect(prisma.provider.update).toHaveBeenLastCalledWith({
      where: { id: "p1" },
      data: expect.objectContaining({
        type: "oss",
        forcePathStyle: false,
        disableChunked: true,
      }),
    });

    // 6. 显式传入 forcePathStyle / disableChunked 时优先尊重显式值
    vi.mocked(prisma.provider.findUnique).mockResolvedValueOnce({
      type: "s3",
      endpoint: null,
    } as never);
    const explicitRes = await updateProvider(
      new Request("http://localhost/api/providers/p1", {
        method: "PUT",
        body: JSON.stringify({
          name: "自定义TOS网关",
          type: "tos",
          accessKeyId: "AKLT",
          endpoint: "https://tos-gateway.example.com",
          forcePathStyle: true,
          disableChunked: true,
        }),
      }),
      { params: Promise.resolve({ id: "p1" }) }
    );
    expect(explicitRes.status).toBe(200);
    expect(prisma.provider.update).toHaveBeenLastCalledWith({
      where: { id: "p1" },
      data: expect.objectContaining({
        type: "tos",
        forcePathStyle: true,
        disableChunked: true,
      }),
    });
  });

  it("测试连接对火山云 TOS 自动推断 Region 并启用虚拟主机寻址，且拦截空或原生域名", async () => {
    const emptyRes = await testConnection(
      new Request("http://localhost/api/providers/test-connection", {
        method: "POST",
        body: JSON.stringify({
          type: "tos",
          accessKeyId: "AKLTtest",
          secretAccessKey: "secret",
          endpoint: "",
        }),
      })
    );
    expect(emptyRes.status).toBe(400);

    const nativeRes = await testConnection(
      new Request("http://localhost/api/providers/test-connection", {
        method: "POST",
        body: JSON.stringify({
          type: "tos",
          accessKeyId: "AKLTtest",
          secretAccessKey: "secret",
          endpoint: "https://tos-cn-shanghai.volces.com",
        }),
      })
    );
    expect(nativeRes.status).toBe(400);
    expect(listBucketsMock).not.toHaveBeenCalled();

    listBucketsMock.mockResolvedValueOnce(["tos-bucket-1"]);

    const res = await testConnection(
      new Request("http://localhost/api/providers/test-connection", {
        method: "POST",
        body: JSON.stringify({
          type: "tos",
          accessKeyId: "AKLTtest",
          secretAccessKey: "secret",
          endpoint: "https://tos-s3-cn-shanghai.volces.com",
          region: "",
        }),
      })
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ buckets: ["tos-bucket-1"] });
    expect(s3ClientConfigs[0]).toEqual(
      expect.objectContaining({
        region: "cn-shanghai",
        endpoint: "https://tos-s3-cn-shanghai.volces.com",
        forcePathStyle: false,
        requestChecksumCalculation: "WHEN_REQUIRED",
      })
    );
  });
});
