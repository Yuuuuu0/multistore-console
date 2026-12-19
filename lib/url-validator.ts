import { NextResponse } from "next/server";
import {
  normalizeEndpointInput,
  parseVolcengineTosEndpoint,
} from "./endpoint-utils";

export { normalizeEndpointInput, parseVolcengineTosEndpoint };

/**
 * SSRF 防护：校验用户提供的 S3 Endpoint 是否安全
 * 阻止指向内部网络的请求
 */

/** 私有 IP 范围（RFC 1918 + 特殊地址） */
const PRIVATE_IP_PATTERNS = [
  /^127\./,                          // Loopback
  /^10\./,                           // RFC 1918 Class A
  /^172\.(1[6-9]|2[0-9]|3[0-1])\./, // RFC 1918 Class B
  /^192\.168\./,                     // RFC 1918 Class C
  /^169\.254\./,                     // Link-local
  /^0\./,                            // 0.0.0.0/8
  /^100\.(6[4-9]|[7-9]\d|1[0-2]\d)\./, // Carrier-grade NAT (100.64/10)
  /^198\.1[89]\./,                   // Benchmark testing
  /^::1$/,                           // IPv6 loopback
  /^fc00:/i,                         // IPv6 unique local
  /^fe80:/i,                         // IPv6 link-local
];

/** 被禁止的主机名 */
const BLOCKED_HOSTNAMES = [
  "localhost",
  "metadata.google.internal",          // GCP 元数据服务
  "metadata.internal",
];

/**
 * 检查 IP 地址是否为私有/内部地址
 */
function isPrivateIP(ip: string): boolean {
  return PRIVATE_IP_PATTERNS.some((pattern) => pattern.test(ip));
}

/**
 * 校验 S3 Endpoint URL 是否安全
 * 返回 null 表示安全，返回错误信息表示不安全
 */
export function validateEndpoint(endpoint: string): string | null {
  if (!endpoint) return null; // 空 endpoint 使用默认（如 AWS），安全

  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return "无效的 Endpoint URL 格式";
  }

  const hostname = url.hostname.toLowerCase();

  // 检查被禁止的主机名
  if (BLOCKED_HOSTNAMES.includes(hostname)) {
    return `不允许的 Endpoint 地址: ${hostname}`;
  }

  // 检查 IP 地址是否为私有
  if (isPrivateIP(hostname)) {
    return `不允许的内部网络地址: ${hostname}`;
  }

  // 检查协议
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return `不允许的协议: ${url.protocol}，仅支持 http/https`;
  }

  // 校验火山云 TOS 域名形态：拦截原生协议域名及误填带桶名前缀的访问域名
  const tosParsed = parseVolcengineTosEndpoint(endpoint);
  if (tosParsed) {
    if (tosParsed.wasNativeDomain && tosParsed.extractedBucket) {
      return `火山云 TOS 请使用地域 S3 兼容 Endpoint（如 ${tosParsed.endpoint}），不要填写原生桶域名（存储桶 "${tosParsed.extractedBucket}" 请在下方存储桶中添加）`;
    }
    if (tosParsed.wasNativeDomain) {
      return `火山云 TOS 请使用 S3 兼容 Endpoint（如 ${tosParsed.endpoint}），而非原生协议域名`;
    }
    if (tosParsed.extractedBucket) {
      return `火山云 TOS Endpoint 请填写地域域名 ${tosParsed.endpoint}，不要带存储桶名前缀 "${tosParsed.extractedBucket}."（存储桶请在下方单独添加）`;
    }
  }

  return null;
}

/**
 * 用于 API Route 的 endpoint 校验
 * 返回 null 表示安全，返回 NextResponse 表示被拒绝
 */
export function checkEndpoint(endpoint: string): NextResponse | null {
  const error = validateEndpoint(endpoint);
  if (error) {
    return NextResponse.json({ error }, { status: 400 });
  }
  return null;
}

/**
 * 结合存储商类型校验 Endpoint（含非字符串类型拦截、协议必填项与 SSRF 安全检查）
 * 返回 null 表示通过，返回错误信息表示不合法
 */
export function validateProviderEndpoint(
  type?: unknown,
  endpoint?: unknown
): string | null {
  if (endpoint !== undefined && endpoint !== null && typeof endpoint !== "string") {
    return "无效的 Endpoint URL 格式";
  }
  const normalized = normalizeEndpointInput(endpoint);
  if (type === "tos" && !normalized) {
    return "火山云 TOS 必须填写 S3 兼容 Endpoint（如 https://tos-s3-cn-beijing.volces.com）";
  }
  return validateEndpoint(normalized);
}

/**
 * 用于 API Route 的存储商 Endpoint 校验
 * 返回 null 表示通过，返回 400 NextResponse 表示被拒绝
 */
export function checkProviderEndpoint(
  type?: unknown,
  endpoint?: unknown
): NextResponse | null {
  const error = validateProviderEndpoint(type, endpoint);
  if (error) {
    return NextResponse.json({ error }, { status: 400 });
  }
  return null;
}
