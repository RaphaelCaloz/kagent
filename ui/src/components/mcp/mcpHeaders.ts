import type { ConfigMapEntry, SecretMaterial, ValueRef } from "@/api";
import { isValidObjectName, OBJECT_NAME_HINT } from "@/components/common/resourceName";

export const MAX_MCP_HEADERS = 64;

export type HeaderSource =
  | { type: "Literal"; value: string }
  | { type: "Secret" | "ConfigMap"; name: string; key: string }
  | { type: "NewSecret"; secretId: number; keyId: number }
  | ({ type: "NewConfigMap" } & ConfigMapEntry);

export interface McpHeader {
  id: number;
  name: string;
  source: HeaderSource;
}

interface DraftKey {
  id: number;
  key: string;
  value: string;
}

export interface DraftSecret {
  id: number;
  name: string;
  keys: DraftKey[];
}

export interface McpHeaders {
  rows: McpHeader[];
  secrets: DraftSecret[];
}

type HeaderField = "name" | "value" | "resource" | "key";
export type McpHeaderField = `header-${number}-${HeaderField}` | "headers";

export function headerField(id: number, field: HeaderField): McpHeaderField {
  return `header-${id}-${field}`;
}

export function draftEntry(headers: McpHeaders, source: Extract<HeaderSource, { type: "NewSecret" }>) {
  const secret = headers.secrets.find(({ id }) => id === source.secretId);
  const entry = secret?.keys.find(({ id }) => id === source.keyId);
  if (!secret || !entry) throw new Error("Header refers to a missing draft Secret key.");
  return { secret, entry, name: secret.name, key: entry.key };
}

/** Remove draft keys when their last header is removed or switches sources. */
export function retainReferencedKeys(headers: McpHeaders): McpHeaders {
  const usedKeys = new Set(headers.rows.flatMap(({ source }) => source.type === "NewSecret" ? [source.keyId] : []));
  return {
    rows: headers.rows,
    secrets: headers.secrets
      .map((secret) => ({ ...secret, keys: secret.keys.filter(({ id }) => usedKeys.has(id)) }))
      .filter(({ keys }) => keys.length > 0),
  };
}

const HTTP_HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const SECRET_HEADER_RESTRICTIONS = new Set([
  "host", "connection", "content-length", "transfer-encoding", "te", "trailer", "upgrade",
  "keep-alive", "proxy-authorization", "proxy-authenticate", "cookie",
]);

function validKey(key: string): boolean {
  return key.length <= 253 && /^[-._a-zA-Z0-9]+$/.test(key) && key !== "." && !key.startsWith("..");
}

export function validateMcpHeaders(headers: McpHeaders) {
  const issues: { field: McpHeaderField; message: string }[] = [];
  if (headers.rows.length > MAX_MCP_HEADERS) {
    issues.push({ field: "headers", message: `You can add up to ${MAX_MCP_HEADERS} headers.` });
  }

  const newConfigMaps = new Map<string, Map<string, number>>();
  for (const { id, source } of headers.rows) {
    if (source.type !== "NewConfigMap") continue;
    const name = source.name.trim();
    const key = source.key.trim();
    const keys = newConfigMaps.get(name) ?? new Map<string, number>();
    if (!keys.has(key)) keys.set(key, id);
    newConfigMaps.set(name, keys);
  }

  const names = new Set<string>();
  for (const { id, name, source } of headers.rows) {
    const issue = (field: HeaderField, message: string) => issues.push({ field: headerField(id, field), message });
    const normalizedName = name.trim();
    const lowerName = normalizedName.toLowerCase();
    if (!normalizedName) issue("name", "Enter a header name.");
    else if (normalizedName.length > 256 || !HTTP_HEADER_NAME.test(normalizedName)) {
      issue("name", "Enter a valid HTTP header name of up to 256 characters.");
    } else if (names.has(lowerName)) issue("name", "This header name is already in use.");
    else if ((source.type === "Secret" || source.type === "NewSecret") && SECRET_HEADER_RESTRICTIONS.has(lowerName)) {
      issue("name", "This header cannot use a Secret.");
    }
    names.add(lowerName);

    if (source.type === "Literal") {
      if (!source.value) issue("value", "Enter a header value.");
      continue;
    }

    const reference = source.type === "NewSecret" ? draftEntry(headers, source) : source;
    const draft = "secret" in reference ? reference : undefined;
    const resourceName = reference.name.trim();
    const key = reference.key.trim();
    const kind = source.type === "ConfigMap" || source.type === "NewConfigMap" ? "ConfigMap" : "Secret";
    if (!resourceName) issue("resource", `Enter the ${kind} name.`);
    else if (!isValidObjectName(resourceName)) issue("resource", OBJECT_NAME_HINT);
    else if (draft && headers.secrets.some((secret) => secret.id !== draft.secret.id && secret.name.trim() === resourceName)) {
      issue("resource", "This Secret is already being created in the form. Use the Secret from this form or enter a different name.");
    } else if (source.type === "Secret" && headers.secrets.some((secret) => secret.name.trim() === resourceName)) {
      issue("resource", "This Secret is being created in the form. Switch to Create secret and use the Secret from this form.");
    }

    if (!key) issue("key", `Enter the key in the ${kind}.`);
    else if (!validKey(key)) issue("key", "Enter a valid key using letters, numbers, hyphens, underscores or dots.");
    else if (draft?.secret.keys.some((entry) => entry.id !== draft.entry.id && entry.key.trim() === key)) {
      issue("key", "This key is already defined. Select the existing draft key or enter a different key.");
    } else if (source.type === "NewConfigMap" && resourceName && newConfigMaps.get(resourceName)?.get(key) !== id) {
      issue("key", "This key is already defined for this ConfigMap.");
    } else if (source.type === "ConfigMap" && newConfigMaps.has(resourceName) && !newConfigMaps.get(resourceName)?.has(key)) {
      issue("key", "This key is missing from the ConfigMap being created in this form.");
    }

    if (draft && !draft.entry.value) issue("value", "Enter the value to store in the Secret.");
    if (source.type === "NewConfigMap" && !source.value) issue("value", "Enter the value to store in the ConfigMap.");
  }
  return issues;
}

export function toHeaderRequest(headers: McpHeaders) {
  const materials = new Map<number, SecretMaterial>();
  const configMapEntries: ConfigMapEntry[] = [];
  const headersFrom = headers.rows.map(({ name: rawName, source }): ValueRef => {
    const name = rawName.trim();
    if (source.type === "Literal") return { name, value: source.value };
    if (source.type === "NewSecret") {
      const { secret, entry } = draftEntry(headers, source);
      const secretName = secret.name.trim();
      const key = entry.key.trim();
      materials.set(entry.id, { name: secretName, key, value: entry.value });
      return { name, valueFrom: { type: "Secret", name: secretName, key } };
    }
    const resourceName = source.name.trim();
    const key = source.key.trim();
    if (source.type === "NewConfigMap") {
      configMapEntries.push({ name: resourceName, key, value: source.value });
      return { name, valueFrom: { type: "ConfigMap", name: resourceName, key } };
    }
    return { name, valueFrom: { type: source.type, name: resourceName, key } };
  });
  return { headersFrom, secrets: [...materials.values()], configMapEntries };
}
