// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireSession } from "@/lib/api-auth";
import { prisma } from "@/lib/db";
import { getStorageAdapter } from "@/lib/storage";
import { GET } from "./route";

vi.mock("@/lib/api-auth", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prisma: {
    bucket: {
      findMany: vi.fn(),
    },
  },
}));
vi.mock("@/lib/storage", () => ({ getStorageAdapter: vi.fn() }));

const listBucketsMock = vi.fn();
const context = { params: Promise.resolve({ providerId: "p1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireSession).mockResolvedValue([
    { user: { id: "u1" }, expires: "", requirePasswordChange: false },
    null,
  ]);
  vi.mocked(getStorageAdapter).mockResolvedValue({
    listBuckets: listBucketsMock,
  } as unknown as Awaited<ReturnType<typeof getStorageAdapter>>);
});

describe("GET /api/fs/[providerId]/buckets", () => {
  it("全局 listBuckets 成功时直接返回远端桶列表", async () => {
    listBucketsMock.mockResolvedValueOnce(["b1", "b2"]);
    const res = await GET(new Request("http://localhost/api/fs/p1/buckets"), context);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ buckets: ["b1", "b2"] });
    expect(prisma.bucket.findMany).not.toHaveBeenCalled();
  });

  it("仅在权限类 AccessDenied 时回退返回数据库已配置的存储桶", async () => {
    listBucketsMock.mockRejectedValueOnce(
      Object.assign(new Error("Access Denied"), {
        name: "AccessDenied",
        $metadata: { httpStatusCode: 403 },
      })
    );
    vi.mocked(prisma.bucket.findMany).mockResolvedValueOnce([
      { name: "manual-bucket" },
    ] as never);

    const res = await GET(new Request("http://localhost/api/fs/p1/buckets"), context);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ buckets: ["manual-bucket"] });
  });

  it("签名错误或凭证失效时不回退旧桶列表并返回 500", async () => {
    listBucketsMock.mockRejectedValueOnce(
      Object.assign(new Error("The request signature we calculated does not match"), {
        name: "SignatureDoesNotMatch",
        $metadata: { httpStatusCode: 403 },
      })
    );

    const res = await GET(new Request("http://localhost/api/fs/p1/buckets"), context);
    expect(res.status).toBe(500);
    expect(prisma.bucket.findMany).not.toHaveBeenCalled();
  });
});
