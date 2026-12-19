import { requireSession } from "@/lib/api-auth";
import { logAudit } from "@/lib/audit";
import { checkRateLimit, RATE_LIMIT_PRESETS } from "@/lib/rate-limit";
import { toErrorMessage } from "@/lib/errors";
import { S3Client } from "@aws-sdk/client-s3";
import { StorageAdapter } from "@/lib/storage/adapter";
import {
  inferRegionFromEndpoint,
  isNoSuchBucketError,
  isPermissionAccessDenied,
  isSignatureMismatchError,
  usesVirtualHostedStyleByDefault,
} from "@/lib/storage/client";
import { checkProviderEndpoint, normalizeEndpointInput } from "@/lib/url-validator";
import { NextResponse } from "next/server";

const MAX_TEST_BUCKETS = 20;

/** 清洗并去重待探测的指定存储桶名称列表。 */
function sanitizeBucketNames(buckets: unknown): string[] {
  if (!Array.isArray(buckets)) return [];
  return Array.from(
    new Set(
      buckets
        .filter((b): b is string => typeof b === "string")
        .map((b) => b.trim().replace(/^s3:\/\//i, "").replace(/^\/+|\/+$/g, ""))
        .filter(Boolean)
    )
  );
}

export async function POST(req: Request) {
  const [session, authError] = await requireSession();
  if (authError) return authError;

  const limited = checkRateLimit(req, "test-connection", RATE_LIMIT_PRESETS.sensitive);
  if (limited) return limited;

  let client: S3Client | null = null;
  try {
    const { type, accessKeyId, secretAccessKey, endpoint, region, buckets } = await req.json();

    const normalizedType = typeof type === "string" ? type.trim() : "";
    const normalizedAccessKeyId = typeof accessKeyId === "string" ? accessKeyId.trim() : "";
    const normalizedSecretAccessKey = typeof secretAccessKey === "string" ? secretAccessKey.trim() : "";

    if (!normalizedAccessKeyId || !normalizedSecretAccessKey) {
      return NextResponse.json({ error: "缺少必填字段" }, { status: 400 });
    }

    if (
      (endpoint !== undefined && endpoint !== null && typeof endpoint !== "string") ||
      (region !== undefined && region !== null && typeof region !== "string")
    ) {
      return NextResponse.json({ error: "Endpoint 或 Region 参数格式无效" }, { status: 400 });
    }

    const normalizedEndpoint = typeof endpoint === "string" ? normalizeEndpointInput(endpoint) : undefined;
    const normalizedRegion = typeof region === "string" ? region.trim() : undefined;
    const candidateBuckets = sanitizeBucketNames(buckets);

    if (candidateBuckets.length > MAX_TEST_BUCKETS) {
      return NextResponse.json(
        { error: `单次连接测试最多支持验证 ${MAX_TEST_BUCKETS} 个存储桶` },
        { status: 400 }
      );
    }

    const endpointError = checkProviderEndpoint(normalizedType, normalizedEndpoint);
    if (endpointError) return endpointError;

    // 对于 OSS / TOS，支持从 endpoint 自动提取 region
    const finalRegion = normalizedRegion || inferRegionFromEndpoint(normalizedEndpoint) || "us-east-1";

    // 创建临时客户端测试连接（使用明文密钥）
    client = new S3Client({
      region: finalRegion,
      endpoint: normalizedEndpoint || undefined,
      forcePathStyle: usesVirtualHostedStyleByDefault(normalizedType) ? false : !!normalizedEndpoint,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      credentials: {
        accessKeyId: normalizedAccessKeyId,
        secretAccessKey: normalizedSecretAccessKey,
      },
    });

    if (normalizedType === "oss") {
      client.middlewareStack.add(
        (next) => async (args) => {
          const r = args.request as { headers?: Record<string, string> };
          const encoding = r?.headers?.["content-encoding"];
          if (typeof encoding === "string" && encoding.includes("aws-chunked")) {
            throw new Error("当前 Provider 禁用 aws-chunked");
          }
          return next(args);
        },
        { step: "finalizeRequest", name: "disableChunkedGuard" }
      );
    }

    const adapter = new StorageAdapter(client);

    try {
      const listedBuckets = await adapter.listBuckets();
      await logAudit({
        action: "PROVIDER_TEST_CONNECTION",
        description: `测试连接 (${normalizedType}, ${normalizedEndpoint || "default"})`,
        userId: session.user.id,
        username: session.user.name || "unknown",
        req,
        metadata: { type: normalizedType, endpoint: normalizedEndpoint, verifiedBy: "listBuckets" },
      });
      return NextResponse.json({ buckets: listedBuckets, verifiedBy: "listBuckets" });
    } catch (listErr: unknown) {
      if (isSignatureMismatchError(listErr) && normalizedType === "tos") {
        return NextResponse.json(
          {
            error:
              "签名校验不匹配（SignatureDoesNotMatch）：火山云 TOS 请直接填写控制台原始 Secret Access Key（不要做 Base64 解码），并核对 AK/SK 是否成对以及服务器时间是否同步。",
          },
          { status: 403 }
        );
      }

      if (!isPermissionAccessDenied(listErr)) {
        throw listErr;
      }

      // 全局 ListBuckets 被 IAM 拒绝时：若已填写具体桶名，则降级对指定桶逐个做单桶连接探测
      if (candidateBuckets.length === 0) {
        return NextResponse.json(
          {
            error:
              "AK/SK 签名验证已通过，但该账号无全局列举存储桶（ListBuckets）权限。请在下方「手动输入存储桶名称」添加桶名后重新测试或直接保存；若子账号尚未授权任何存储桶，请先在云控制台 IAM 或桶策略中授权。",
            code: "LIST_BUCKETS_DENIED",
          },
          { status: 403 }
        );
      }

      for (const bucketName of candidateBuckets) {
        try {
          await adapter.listObjects(bucketName, "", "/");
        } catch (bucketErr: unknown) {
          if (isNoSuchBucketError(bucketErr)) {
            return NextResponse.json(
              { error: `存储桶 "${bucketName}" 不存在，请检查桶名拼写与 Endpoint 所属地域是否一致` },
              { status: 404 }
            );
          }
          if (isPermissionAccessDenied(bucketErr)) {
            return NextResponse.json(
              {
                error: `AK/SK 签名验证已通过，但访问存储桶 "${bucketName}" 仍被拒绝（Access Denied）。请前往云控制台检查该子账号的 IAM 策略或该桶的桶策略（火山云需授予 tos:ListBucket、tos:GetObject、tos:PutObject 权限）。`,
                code: "BUCKET_ACCESS_DENIED",
              },
              { status: 403 }
            );
          }
          throw bucketErr;
        }
      }

      await logAudit({
        action: "PROVIDER_TEST_CONNECTION",
        description: `单桶测试连接 (${normalizedType}, ${candidateBuckets.join(",")})`,
        userId: session.user.id,
        username: session.user.name || "unknown",
        req,
        metadata: {
          type: normalizedType,
          endpoint: normalizedEndpoint,
          verifiedBy: "bucket",
          buckets: candidateBuckets,
        },
      });

      return NextResponse.json({
        buckets: candidateBuckets,
        verifiedBy: "bucket",
        message: "当前凭证无全局列桶权限，已通过所选存储桶验证连接可用",
      });
    }
  } catch (e: unknown) {
    console.error("[test-connection] 错误:", e);
    return NextResponse.json({ error: toErrorMessage(e) || "连接测试失败" }, { status: 500 });
  } finally {
    client?.destroy?.();
  }
}
