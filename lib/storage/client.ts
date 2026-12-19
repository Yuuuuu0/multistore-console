import { S3Client } from "@aws-sdk/client-s3";
import { createHash } from "crypto";
import { decrypt } from "@/lib/crypto";

export type ProviderConfig = {
  accessKeyId: string;
  secretAccessKey: string;
  endpoint?: string | null;
  region?: string | null;
  forcePathStyle?: boolean | null;
  disableChunked?: boolean | null;
};

/** 从已知云厂商 Endpoint（阿里云 OSS、火山云 TOS）推断小写 Region；无法推断时返回 null。 */
export function inferRegionFromEndpoint(endpoint?: string | null): string | null {
  const trimmed = typeof endpoint === "string" ? endpoint.trim() : "";
  if (!trimmed) return null;

  let target = trimmed.toLowerCase();
  try {
    target = new URL(trimmed).hostname.toLowerCase();
  } catch {
    // 非完整 URL 时回退对小写原串匹配
  }

  // 匹配阿里云 OSS：https://oss-cn-beijing.aliyuncs.com
  const ossRegionMatch = target.match(/(?:^|\/\/|\.)oss-([a-z0-9-]+)\.aliyuncs/);
  if (ossRegionMatch) {
    return ossRegionMatch[1].toLowerCase();
  }
  // 匹配火山云 TOS S3 兼容域名：https://tos-s3-cn-beijing.volces.com（含内网 ivolces 与国际站 bytepluses）
  const tosRegionMatch = target.match(
    /(?:^|\/\/|\.)tos-s3-([a-z0-9-]+)\.i?(?:volces|bytepluses)\.com(?=$|[:/?#])/
  );
  if (tosRegionMatch) {
    return tosRegionMatch[1].toLowerCase();
  }
  return null;
}

/** 判断指定存储商类型默认是否使用虚拟主机寻址（forcePathStyle = false）。 */
export function usesVirtualHostedStyleByDefault(type?: string | null): boolean {
  return type === "oss" || type === "cos" || type === "tos";
}

/** 判断 S3 错误是否为签名已通过后的 IAM/桶策略权限拒绝（严格排除 AK 无效、签名错误、Token 失效及普通网关 403）。 */
export function isPermissionAccessDenied(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = String((error as { Code?: unknown }).Code ?? "");
  const name = String((error as { name?: unknown }).name ?? "");
  const message = error instanceof Error ? error.message : String(error);
  const combined = `${code} ${name} ${message}`;

  if (
    /SignatureDoesNotMatch|InvalidAccessKeyId|InvalidToken|ExpiredToken|IncompleteSignature|AuthorizationHeaderMalformed|Signature/i.test(
      combined
    )
  ) {
    return false;
  }

  if (/^(403|Forbidden|UnknownError)$/i.test(code || name) && !/Access\s*Denied/i.test(message)) {
    return false;
  }

  const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
  return (
    /\b(AccessDenied|AccessForbidden|AllAccessDisabled)\b/i.test(`${code} ${name}`) ||
    (status === 403 && /\bAccess\s*Denied\b/i.test(message))
  );
}

/** 判断 S3 错误是否为指定存储桶不存在（404 / NoSuchBucket）。 */
export function isNoSuchBucketError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = String((error as { Code?: unknown }).Code ?? "");
  const name = String((error as { name?: unknown }).name ?? "");
  const message = error instanceof Error ? error.message : String(error);
  const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
  return status === 404 || /\b(NoSuchBucket|NotFound)\b/i.test(`${code} ${name} ${message}`);
}

/** 判断 S3 错误是否为签名计算不匹配（SignatureDoesNotMatch）。 */
export function isSignatureMismatchError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = String((error as { Code?: unknown }).Code ?? "");
  const name = String((error as { name?: unknown }).name ?? "");
  const message = error instanceof Error ? error.message : String(error);
  return /SignatureDoesNotMatch|request signature we calculated does not match/i.test(
    `${code} ${name} ${message}`
  );
}

/** 根据已保存的 endpoint 和地址方式创建 S3 兼容客户端。 */
export function createS3Client(config: ProviderConfig): S3Client {
  const region = config.region || inferRegionFromEndpoint(config.endpoint) || "us-east-1";

  const client = new S3Client({
    region,
    endpoint: config.endpoint || undefined,
    forcePathStyle: config.forcePathStyle ?? !!config.endpoint,
    // 无 body 预签名不能带空内容的 CRC32；兼容服务也可能不支持 aws-chunked。
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: decrypt(config.secretAccessKey),
    },
  });

  // 为带 body 的请求自动添加 Content-MD5（OSS 等厂商对 DeleteObjects 强制要求）
  client.middlewareStack.add(
    (next) => async (args) => {
      const req = args.request as { body?: string | Uint8Array; headers?: Record<string, string> };
      if ((typeof req?.body === "string" || req?.body instanceof Uint8Array) && req.headers && !req.headers["content-md5"]) {
        const body = typeof req.body === "string" ? Buffer.from(req.body) : req.body;
        req.headers["content-md5"] = createHash("md5").update(body).digest("base64");
      }
      return next(args);
    },
    { step: "build", name: "addContentMD5" }
  );

  // 部分 S3 兼容厂商（如 OSS）不支持 aws-chunked；通过 guard 防止误发该类请求
  if (config.disableChunked) {
    client.middlewareStack.add(
      (next) => async (args) => {
        const req = args.request as { headers?: Record<string, string> };
        const encoding = req?.headers?.["content-encoding"];
        if (typeof encoding === "string" && encoding.includes("aws-chunked")) {
          throw new Error("当前 Provider 禁用 aws-chunked：请使用 presigned PUT 或 multipart 上传");
        }
        return next(args);
      },
      { step: "finalizeRequest", name: "disableChunkedGuard" }
    );
  }

  return client;
}
