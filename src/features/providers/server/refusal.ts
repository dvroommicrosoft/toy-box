// TODO(T-619): remove provider-specific compatibility when all providers
// expose a stable, provider-neutral refusal event.

type ProviderRefusalInput = {
  text?: string | null;
  stopReason?: string | null;
  finishReason?: string | null;
  errorCode?: string | null;
};

export function providerRefusal(input: ProviderRefusalInput): string | undefined {
  const text = input.text?.trim();
  const signals = [input.stopReason, input.finishReason, input.errorCode]
    .filter((value): value is string => typeof value === "string")
    .join(" ")
    .toLowerCase();

  const refusalSignal =
    /\b(?:refusal|refused|content_filter|responsibleaipolicyviolation|cyberpolicy|misalignmentpolicyviolation)\b/i.test(
      signals,
    ) ||
    /\b(?:responsible ai|usage policy|safety policy|content policy|cannot comply|can't comply)\b/i.test(
      text ?? "",
    );

  if (!refusalSignal) return undefined;
  return text || "The model refused to complete this turn.";
}
