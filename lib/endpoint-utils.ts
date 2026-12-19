/**
 * 归一化用户输入的 Endpoint 字符串：去除首尾空白，对裸域名自动补全 https:// 并清理末尾多余斜杠
 */
export function normalizeEndpointInput(endpoint?: string | null): string {
  if (typeof endpoint !== "string") return "";
  const trimmed = endpoint.trim();
  if (!trimmed) return "";
  const withScheme =
    !/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) &&
    /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/.*)?$/i.test(trimmed)
      ? `https://${trimmed}`
      : trimmed;
  return withScheme.replace(/\/+$/, "");
}

/**
 * 解析并拆分用户输入的存储桶名称字符串（支持逗号、中文逗号、空白分隔及 s3:// 前缀清理）
 */
export function parseBucketInputList(raw?: string | null): string[] {
  if (typeof raw !== "string") return [];
  return Array.from(
    new Set(
      raw
        .split(/[,，\s]+/)
        .map((b) => b.trim().replace(/^s3:\/\//i, "").replace(/^\/+|\/+$/g, ""))
        .filter(Boolean)
    )
  );
}

/**
 * 解析火山云 TOS 各种粘贴域名形态（原生地域域名、原生桶域名、S3 桶域名、S3 地域域名）
 * 若属于火山云域名则返回归一化后的 S3 地域 Endpoint 及可能附带的桶名，否则返回 null
 */
export function parseVolcengineTosEndpoint(rawEndpoint?: string | null): {
  endpoint: string;
  region: string;
  extractedBucket?: string;
  wasNativeDomain: boolean;
} | null {
  const normalized = normalizeEndpointInput(rawEndpoint);
  if (!normalized) return null;
  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;

  const hostname = url.hostname.toLowerCase();
  const portSuffix = url.port ? `:${url.port}` : "";

  // 1. 标准 S3 地域域名：tos-s3-{region}.volces.com
  const s3RegionalMatch = hostname.match(
    /^tos-s3-([a-z0-9-]+)\.(i?(?:volces|bytepluses)\.com)$/
  );
  if (s3RegionalMatch) {
    return {
      endpoint: `${url.protocol}//tos-s3-${s3RegionalMatch[1]}.${s3RegionalMatch[2]}${portSuffix}`,
      region: s3RegionalMatch[1],
      wasNativeDomain: false,
    };
  }

  // 2. S3 桶域名：{bucket}.tos-s3-{region}.volces.com
  const s3BucketMatch = hostname.match(
    /^([a-z0-9][a-z0-9.-]*)\.tos-s3-([a-z0-9-]+)\.(i?(?:volces|bytepluses)\.com)$/
  );
  if (s3BucketMatch) {
    return {
      endpoint: `${url.protocol}//tos-s3-${s3BucketMatch[2]}.${s3BucketMatch[3]}${portSuffix}`,
      region: s3BucketMatch[2],
      extractedBucket: s3BucketMatch[1],
      wasNativeDomain: false,
    };
  }

  // 3. 原生地域域名：tos-{region}.volces.com
  const nativeRegionalMatch = hostname.match(
    /^tos-(?!s3-)([a-z0-9-]+)\.(i?(?:volces|bytepluses)\.com)$/
  );
  if (nativeRegionalMatch) {
    return {
      endpoint: `${url.protocol}//tos-s3-${nativeRegionalMatch[1]}.${nativeRegionalMatch[2]}${portSuffix}`,
      region: nativeRegionalMatch[1],
      wasNativeDomain: true,
    };
  }

  // 4. 原生桶域名：{bucket}.tos-{region}.volces.com
  const nativeBucketMatch = hostname.match(
    /^([a-z0-9][a-z0-9.-]*)\.tos-(?!s3-)([a-z0-9-]+)\.(i?(?:volces|bytepluses)\.com)$/
  );
  if (nativeBucketMatch) {
    return {
      endpoint: `${url.protocol}//tos-s3-${nativeBucketMatch[2]}.${nativeBucketMatch[3]}${portSuffix}`,
      region: nativeBucketMatch[2],
      extractedBucket: nativeBucketMatch[1],
      wasNativeDomain: true,
    };
  }

  return null;
}
