// The CLI lists one model per reasoning effort, as `<model>-<effort>`. Toy Box shows each model
// once, with its efforts.
import type { Model, ModelConfiguration } from "@providers/model";

const EFFORTS = ["low", "medium", "high", "xhigh"];
const DEFAULT_EFFORT = "high";

export function parseModelId(id: string): ModelConfiguration {
  const [, name, effort] = /^(.+)-([a-z]+)$/.exec(id) ?? [];
  return name && effort && EFFORTS.includes(effort)
    ? { provider: "agy", name, reasoningEffort: effort }
    : { provider: "agy", name: id };
}

export function nativeModelId({ name, reasoningEffort }: ModelConfiguration): string {
  return reasoningEffort ? `${name}-${reasoningEffort}` : name;
}

/** Read `agy models`: a tab-separated ID and display name per line. */
export function parseModels(output: string): Model[] {
  const models = new Map<string, { name: string; efforts: string[] }>();
  for (const line of output.split("\n")) {
    const [id, label] = line.trim().split("\t");
    if (!id || !label) continue;
    const { name, reasoningEffort } = parseModelId(id);
    const model = models.get(name) ?? { name: label.replace(/ \([^)]*\)$/, ""), efforts: [] };
    if (reasoningEffort) model.efforts.push(reasoningEffort);
    models.set(name, model);
  }
  return [...models].map(([id, { name, efforts }]) => ({
    id,
    name,
    provider: "agy",
    ...(efforts.length
      ? {
          supportedReasoningEfforts: efforts.sort(
            (a, b) => EFFORTS.indexOf(a) - EFFORTS.indexOf(b),
          ),
          defaultReasoningEffort: efforts.includes(DEFAULT_EFFORT) ? DEFAULT_EFFORT : efforts[0],
        }
      : {}),
  }));
}
