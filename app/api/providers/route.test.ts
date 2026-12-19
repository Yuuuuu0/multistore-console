// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireSession } from "@/lib/api-auth";
import { prisma } from "@/lib/db";
import { POST as createProvider } from "./route";
import { PUT as updateProvider } from "./[id]/route";
import { POST as testConnection } from "./test-connection/route";

const s3ClientConfigs: Record<string, unknown>[] = [];
const listBucketsMock = vi.fn();
const listObjectsMock = vi.fn();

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
    listObjects = listObjectsMock;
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
    expect(await res.json()).toEqual({ buckets: ["tos-bucket-1"], verifiedBy: "listBuckets" });
    expect(s3ClientConfigs[0]).toEqual(
      expect.objectContaining({
        region: "cn-shanghai",
        endpoint: "https://tos-s3-cn-shanghai.volces.com",
        forcePathStyle: false,
        requestChecksumCalculation: "WHEN_REQUIRED",
      })
    );
  });

  it("测试连接在全局 ListBuckets 返回 Access Denied 时支持按指定存储桶降级验活，并区分签名错误", async () => {
    const accessDeniedErr = Object.assign(new Error("Access Denied"), {
      name: "AccessDenied",
      $metadata: { httpStatusCode: 403 },
    });

    // 1. 未传存储桶时返回 403 LIST_BUCKETS_DENIED 引导手动填桶名
    listBucketsMock.mockRejectedValueOnce(accessDeniedErr);
    const noBucketRes = await testConnection(
      new Request("http://localhost/api/providers/test-connection", {
        method: "POST",
        body: JSON.stringify({
          type: "tos",
          accessKeyId: " AKLTtest ",
          secretAccessKey: " raw-secret ",
          endpoint: "tos-s3-cn-beijing.volces.com",
          buckets: [],
        }),
      })
    );
    expect(noBucketRes.status).toBe(403);
    expect(await noBucketRes.json()).toEqual(
      expect.objectContaining({ code: "LIST_BUCKETS_DENIED" })
    );

    // 2. 已手动填写存储桶且单桶 ListObjects 成功时返回 200
    listBucketsMock.mockRejectedValueOnce(accessDeniedErr);
    listObjectsMock.mockResolvedValueOnce({ objects: [], prefixes: [] });
    const singleBucketOkRes = await testConnection(
      new Request("http://localhost/api/providers/test-connection", {
        method: "POST",
        body: JSON.stringify({
          type: "tos",
          accessKeyId: "AKLTtest",
          secretAccessKey: "raw-secret",
          endpoint: "https://tos-s3-cn-beijing.volces.com",
          buckets: ["s3://my-tos-bucket/"],
        }),
      })
    );
    expect(singleBucketOkRes.status).toBe(200);
    expect(listObjectsMock).toHaveBeenCalledWith("my-tos-bucket", "", "/");
    expect(await singleBucketOkRes.json()).toEqual(
      expect.objectContaining({
        buckets: ["my-tos-bucket"],
        verifiedBy: "bucket",
      })
    );

    // 3. 单桶也无权限时返回 403 BUCKET_ACCESS_DENIED
    listBucketsMock.mockRejectedValueOnce(accessDeniedErr);
    listObjectsMock.mockRejectedValueOnce(accessDeniedErr);
    const bucketDeniedRes = await testConnection(
      new Request("http://localhost/api/providers/test-connection", {
        method: "POST",
        body: JSON.stringify({
          type: "tos",
          accessKeyId: "AKLTtest",
          secretAccessKey: "raw-secret",
          endpoint: "https://tos-s3-cn-beijing.volces.com",
          buckets: ["my-tos-bucket"],
        }),
      })
    );
    expect(bucketDeniedRes.status).toBe(403);
    expect(await bucketDeniedRes.json()).toEqual(
      expect.objectContaining({ code: "BUCKET_ACCESS_DENIED" })
    );

    // 4. 误做 Base64 解码触发 SignatureDoesNotMatch 时明确提示无需 Base64 解码且不误触发单桶探测
    listObjectsMock.mockClear();
    listBucketsMock.mockRejectedValueOnce(
      Object.assign(
        new Error("The request signature we calculated does not match the signature you provided."),
        { name: "SignatureDoesNotMatch", $metadata: { httpStatusCode: 403 } }
      )
    );
    const sigErrRes = await testConnection(
      new Request("http://localhost/api/providers/test-connection", {
        method: "POST",
        body: JSON.stringify({
          type: "tos",
          accessKeyId: "AKLTtest",
          secretAccessKey: "decoded-wrong-sk",
          endpoint: "https://tos-s3-cn-beijing.volces.com",
          buckets: ["my-tos-bucket"],
        }),
      })
    );
    expect(sigErrRes.status).toBe(403);
    expect((await sigErrRes.json()).error).toContain("不要做 Base64 解码");
    expect(listObjectsMock).not.toHaveBeenCalled();

    // 5. 单桶不存在时返回 404
    listBucketsMock.mockRejectedValueOnce(accessDeniedErr);
    listObjectsMock.mockRejectedValueOnce(
      Object.assign(new Error("The specified bucket does not exist"), {
        name: "NoSuchBucket",
        $metadata: { httpStatusCode: 404 },
      })
    );
    const noBucket404Res = await testConnection(
      new Request("http://localhost/api/providers/test-connection", {
        method: "POST",
        body: JSON.stringify({
          type: "tos",
          accessKeyId: "AKLTtest",
          secretAccessKey: "raw-secret",
          endpoint: "https://tos-s3-cn-beijing.volces.com",
          buckets: ["missing-bucket"],
        }),
      })
    );
    expect(noBucket404Res.status).toBe(404);

    // 6. InvalidAccessKeyId / InvalidToken / ExpiredToken / 非 tos SignatureDoesNotMatch / 普通网关 403 不误判为单桶降级
    listObjectsMock.mockClear();
    for (const err of [
      Object.assign(new Error("The AWS Access Key Id you provided does not exist"), {
        name: "InvalidAccessKeyId",
        $metadata: { httpStatusCode: 403 },
      }),
      Object.assign(new Error("The provided token is malformed or otherwise invalid"), {
        name: "InvalidToken",
        $metadata: { httpStatusCode: 403 },
      }),
      Object.assign(new Error("The provided token has expired"), {
        name: "ExpiredToken",
        $metadata: { httpStatusCode: 403 },
      }),
      Object.assign(new Error("Forbidden"), {
        name: "403",
        $metadata: { httpStatusCode: 403 },
      }),
    ]) {
      listBucketsMock.mockRejectedValueOnce(err);
      const res = await testConnection(
        new Request("http://localhost/api/providers/test-connection", {
          method: "POST",
          body: JSON.stringify({
            type: "s3",
            accessKeyId: "AKIAtest",
            secretAccessKey: "secret",
            buckets: ["b1"],
          }),
        })
      );
      expect(res.status).toBe(500);
    }
    expect(listObjectsMock).not.toHaveBeenCalled();

    // 7. 单次探测桶数超限返回 400
    const tooManyBuckets = Array.from({ length: 21 }, (_, idx) => `b-${idx}`);
    const limitRes = await testConnection(
      new Request("http://localhost/api/providers/test-connection", {
        method: "POST",
        body: JSON.stringify({
          type: "tos",
          accessKeyId: "AKLTtest",
          secretAccessKey: "raw-secret",
          endpoint: "https://tos-s3-cn-beijing.volces.com",
          buckets: tooManyBuckets,
        }),
      })
    );
    expect(limitRes.status).toBe(400);
  });

  it("拦截非字符串 Endpoint 对象防止 SSRF 绕过，并校验字段清洗与空桶更新", async () => {
    const ssrfEndpointObj = {
      protocol: "http:",
      hostname: "169.254.169.254",
      path: "/latest/meta-data/",
    };

    const testConnSsrfRes = await testConnection(
      new Request("http://localhost/api/providers/test-connection", {
        method: "POST",
        body: JSON.stringify({
          type: "s3",
          accessKeyId: "AKIAtest",
          secretAccessKey: "secret",
          endpoint: ssrfEndpointObj,
        }),
      })
    );
    expect(testConnSsrfRes.status).toBe(400);
    expect(s3ClientConfigs).toHaveLength(0);

    const createSsrfRes = await createProvider(
      new Request("http://localhost/api/providers", {
        method: "POST",
        body: JSON.stringify({
          name: "bad",
          type: "s3",
          accessKeyId: "AKIA",
          secretAccessKey: "secret",
          endpoint: ssrfEndpointObj,
        }),
      })
    );
    expect(createSsrfRes.status).toBe(400);

    // 验证 POST 字段 trim、裸域名补全与 buckets 去重清洗
    vi.mocked(prisma.provider.create).mockResolvedValueOnce({
      id: "p-clean",
      name: "清洗节点",
    } as never);
    const cleanCreateRes = await createProvider(
      new Request("http://localhost/api/providers", {
        method: "POST",
        body: JSON.stringify({
          name: " 清洗节点 ",
          type: " tos ",
          accessKeyId: " AKLT123 ",
          secretAccessKey: " sk-raw ",
          endpoint: " tos-s3-cn-beijing.volces.com/ ",
          region: " cn-beijing ",
          buckets: [" s3://demo-a/ ", "/demo-a/", "demo-b", "  "],
        }),
      })
    );
    expect(cleanCreateRes.status).toBe(200);
    expect(prisma.provider.create).toHaveBeenCalledWith({
      data: {
        name: "清洗节点",
        type: "tos",
        accessKeyId: "AKLT123",
        secretAccessKey: "enc:sk-raw",
        endpoint: "https://tos-s3-cn-beijing.volces.com",
        region: "cn-beijing",
        forcePathStyle: false,
        disableChunked: false,
        buckets: {
          create: [{ name: "demo-a" }, { name: "demo-b" }],
        },
      },
    });

    // 验证 PUT 空白名称/AK 拦截与空数组清空 buckets
    vi.mocked(prisma.provider.findUnique).mockResolvedValue({
      type: "tos",
      endpoint: "https://tos-s3-cn-beijing.volces.com",
    } as never);
    const blankNameRes = await updateProvider(
      new Request("http://localhost/api/providers/p1", {
        method: "PUT",
        body: JSON.stringify({ name: "   " }),
      }),
      { params: Promise.resolve({ id: "p1" }) }
    );
    expect(blankNameRes.status).toBe(400);

    const blankAkRes = await updateProvider(
      new Request("http://localhost/api/providers/p1", {
        method: "PUT",
        body: JSON.stringify({ accessKeyId: "   " }),
      }),
      { params: Promise.resolve({ id: "p1" }) }
    );
    expect(blankAkRes.status).toBe(400);

    const clearBucketsRes = await updateProvider(
      new Request("http://localhost/api/providers/p1", {
        method: "PUT",
        body: JSON.stringify({
          name: "保留节点",
          buckets: [],
        }),
      }),
      { params: Promise.resolve({ id: "p1" }) }
    );
    expect(clearBucketsRes.status).toBe(200);
    expect(prisma.bucket.deleteMany).toHaveBeenCalledWith({ where: { providerId: "p1" } });
    expect(prisma.bucket.createMany).not.toHaveBeenCalled();
  });
});
