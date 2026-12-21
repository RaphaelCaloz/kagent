import { describe, expect, it } from "vitest";
import {
  emptyMcpServerForm,
  suggestName,
  toCreateRequest,
  validateMcpServerForm,
  type McpServerFormValues,
} from "./mcpServerRequest";

/** A form with a name and host filled in, plus any overrides. */
function urlForm(overrides: Partial<McpServerFormValues> = {}): McpServerFormValues {
  return {
    ...emptyMcpServerForm(),
    name: "my-server",
    namespace: "kagent",
    url: "mcp.example.com/sse",
    ...overrides,
  };
}

describe("toCreateRequest — TLS mapping", () => {
  it("HTTP: prefixes http:// and sends no spec.tls or secrets", () => {
    const req = toCreateRequest(urlForm({ tlsEnabled: false }));
    expect(req.remoteMCPServer?.spec.url).toBe("http://mcp.example.com/sse");
    expect(req.remoteMCPServer?.spec.tls).toBeUndefined();
    expect(req.secrets).toBeUndefined();
  });

  it("HTTPS: prefixes https:// and uses system trust", () => {
    const req = toCreateRequest(urlForm({ tlsEnabled: true }));
    expect(req.remoteMCPServer?.spec.url).toBe("https://mcp.example.com/sse");
    expect(req.remoteMCPServer?.spec.tls).toBeUndefined();
    expect(req.secrets).toBeUndefined();
  });

  it("strips a scheme the operator left on the host so it is not doubled", () => {
    const req = toCreateRequest(
      urlForm({ url: "https://mcp.example.com/sse", tlsEnabled: true }),
    );
    expect(req.remoteMCPServer?.spec.url).toBe("https://mcp.example.com/sse");
  });
});

describe("validateMcpServerForm — scheme-less URL", () => {
  it("accepts a bare host now that the scheme lives on the toggle", () => {
    const issues = validateMcpServerForm(urlForm({ url: "mcp.example.com/sse" }));
    expect(issues.find((i) => i.field === "url")).toBeUndefined();
  });

  it.each(["api.example.com/mcp", "host:8080/sse", "https://x.test/mcp", "10.0.0.5:3000", "[::1]:8080/mcp", "[2001:db8::1]/mcp", "user:pw@api.example.com/mcp", "münchen.de/mcp", "host_name/mcp"])(
    "accepts %s",
    (url) => {
      expect(validateMcpServerForm(urlForm({ url })).find((i) => i.field === "url")).toBeUndefined();
    },
  );

  it.each(["not a url", "api.example.com/m cp", "/mcp", ":8080/mcp", "https://bad host/mcp", "host:port/mcp", "user name@api.example.com/mcp", "münchen .de/mcp"])(
    "rejects %s",
    (url) => {
      expect(validateMcpServerForm(urlForm({ url })).find((i) => i.field === "url")?.message).toBe(
        "Enter a valid host and path, for example api.example.com/mcp.",
      );
    },
  );

  it("still requires a host", () => {
    const issues = validateMcpServerForm(urlForm({ url: "" }));
    expect(issues.find((i) => i.field === "url")).toBeDefined();
  });
});

describe("validateMcpServerForm — namespace", () => {
  it("rejects a typed namespace the cluster would refuse", () => {
    const issues = validateMcpServerForm(urlForm({ namespace: "Team A" }));
    expect(issues.find((i) => i.field === "namespace")?.message).toBe("The namespace must be a valid Kubernetes name.");
    expect(validateMcpServerForm(urlForm({ namespace: "team-a" }))).toEqual([]);
  });
});

describe("HTTP headers", () => {
  it("keeps literal values and existing references in headersFrom", () => {
    const values = urlForm({ headers: { secrets: [], rows: [
      { id: 1, name: " X-Readonly ", source: { type: "Literal", value: "true" } },
      { id: 2, name: "Authorization", source: { type: "Secret", name: "auth", key: "token" } },
      { id: 3, name: "X-Tools", source: { type: "ConfigMap", name: "settings", key: " tools " } },
    ] } });

    expect(validateMcpServerForm(values)).toEqual([]);
    const request = toCreateRequest(values);
    expect(request.remoteMCPServer.spec.headersFrom).toEqual([
      { name: "X-Readonly", value: "true" },
      { name: "Authorization", valueFrom: { type: "Secret", name: "auth", key: "token" } },
      { name: "X-Tools", valueFrom: { type: "ConfigMap", name: "settings", key: "tools" } },
    ]);
    expect(request.secrets).toBeUndefined();
  });

  it("creates only referenced draft keys and sends each one once even when two headers share it", () => {
    const source = { type: "NewSecret", secretId: 3, keyId: 4 } as const;
    const values = urlForm({ headers: {
      rows: [{ id: 1, name: "Authorization", source }, { id: 2, name: "X-Token", source }],
      secrets: [{ id: 3, name: "auth", keys: [
        { id: 4, key: "token", value: " Bearer example " },
        { id: 5, key: "unused", value: "unused example" },
      ] }],
    } });

    expect(validateMcpServerForm(values)).toEqual([]);
    const request = toCreateRequest(values);
    expect(request.remoteMCPServer.spec.headersFrom).toHaveLength(2);
    expect(request.secrets).toEqual([{ name: "auth", key: "token", value: " Bearer example " }]);
  });

  it("requires values for new ConfigMap entries and submits them separately from references", () => {
    const values = urlForm({ headers: { secrets: [], rows: [
      { id: 1, name: "X-Toolsets", source: { type: "NewConfigMap", name: " mcp-settings ", key: "toolsets", value: "pull_requests" } },
      { id: 2, name: "X-Mode", source: { type: "NewConfigMap", name: "mcp-settings", key: "mode", value: "" } },
    ] } });

    expect(validateMcpServerForm(values)).toEqual([
      { field: "header-2-value", message: "Enter the value to store in the ConfigMap." },
    ]);
    values.headers.rows[1].source = { type: "NewConfigMap", name: "mcp-settings", key: "toolsets", value: "teams" };
    expect(validateMcpServerForm(values)).toEqual([
      { field: "header-2-key", message: "This key is already defined for this ConfigMap." },
    ]);
    values.headers.rows[1].source = { type: "NewConfigMap", name: "mcp-settings", key: "mode", value: "readonly" };
    expect(validateMcpServerForm(values)).toEqual([]);
    const request = toCreateRequest(values);
    expect(request.configMapEntries).toEqual([
      { name: "mcp-settings", key: "toolsets", value: "pull_requests" },
      { name: "mcp-settings", key: "mode", value: "readonly" },
    ]);
    expect(request.remoteMCPServer.spec.headersFrom).toEqual([
      { name: "X-Toolsets", valueFrom: { type: "ConfigMap", name: "mcp-settings", key: "toolsets" } },
      { name: "X-Mode", valueFrom: { type: "ConfigMap", name: "mcp-settings", key: "mode" } },
    ]);
  });

  it("rejects a missing key in a ConfigMap being created in the same request", () => {
    const values = urlForm({ headers: { secrets: [], rows: [
      { id: 1, name: "X-Mode", source: { type: "NewConfigMap", name: "settings", key: "mode", value: "readonly" } },
      { id: 2, name: "X-Tools", source: { type: "ConfigMap", name: "settings", key: "toolsets" } },
    ] } });
    expect(validateMcpServerForm(values)).toEqual([
      { field: "header-2-key", message: "This key is missing from the ConfigMap being created in this form." },
    ]);
  });

  it("reports duplicate names, Secret-only restrictions and invalid reference keys on their rows", () => {
    const values = urlForm({ headers: { secrets: [], rows: [
      { id: 1, name: "X-Tools", source: { type: "Literal", value: "tools" } },
      { id: 2, name: "x-tools", source: { type: "ConfigMap", name: "", key: "bad key" } },
      { id: 3, name: "Cookie", source: { type: "Secret", name: "auth", key: "token" } },
    ] } });

    expect(validateMcpServerForm(values)).toEqual([
      { field: "header-2-name", message: "This header name is already in use." },
      { field: "header-2-resource", message: "Enter the ConfigMap name." },
      { field: "header-2-key", message: "Enter a valid key using letters, numbers, hyphens, underscores or dots." },
      { field: "header-3-name", message: "This header cannot use a Secret." },
    ]);
  });
});

describe("suggestName", () => {
  it("derives a name from the host", () => {
    expect(suggestName(urlForm({ name: "", url: "mcp.example.com/sse" }))).toBe(
      "mcp-example-com",
    );
  });

  it("leaves userinfo out of the name", () => {
    expect(suggestName(urlForm({ name: "", url: "user:pw@api.example.com/mcp" }))).toBe(
      "api-example-com",
    );
  });

  it("derives a valid name from an internationalised host", () => {
    expect(suggestName(urlForm({ name: "", url: "münchen.de/mcp" }))).toMatch(/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/);
  });

  it("suggests nothing for a host that is not valid", () => {
    expect(suggestName(urlForm({ name: "", url: "not a url" }))).toBe("");
  });

  it("suggests nothing when there is nothing to derive from", () => {
    // Otherwise an unrelated edit, such as typing a namespace, writes an invented
    // name into a field the reader has not filled in yet.
    expect(suggestName(emptyMcpServerForm())).toBe("");
  });
});
