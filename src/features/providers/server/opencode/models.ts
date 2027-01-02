// A model belongs to one of the providers the owner set up in OpenCode, so Toy Box names it
// `<provider>/<model>`, as the CLI does. Its variants are reasoning efforts.
import type { Model, ModelConfiguration } from "@providers/model";
import type { ModelReference, NativeProvider } from "./protocol";

/** The CLI's own provider, which offers free models without a credential. */
const FREE_PROVIDER = "opencode";
/** The CLI's name for a model's own effort. */
const DEFAULT_VARIANT = "default";

export function isSignedIn(providers: readonly NativeProvider[]): boolean {
  return providers.some(({ id, key }) => id !== FREE_PROVIDER || !!key);
}

export function toModels(providers: readonly NativeProvider[]): Model[] {
  return providers.flatMap((provider) =>
    Object.entries(provider.models).flatMap(([id, model]): Model[] => {
      const { toolcall = true, output } = model.capabilities ?? {};
      if (!toolcall || output?.text === false || model.status === "deprecated") return [];
      const efforts = Object.keys(model.variants ?? {});
      return [
        {
          id: `${provider.id}/${id}`,
          name: `${provider.name} / ${model.name}`,
          provider: "opencode",
          ...(efforts.length
            ? {
                supportedReasoningEfforts: efforts,
                defaultReasoningEffort:
                  ["medium", "high"].find((effort) => efforts.includes(effort)) ?? efforts[0],
              }
            : {}),
        },
      ];
    }),
  );
}

export function contextWindows(providers: readonly NativeProvider[]): Map<string, number> {
  return new Map(
    providers.flatMap(({ id, models }) =>
      Object.entries(models).flatMap(([model, { limit }]): [string, number][] =>
        limit?.context ? [[`${id}/${model}`, limit.context]] : [],
      ),
    ),
  );
}

export function toModelReference({ name, reasoningEffort }: ModelConfiguration): ModelReference {
  // A model's own ID can contain slashes.
  const separator = name.indexOf("/");
  return {
    providerID: name.slice(0, separator),
    modelID: name.slice(separator + 1),
    ...(reasoningEffort ? { variant: reasoningEffort } : {}),
  };
}

export function toModelConfiguration({
  providerID,
  modelID,
  variant,
}: ModelReference): ModelConfiguration {
  return {
    provider: "opencode",
    name: `${providerID}/${modelID}`,
    ...(variant && variant !== DEFAULT_VARIANT ? { reasoningEffort: variant } : {}),
  };
}
