import { useRef, useState } from "react";
import { Button, Input, Popover, Select, Typography } from "antd";
import { useTheme } from "@emotion/react";
import { Info } from "lucide-react";
import { FieldRow } from "@/components/form/FieldRow";
import { FormField } from "@/components/form/FormField";
import { FormRow, FormRowList } from "@/components/form/FormRowList";
import type { FieldValidation } from "@/components/form/useSubmitValidation";
import {
  draftEntry,
  headerField,
  MAX_MCP_HEADERS,
  retainReferencedKeys,
  type DraftSecret,
  type HeaderSource,
  type McpHeader,
  type McpHeaderField,
  type McpHeaders,
} from "./mcpHeaders";

type SourceChoice = HeaderSource["type"];

const existingSecretLabel = "Existing secret";
const secretKeyLabel = "Key in secret";
const secretValueLabel = "Value";

const sourceOptions: { value: SourceChoice; label: string }[] = [
  { value: "Literal", label: "Literal" },
  { value: "Secret", label: existingSecretLabel },
  { value: "ConfigMap", label: "Existing ConfigMap" },
  { value: "NewSecret", label: "Create secret" },
  { value: "NewConfigMap", label: "Create ConfigMap" },
];

const headerColumns = "repeat(2, minmax(0, 1fr))";

const secretExample = {
  name: "mcp-headers",
  key: "authorization",
  value: "Bearer example-token",
};

type SecretExampleField = keyof typeof secretExample;

function SecretYamlExample({ namespace, field }: { namespace: string; field: SecretExampleField }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const value = JSON.stringify(secretExample.value);

  return (
    <Popover
      trigger="click"
      open={open}
      onOpenChange={setOpen}
      title="Example Secret YAML"
      content={
        <pre css={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          {"apiVersion: v1\nkind: Secret\nmetadata:\n  name: "}
          {field === "name" ? <><strong>{secretExample.name}</strong>{" # Secret name"}</> : secretExample.name}
          {`\n  namespace: ${JSON.stringify(namespace)}\ntype: Opaque\nstringData:\n  `}
          {field === "key" ? <strong>{secretExample.key}</strong> : secretExample.key}{": "}
          {field === "value" ? <strong>{value}</strong> : value}
          {field === "key" && " # Secret key"}
          {field === "value" && " # Header value"}
        </pre>
      }
    >
      <span
        role="button"
        tabIndex={0}
        aria-label="Show example Secret YAML"
        aria-expanded={open}
        // Activating the help inside a label should keep focus on the icon.
        onClick={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          if (!event.repeat) event.currentTarget.click();
        }}
        css={{
          display: "inline-flex",
          alignSelf: "center",
          alignItems: "center",
          justifyContent: "center",
          width: 24,
          height: 24,
          color: theme.color.textMuted,
          cursor: "pointer",
          "&:hover, &:focus-visible": { color: theme.color.text },
        }}
      >
        <Info size={14} aria-hidden />
      </span>
    </Popover>
  );
}

interface McpHeaderEditorProps {
  headers: McpHeaders;
  namespace: string;
  onChange: (headers: McpHeaders) => void;
  field: (field: McpHeaderField) => FieldValidation;
}

export function McpHeaderEditor({ headers, namespace, onChange, field }: McpHeaderEditorProps) {
  const theme = useTheme();
  const nextId = useRef(1);
  const secretLabel = (label: string, exampleField: SecretExampleField) => (
    <>{label}<SecretYamlExample namespace={namespace} field={exampleField} /></>
  );

  const replaceRow = (row: McpHeader, secrets = headers.secrets) => onChange(retainReferencedKeys({
    rows: headers.rows.map((current) => current.id === row.id ? row : current),
    secrets,
  }));

  const replaceSecret = (secret: DraftSecret) => headers.secrets.map((current) => current.id === secret.id ? secret : current);

  const selectSource = (row: McpHeader, choice: SourceChoice) => {
    if (choice === "Literal") {
      replaceRow({ ...row, source: { type: "Literal", value: "" } });
      return;
    }

    if (choice === "ConfigMap" || choice === "NewConfigMap") {
      const current = row.source;
      const fromConfigMap = current.type === "ConfigMap" || current.type === "NewConfigMap";
      const name = fromConfigMap ? current.name : "";
      const key = fromConfigMap ? current.key : "";
      const source: HeaderSource = choice === "NewConfigMap"
        ? { type: choice, name, key, value: "" }
        : { type: choice, name, key };
      replaceRow({ ...row, source });
      return;
    }

    // Carry the reference across a collision recovery without carrying its value.
    const draft = row.source.type === "NewSecret" ? draftEntry(headers, row.source) : undefined;
    const name = draft?.secret.name ?? (row.source.type === "Secret" ? row.source.name : "");
    const key = draft?.entry.key ?? (row.source.type === "Secret" ? row.source.key : "");
    if (choice === "NewSecret") {
      const secretId = nextId.current++;
      const keyId = nextId.current++;
      replaceRow({ ...row, source: { type: "NewSecret", secretId, keyId } }, [
        ...headers.secrets, { id: secretId, name, keys: [{ id: keyId, key, value: "" }] },
      ]);
    } else {
      replaceRow({ ...row, source: { type: choice, name, key } });
    }
  };

  return (
    <FormField label="HTTP headers" required={false} error={field("headers").error}>
      <FormRowList
        addLabel="Add header"
        addDisabled={headers.rows.length >= MAX_MCP_HEADERS}
        manageFocus
        onAdd={() => onChange({ ...headers, rows: [...headers.rows, { id: nextId.current++, name: "", source: { type: "Literal", value: "" } }] })}
      >
        {headers.rows.map((row, index) => {
          const { source } = row;
          const rowField = (name: "name" | "resource" | "key" | "value") => ({
            ...field(headerField(row.id, name)),
            reserveErrorSpace: false,
          });
          const setSource = (next: HeaderSource) => replaceRow({ ...row, source: next });
          const draft = source.type === "NewSecret" ? draftEntry(headers, source) : undefined;
          const draftName = draft?.secret.name.trim();
          const matchingSecret = draft && draftName
            ? headers.secrets.find(({ id, name }) => id !== draft.secret.id && name.trim() === draftName)
            : undefined;
          const matchingKey = matchingSecret?.keys[0];
          const updateSecret = (secret: DraftSecret) => onChange({ ...headers, secrets: replaceSecret(secret) });
          const updateEntry = (change: Partial<{ key: string; value: string }>) => {
            if (!draft) return;
            updateSecret({ ...draft.secret, keys: draft.secret.keys.map((entry) => entry.id === draft.entry.id ? { ...entry, ...change } : entry) });
          };
          return (
            <FormRow
              key={row.id}
              title={`HTTP header ${index + 1}`}
              removeLabel={`Remove header ${index + 1}`}
              onRemove={() => onChange(retainReferencedKeys({ ...headers, rows: headers.rows.filter(({ id }) => id !== row.id) }))}
            >
              <div
                role="group"
                aria-label={`HTTP header ${index + 1}`}
                css={{
                  display: "grid",
                  gridTemplateColumns: "minmax(0, 1fr)",
                  gap: theme.space(2),
                  ".ant-form-item": { marginBottom: 0 },
                  "& > .ant-btn": { justifySelf: "start" },
                }}
              >
                <FieldRow columns={headerColumns}>
                  <FormField label="Header name" required {...rowField("name")}>
                    <Input placeholder="X-Header" value={row.name} onChange={(event) => replaceRow({ ...row, name: event.target.value })} />
                  </FormField>
                  <FormField label="Value source" required>
                    <Select<SourceChoice>
                      value={source.type}
                      onChange={(choice) => selectSource(row, choice)}
                      options={sourceOptions}
                    />
                  </FormField>
                </FieldRow>

                {source.type === "Literal" && (
                  <FormField label="Header value" required {...rowField("value")}>
                    <Input
                      placeholder="e.g. application/json"
                      value={source.value}
                      onChange={(event) => setSource({ ...source, value: event.target.value })}
                    />
                  </FormField>
                )}

                {source.type !== "Literal" && (
                  <Typography.Text type="secondary">
                    {source.type === "NewSecret" ? (
                      <>Created in <strong>{namespace}</strong> with this server. Deleting the server also deletes this Secret.</>
                    ) : source.type === "NewConfigMap" ? (
                      <>Created with this server in <strong>{namespace}</strong> and deleted with it. Use non-sensitive values.</>
                    ) : (
                      <>Use a {source.type} in namespace <strong>{namespace}</strong>.</>
                    )}
                  </Typography.Text>
                )}

                {(source.type === "Secret" || source.type === "ConfigMap" || source.type === "NewConfigMap") && (
                  <FieldRow columns={headerColumns}>
                    <FormField label={source.type === "Secret" ? secretLabel(existingSecretLabel, "name") : "ConfigMap name"} required {...rowField("resource")}>
                      <Input
                        aria-label={source.type === "Secret" ? existingSecretLabel : undefined}
                        aria-required={source.type === "Secret" ? true : undefined}
                        placeholder={source.type === "Secret" ? secretExample.name : undefined}
                        value={source.name}
                        onChange={(event) => setSource({ ...source, name: event.target.value })}
                      />
                    </FormField>
                    <FormField label={source.type === "Secret" ? secretLabel(secretKeyLabel, "key") : "Key in ConfigMap"} required {...rowField("key")}>
                      <Input
                        aria-label={source.type === "Secret" ? secretKeyLabel : undefined}
                        aria-required={source.type === "Secret" ? true : undefined}
                        placeholder={source.type === "Secret" ? secretExample.key : undefined}
                        value={source.key}
                        onChange={(event) => setSource({ ...source, key: event.target.value })}
                      />
                    </FormField>
                  </FieldRow>
                )}

                {source.type === "NewConfigMap" && (
                  <FormField label="Value to store" required {...rowField("value")}>
                    <Input
                      placeholder="e.g. pull_requests"
                      value={source.value}
                      onChange={(event) => setSource({ ...source, value: event.target.value })}
                    />
                  </FormField>
                )}

                {source.type === "NewSecret" && draft && (
                  <>
                    <FormField label="Secret name" required {...rowField("resource")}>
                      <Input placeholder={secretExample.name} value={draft.secret.name} onChange={(event) => updateSecret({ ...draft.secret, name: event.target.value })} />
                    </FormField>
                    {matchingSecret && matchingKey && (
                      <Button
                        // Blurring the name can insert an error and move the button before click.
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => setSource({ type: "NewSecret", secretId: matchingSecret.id, keyId: matchingKey.id })}
                      >
                        Use Secret from this form
                      </Button>
                    )}
                    {headers.rows.some((other) => other.id !== row.id && other.source.type === "NewSecret" && other.source.secretId === source.secretId) && (
                      <FormField label="Draft key" required>
                        <Select<number | "add">
                          value={source.keyId}
                          options={[
                            ...draft.secret.keys.map(({ id, key }) => ({ value: id, label: key.trim() || "Unnamed key" })),
                            { value: "add", label: "Add a key" },
                          ]}
                          onChange={(choice) => {
                            if (choice !== "add") {
                              setSource({ ...source, keyId: choice });
                              return;
                            }
                            const keyId = nextId.current++;
                            replaceRow({ ...row, source: { ...source, keyId } }, replaceSecret({
                              ...draft.secret,
                              keys: [...draft.secret.keys, { id: keyId, key: "", value: "" }],
                            }));
                          }}
                        />
                      </FormField>
                    )}
                    <FieldRow columns={headerColumns}>
                      <FormField label={secretLabel(secretKeyLabel, "key")} required {...rowField("key")}>
                        <Input
                          aria-label={secretKeyLabel}
                          aria-required
                          placeholder={secretExample.key}
                          value={draft.entry.key}
                          onChange={(event) => updateEntry({ key: event.target.value })}
                        />
                      </FormField>
                      <FormField label={secretLabel(secretValueLabel, "value")} required {...rowField("value")}>
                        <Input.Password
                          aria-label={secretValueLabel}
                          aria-required
                          autoComplete="new-password"
                          visibilityToggle={false}
                          placeholder={secretExample.value}
                          value={draft.entry.value}
                          onChange={(event) => updateEntry({ value: event.target.value })}
                        />
                      </FormField>
                    </FieldRow>
                  </>
                )}
              </div>
            </FormRow>
          );
        })}
      </FormRowList>
    </FormField>
  );
}
