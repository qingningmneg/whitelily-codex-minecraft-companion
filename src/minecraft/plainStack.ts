/** Java 1.21.5 network stacks use component patches. Absent metadata is not evidence of a plain stack. */
export function isPlainStack(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const stack = value as Record<string, unknown>;
  return (
    Number.isSafeInteger(stack.count) &&
    Number(stack.count) > 0 &&
    stack.metadata === 0 &&
    stack.nbt === null &&
    stack.customName == null &&
    Array.isArray(stack.components) &&
    stack.components.length === 0 &&
    Array.isArray(stack.removedComponents) &&
    stack.removedComponents.length === 0 &&
    stack.componentMap instanceof Map &&
    stack.componentMap.size === 0
  );
}
