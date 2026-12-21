import { ThemeProvider } from "@emotion/react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConfigProvider } from "antd";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/api";
import { paths } from "@/router/routes";
import { themeFor } from "@/theme/theme";
import { McpServerNewPage } from "./McpServerNewPage";

const mocks = vi.hoisted(() => ({ create: vi.fn(), success: vi.fn() }));

vi.mock("react-hot-toast", () => ({ default: { success: mocks.success } }));
vi.mock("@/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api")>()),
  apiClient: { mcpServers: { create: mocks.create } },
  useInvalidateMcpServers: () => () => Promise.resolve(),
  useNamespaces: () => ({ data: [{ name: "kagent" }, { name: "team-a" }], isLoading: false, error: undefined }),
}));

function renderPage() {
  const router = createMemoryRouter(
    [
      { path: paths.mcpServers, element: <p>Server list</p> },
      { path: paths.mcpServerNew, element: <McpServerNewPage /> },
    ],
    { initialEntries: [paths.mcpServerNew] },
  );
  render(
    <ThemeProvider theme={themeFor("dark")}>
      <ConfigProvider theme={{ token: { motion: false } }}>
        <RouterProvider router={router} />
      </ConfigProvider>
    </ThemeProvider>,
  );
  return router;
}

// An input event, as typing sends: it also marks the field touched.
const type = (testId: string, value: string) =>
  fireEvent.input(screen.getByTestId(testId), { target: { value } });

function addHeader(name: string, index: number) {
  fireEvent.click(screen.getByRole("button", { name: "Add header" }));
  const row = within(screen.getByRole("group", { name: `HTTP header ${index}` }));
  fireEvent.input(row.getByLabelText(/^Header name/), { target: { value: name } });
  return row;
}

function openSelect(select: HTMLElement) {
  fireEvent.mouseDown(select);
  const list = document.getElementById(select.getAttribute("aria-controls") ?? "");
  const popup = list?.closest<HTMLElement>(".ant-select-dropdown");
  if (!popup) throw new Error("The select did not open.");
  return popup;
}

function choose(select: HTMLElement, label: string) {
  const popup = openSelect(select);
  fireEvent.click(within(popup).getByText(label, { selector: ".ant-select-item-option-content" }));
}

beforeEach(() => vi.clearAllMocks());

afterEach(() => vi.useRealTimers());

describe("MCP server create form", () => {
  it("shows a header back link and marks every field required or optional", () => {
    renderPage();
    expect(screen.getByTestId("form-back-link")).toHaveTextContent("MCP servers");
    // Name, Namespace, Server URL.
    expect(screen.getAllByTestId("field-required")).toHaveLength(3);
    // Headers, connection timeout; the SSE timeout is hidden on streamable HTTP. TLS always has a value.
    expect(screen.getAllByTestId("field-optional")).toHaveLength(2);
  });

  it("picks the namespace from a dropdown", () => {
    renderPage();
    expect(screen.getByTestId("mcp-namespace")).toHaveClass("ant-select");
  });

  it("holds Create back until the required fields are filled, and flags a field once left", () => {
    renderPage();
    const submit = screen.getByTestId("mcp-submit");
    expect(submit).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("mcp-blocked")).toHaveTextContent("A server name is required. 1 more field needs a fix.");

    fireEvent.blur(screen.getByTestId("mcp-url"));
    expect(screen.getByText("A server URL is required.")).toBeInTheDocument();
    expect(screen.queryByText("A server name is required.")).not.toBeInTheDocument();

    // A press shows every problem instead of sending.
    fireEvent.click(submit);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(screen.getByText("A server name is required.")).toBeInTheDocument();

    type("mcp-name", "tools");
    type("mcp-url", "mcp.example.com/mcp");
    expect(submit).not.toHaveAttribute("aria-disabled");
  });

  it("requires the fields for the selected source and allows removing the row", () => {
    renderPage();
    type("mcp-name", "tools");
    type("mcp-url", "mcp.example.com/mcp");
    const row = addHeader("Authorization", 1);
    expect(row.getByLabelText(/^Header name/)).toHaveFocus();
    const literalValue = row.getByLabelText(/^Header value/);
    expect(literalValue).toHaveAttribute("placeholder", "e.g. application/json");
    fireEvent.blur(literalValue);
    expect(row.getByText("Enter a header value.")).toBeInTheDocument();
    choose(row.getByRole("combobox", { name: /^Value source/ }), "Existing secret");
    fireEvent.blur(row.getByLabelText(/^Key in secret/));
    expect(row.getByText("Enter the key in the Secret.")).toBeInTheDocument();
    expect(row.getByText(/Use a Secret in namespace/)).toHaveTextContent("kagent");
    choose(within(screen.getByTestId("mcp-namespace")).getByRole("combobox"), "team-a");
    expect(row.getByText(/Use a Secret in namespace/)).toHaveTextContent("team-a");
    expect(screen.getByTestId("mcp-submit")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByRole("button", { name: "Remove header 1" }));
    expect(screen.getByRole("button", { name: "Add header" })).toHaveFocus();
    expect(screen.getByTestId("mcp-submit")).not.toHaveAttribute("aria-disabled");
  });

  it("submits mixed headers and two masked keys for one new Secret", async () => {
    mocks.create.mockResolvedValue(undefined);
    renderPage();
    type("mcp-url", "https://mcp.example.com/mcp");

    const literal = addHeader("X-Readonly", 1);
    fireEvent.input(literal.getByLabelText(/^Header value/), { target: { value: "true" } });

    const config = addHeader("X-Tools", 2);
    choose(config.getByRole("combobox", { name: /^Value source/ }), "Existing ConfigMap");
    fireEvent.input(config.getByLabelText(/^ConfigMap name/), { target: { value: "settings" } });
    fireEvent.input(config.getByLabelText(/^Key in ConfigMap/), { target: { value: "tools" } });

    const authorization = addHeader("Authorization", 3);
    choose(authorization.getByRole("combobox", { name: /^Value source/ }), "Create secret");
    fireEvent.input(authorization.getByLabelText(/^Secret name/), { target: { value: "auth" } });
    fireEvent.input(authorization.getByLabelText(/^Key in secret/), { target: { value: "authorization" } });
    const token = authorization.getByLabelText(/^Value(?! source)/);
    expect(token).toHaveAttribute("type", "password");
    fireEvent.input(token, { target: { value: "Bearer example" } });
    expect(authorization.getByText("Create secret")).toBeVisible();

    const secondary = addHeader("X-Secondary-Key", 4);
    const popup = openSelect(secondary.getByRole("combobox", { name: /^Value source/ }));
    expect(Array.from(popup.querySelectorAll(".ant-select-item-option-content"), (option) => option.textContent)).toEqual([
      "Literal", "Existing secret", "Existing ConfigMap", "Create secret", "Create ConfigMap",
    ]);
    fireEvent.click(within(popup).getByText("Create secret", { selector: ".ant-select-item-option-content" }));
    fireEvent.input(secondary.getByLabelText(/^Secret name/), { target: { value: "auth" } });
    fireEvent.click(secondary.getByRole("button", { name: "Use Secret from this form" }));
    expect(secondary.getByLabelText(/^Secret name/)).toHaveValue("auth");
    expect(secondary.getByLabelText(/^Key in secret/)).toHaveValue("authorization");
    choose(secondary.getByRole("combobox", { name: /^Draft key/ }), "Add a key");
    fireEvent.input(secondary.getByLabelText(/^Key in secret/), { target: { value: "secondary" } });
    fireEvent.input(secondary.getByLabelText(/^Value(?! source)/), { target: { value: "example-secondary" } });

    expect(authorization.getByLabelText(/^Key in secret/)).toHaveValue("authorization");
    expect(authorization.getByLabelText(/^Value(?! source)/)).toHaveValue("Bearer example");
    expect(secondary.getByLabelText(/^Key in secret/)).toHaveValue("secondary");
    expect(secondary.getByLabelText(/^Value(?! source)/)).toHaveValue("example-secondary");

    const newConfig = addHeader("X-Mode", 5);
    choose(newConfig.getByRole("combobox", { name: /^Value source/ }), "Create ConfigMap");
    fireEvent.input(newConfig.getByLabelText(/^ConfigMap name/), { target: { value: "new-settings" } });
    fireEvent.input(newConfig.getByLabelText(/^Key in ConfigMap/), { target: { value: "mode" } });
    fireEvent.input(newConfig.getByLabelText(/^Value to store/), { target: { value: "readonly" } });
    const submit = screen.getByTestId("mcp-submit");
    expect(submit).not.toHaveAttribute("aria-disabled");
    fireEvent.click(submit);
    expect(await screen.findByText("Server list", undefined, { timeout: 4_000 })).toBeInTheDocument();
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      remoteMCPServer: expect.objectContaining({ spec: expect.objectContaining({ headersFrom: [
        { name: "X-Readonly", value: "true" },
        { name: "X-Tools", valueFrom: { type: "ConfigMap", name: "settings", key: "tools" } },
        { name: "Authorization", valueFrom: { type: "Secret", name: "auth", key: "authorization" } },
        { name: "X-Secondary-Key", valueFrom: { type: "Secret", name: "auth", key: "secondary" } },
        { name: "X-Mode", valueFrom: { type: "ConfigMap", name: "new-settings", key: "mode" } },
      ] }) }),
      configMapEntries: [{ name: "new-settings", key: "mode", value: "readonly" }],
      secrets: [
        { name: "auth", key: "authorization", value: "Bearer example" },
        { name: "auth", key: "secondary", value: "example-secondary" },
      ],
    }));
  }, 15_000);

  it("recovers from a Secret collision by switching to a reference without submitting its former value", async () => {
    mocks.create.mockRejectedValueOnce(new ApiError("companion secret kagent/auth is not managed by RemoteMCPServer", {
      kind: "http", status: 400, url: "CreateToolServer",
    })).mockResolvedValueOnce(undefined);
    renderPage();
    type("mcp-url", "https://mcp.example.com/mcp");
    const row = addHeader("Authorization", 1);
    choose(row.getByRole("combobox", { name: /^Value source/ }), "Create secret");
    fireEvent.input(row.getByLabelText(/^Secret name/), { target: { value: "auth" } });
    fireEvent.input(row.getByLabelText(/^Key in secret/), { target: { value: "token" } });
    fireEvent.input(row.getByLabelText(/^Value(?! source)/), { target: { value: "Bearer example" } });

    fireEvent.click(screen.getByTestId("mcp-submit"));
    expect(await screen.findByTestId("mcp-submit-error")).toHaveTextContent("switch to Existing secret");
    choose(row.getByRole("combobox", { name: /^Value source/ }), "Existing secret");
    expect(row.getByLabelText(/^Existing secret/)).toHaveValue("auth");
    expect(row.getByLabelText(/^Key in secret/)).toHaveValue("token");
    expect(row.queryByLabelText(/^Value(?! source)/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("mcp-submit"));
    expect(await screen.findByText("Server list")).toBeInTheDocument();
    expect(mocks.create.mock.lastCall?.[0].secrets).toBeUndefined();
  }, 15_000);

  it("explains a failed create above the buttons", async () => {
    mocks.create.mockRejectedValue(new Error("boom"));
    renderPage();
    type("mcp-name", "tools");
    type("mcp-url", "mcp.example.com/mcp");
    fireEvent.click(screen.getByTestId("mcp-submit"));
    expect(await screen.findByTestId("mcp-submit-error")).toHaveTextContent("The MCP server was not created");
    expect(mocks.success).not.toHaveBeenCalled();
  });

  it("creates the server, shows the toast and lands on the list", async () => {
    mocks.create.mockResolvedValue(undefined);
    renderPage();
    type("mcp-name", "tools");
    type("mcp-url", "mcp.example.com/mcp");
    fireEvent.click(screen.getByTestId("mcp-submit"));
    expect(await screen.findByText("Server list")).toBeInTheDocument();
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        remoteMCPServer: expect.objectContaining({
          metadata: { name: "tools", namespace: "kagent" },
          spec: expect.objectContaining({ url: "http://mcp.example.com/mcp", protocol: "STREAMABLE_HTTP" }),
        }),
      }),
    );
    expect(mocks.success).toHaveBeenCalledWith("Created MCP server tools");
  });

  it("guards the form while the create is pending, then lands on the list", async () => {
    let finish!: (value?: unknown) => void;
    mocks.create.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const router = renderPage();
    type("mcp-name", "tools");
    type("mcp-url", "mcp.example.com/mcp");
    fireEvent.click(screen.getByTestId("mcp-submit"));
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId("form-back-link"));
    expect(await screen.findByTestId("mcp-discard-body")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(router.state.location.pathname).toBe(paths.mcpServerNew);

    finish();
    expect(await screen.findByText("Server list")).toBeInTheDocument();
  });

  it("leaves a clean form without asking", async () => {
    renderPage();
    fireEvent.click(screen.getByTestId("mcp-cancel"));
    expect(await screen.findByText("Server list")).toBeInTheDocument();
  });

  it("asks before a dirty form is left, and Keep editing stays", async () => {
    const router = renderPage();
    type("mcp-name", "tools");
    fireEvent.click(screen.getByTestId("mcp-cancel"));
    expect(await screen.findByTestId("mcp-discard-body")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(router.state.location.pathname).toBe(paths.mcpServerNew);
  });
});
